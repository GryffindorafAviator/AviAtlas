"""Export selected notebook items to Notion: preview, confirm, write.

1. Preview renders the items as Markdown and returns a hash of the exact content.
2. Export rebuilds the content; if its hash differs from the previewed one (an item was edited
   or re-verified since), nothing is written and the user previews again.
3. The same content already written to the same page is not written again unless asked
   (`allow_duplicate`). A failed export resumes on retry: the created page is reused and only
   the remaining blocks are appended.

Only the selected items are sent: their text, the user's notes, document names, page numbers,
web links of imported documents, and for saved answers the question, answer, cited excerpts'
locations and the latest verification result. Local file paths are never sent.
"""
from __future__ import annotations
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
import re
from threading import Lock
from uuid import UUID, uuid4

from aviatlas.integrations.document import Block, Span, content_hash, to_markdown
from aviatlas.integrations.notion import CHILDREN_LIMIT, SERVER, Notion, page_id
from aviatlas.services.errors import ExportChanged, IntegrationFailed, InvalidInput, ServiceError
from aviatlas.services.notes import NoteService, web_url
from aviatlas.storage.integration_repository import ExportRecord
from aviatlas.storage.note_repository import NoteRecord

ITEM_LIMIT = 200
TITLE_LIMIT = 200
STATUS_NAMES = {"supported": "supported", "unsupported": "unsupported", "conflicting": "conflicting",
                "insufficient_evidence": "insufficient evidence", "computed": "computed", "unverified": "unverified"}


@dataclass
class Preview:
    title: str
    markdown: str
    content_hash: str
    item_count: int
    block_count: int
    warnings: list[str]
    duplicate: ExportRecord | None = None


def _pages(first: int | None, last: int | None = None) -> str:
    if not first:
        return ""
    return f"p. {first}" if not last or last == first else f"pp. {first}–{last}"


def _location(name: str | None, url: str | None, pages: str) -> list[Span]:
    spans = [Span(name or "Untitled document", url)]
    if pages:
        spans.append(Span(f", {pages}"))
    return spans


_LIST = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
_HEADING = re.compile(r"^\s*#{1,6}\s+")


def _plain(text: str) -> str:
    return text.replace("**", "").replace("__", "")


def _markdown_blocks(text: str) -> list[Block]:
    """Answer text: list items and headings kept, emphasis markers dropped, paragraphs merged."""
    blocks, paragraph = [], []

    def flush():
        if paragraph:
            blocks.append(Block.of("paragraph", " ".join(paragraph)))
            paragraph.clear()
    for line in _plain(text).splitlines():
        if not line.strip():
            flush()
        elif _LIST.match(line):
            flush()
            blocks.append(Block.of("bulleted_list_item", _LIST.sub("", line).strip()))
        elif _HEADING.match(line):
            flush()
            blocks.append(Block.of("heading_3", _HEADING.sub("", line).strip()))
        else:
            paragraph.append(line.strip())
    flush()
    return blocks


def _answer_blocks(note: NoteRecord) -> list[Block]:
    answer = note.answer
    blocks = [Block.of("heading_2", (answer.question or "Saved answer")[:TITLE_LIMIT])]
    blocks += _markdown_blocks(answer.content)
    if answer.sources:
        blocks.append(Block.of("heading_3", "Sources"))
        for source in sorted(answer.sources, key=lambda s: s.get("citation") or 0):
            pages = source.get("page_range") or [None, None]
            spans = [Span(f"[{source.get('citation')}] ")] + _location(
                source.get("document_name"), web_url(source.get("source_url")), _pages(*pages))
            if source.get("section_title"):
                spans.append(Span(f" — {source['section_title']}"))
            blocks.append(Block("bulleted_list_item", tuple(spans)))
    report = answer.verification
    if report:
        claims = report.get("claims") or []
        counts = Counter(c.get("status") for c in claims)
        summary = ", ".join(f"{n} {STATUS_NAMES.get(s, s)}" for s, n in counts.most_common())
        blocks.append(Block.of("heading_3", "Verification"))
        checked = f" on {str(report['created_at'])[:10]}" if report.get("created_at") else ""
        blocks.append(Block.of("paragraph", f"{len(claims)} claim(s) checked{checked}: {summary}." if claims
                               else f"Checked{checked}: no checkable claims."))
        for claim in claims:
            blocks.append(Block.of("bulleted_list_item",
                                   f"{STATUS_NAMES.get(claim.get('status'), claim.get('status'))}: {_plain(claim.get('text', ''))}"))
    if note.comment:
        blocks.append(Block.of("paragraph", f"Note: {note.comment}"))
    return blocks


def _item_blocks(note: NoteRecord, pages: str) -> list[Block]:
    if note.kind == "bookmark":
        return [Block.of("bulleted_list_item", f"Bookmark: {pages or 'document'}" +
                         (f" — {note.comment}" if note.comment else ""))]
    blocks = []
    if note.text:
        blocks.append(Block.of("quote", note.text))
        if pages:
            blocks.append(Block.of("paragraph", pages))
    if note.comment:
        blocks.append(Block.of("paragraph", note.comment))
    return blocks


def build(notes: list[NoteRecord], views: dict[UUID, object]) -> list[Block]:
    """Items grouped by document (in the order first selected), then saved answers, then free notes."""
    by_document: dict[UUID, list[NoteRecord]] = {}
    answers, loose = [], []
    for note in notes:
        if note.kind == "answer":
            answers.append(note)
        elif note.document_id is None:
            loose.append(note)
        else:
            by_document.setdefault(note.document_id, []).append(note)
    blocks: list[Block] = [Block.of("paragraph", "Exported from AviAtlas.")]
    for items in by_document.values():
        first = items[0]
        blocks.append(Block("heading_2", tuple(_location(first.document_name, first.source_url, ""))))
        for note in items:
            view = views.get(note.id)
            page_range = getattr(view, "page_range", None)
            pages = _pages(*page_range) if page_range else _pages(note.page_number)
            blocks += _item_blocks(note, pages)
    for note in answers:
        blocks.append(Block("divider"))
        blocks += _answer_blocks(note)
    if loose:
        blocks.append(Block.of("heading_2", "Notes"))
        for note in loose:
            blocks += _item_blocks(note, "")
    return blocks


def default_title(notes: list[NoteRecord]) -> str:
    names = list(dict.fromkeys(n.document_name for n in notes if n.document_name))
    if len(names) == 1:
        return f"Notes on {names[0]}"[:TITLE_LIMIT]
    if len(notes) == 1 and notes[0].kind == "answer" and notes[0].answer:
        return (notes[0].answer.question or "Saved answer")[:TITLE_LIMIT]
    return "AviAtlas notes"


class ExportService:
    def __init__(self, notes: NoteService, notion: Notion, repository):
        self.notes, self.notion, self.repository = notes, notion, repository
        self._lock = Lock()  # one write at a time: no two exports race to create the same page

    def _content(self, note_ids: list[UUID], title: str | None):
        if not note_ids:
            raise InvalidInput("Select at least one item to export.")
        if len(note_ids) > ITEM_LIMIT:
            raise InvalidInput(f"Export at most {ITEM_LIMIT} items at a time.")
        notes = self.notes.records(note_ids)
        views = {n.id: self.notes.view(n) for n in notes}
        title = (title or "").strip()[:TITLE_LIMIT] or default_title(notes)
        warnings = []
        moved = sum(getattr(v, "source_status", None) in ("outdated", "missing") for v in views.values())
        if moved:
            warnings.append(f"{moved} item(s) refer to a document that was deleted or changed; their page numbers may be out of date.")
        return title, build(notes, views), warnings, notes

    def preview(self, note_ids: list[UUID], title: str | None = None, destination_id: str | None = None) -> Preview:
        title, blocks, warnings, notes = self._content(note_ids, title)
        digest = content_hash(title, blocks)
        duplicate = None
        if destination_id:
            found = self.repository.find_export(SERVER, page_id(destination_id), digest)
            duplicate = found if found and found.status == "completed" else None
        return Preview(title, to_markdown(title, blocks), digest, len(notes), len(blocks), warnings, duplicate)

    def export(self, note_ids: list[UUID], destination_id: str, content_hash_: str, *, title: str | None = None,
               allow_duplicate: bool = False) -> tuple[ExportRecord, bool]:
        """(record, written): written is False when the same content was already exported there."""
        destination = page_id(destination_id)
        title, blocks, _, notes = self._content(note_ids, title)
        digest = content_hash(title, blocks)
        if digest != content_hash_:
            raise ExportChanged("The selected items changed since the preview. Preview again before exporting.")
        with self._lock:
            record = self.repository.find_export(SERVER, destination, digest)
            if record is not None and record.status == "completed" and not allow_duplicate:
                return record, False
            if record is None or record.status == "completed":
                now = datetime.now(timezone.utc)
                record = ExportRecord(uuid4(), SERVER, destination, digest, title, "writing", len(blocks), 0,
                                      [n.id for n in notes], now, now)
            record.status, record.error = "writing", None
            self.repository.save_export(record)
            try:
                if record.page_id is None:
                    page = self.notion.create_page(destination, title, blocks)
                    record.page_id, record.page_url = page["id"], page["url"]
                    record.written_blocks = min(len(blocks), CHILDREN_LIMIT)
                    self.repository.save_export(record)
                while record.written_blocks < len(blocks):
                    batch = blocks[record.written_blocks:record.written_blocks + CHILDREN_LIMIT]
                    self.notion.append(record.page_id, batch)
                    record.written_blocks += len(batch)
                    self.repository.save_export(record)
            except ServiceError as exc:
                record.status, record.error = "failed", str(exc)[:300]
                self.repository.save_export(record)
                if record.page_id:
                    raise IntegrationFailed(f"{exc} The page was created but is incomplete; export again to finish it.") from exc
                raise
            record.status = "completed"
            self.repository.save_export(record)
            return record, True

    def history(self, limit: int = 50, offset: int = 0):
        return self.repository.exports(limit, offset)
