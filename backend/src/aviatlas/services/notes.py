"""Notes, highlights, bookmarks and saved answers (personal knowledge).

A highlight is anchored to the blocks whose text contains the selected passage, with the
document generation it was found in. After reprocessing, the passage is looked up again on
read: `current` (same generation), `relocated` (found again), `outdated` (not found; the
saved text is kept), `unanchored` (never matched the extracted text, e.g. a scanned page:
only the page is known), `missing` (the document was deleted).
"""
from __future__ import annotations
from dataclasses import dataclass, field
from datetime import datetime, timezone
import re
import unicodedata
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from aviatlas.parsing.html_parser import safe_link
from aviatlas.services.errors import ConversationNotFound, DocumentNotFound, InvalidInput, NoteNotFound
from aviatlas.storage.note_repository import NoteRecord, SavedAnswer, SQLiteNoteRepository

TEXT_LIMIT = 10_000
COMMENT_LIMIT = 20_000
TAG_LIMIT, TAG_LENGTH = 20, 50
_SOURCE_FIELDS = ("chunk_id", "document_id", "document_name", "content", "page_range", "section_title",
                  "source_url", "block_ids", "provenance", "source_anchors", "generation_id")
UNSET = object()


def _comparable(text: str) -> str:
    """Letters and digits only, so whitespace, hyphenation and punctuation in a PDF selection still match."""
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text).lower())


def locate(record, text: str, page_number: int | None = None) -> list:
    """Blocks spanned by the passage; the selected page is tried first."""
    target = _comparable(text)
    if not target:
        return []
    ordered = sorted(record.blocks, key=lambda b: b.order)
    on_page = [b for b in ordered if any(p.page_number == page_number for p in b.provenance)] if page_number else []
    for blocks in (on_page, ordered):
        joined, spans = "", []
        for block in blocks:
            start = len(joined)
            joined += _comparable(block.content)
            spans.append((start, len(joined), block))
        at = joined.find(target)
        if at >= 0:
            return [b for s, e, b in spans if s < at + len(target) and e > at]
    return []


def web_url(value: str | None) -> str | None:
    """An absolute http(s) link, or None."""
    link = safe_link(value or "")
    return link if link and urlsplit(link).scheme in ("http", "https") else None


def display_name(record) -> str:
    return record.title or (record.metadata.get("publication") or {}).get("title") or record.filename


@dataclass
class NoteView:
    note: NoteRecord
    source_status: str | None = None
    block_ids: list[UUID] = field(default_factory=list)
    provenance: list = field(default_factory=list)
    page_range: tuple[int, int] | None = None
    section_title: str | None = None


def _clean(value: str | None, limit: int, name: str) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if len(value) > limit:
        raise InvalidInput(f"{name} is limited to {limit} characters.")
    return value or None


def _tags(tags) -> list[str]:
    out = list(dict.fromkeys(t.strip() for t in tags if t and t.strip()))
    if len(out) > TAG_LIMIT or any(len(t) > TAG_LENGTH for t in out):
        raise InvalidInput(f"Use at most {TAG_LIMIT} tags of up to {TAG_LENGTH} characters.")
    return out


class NoteService:
    def __init__(self, repository: SQLiteNoteRepository, documents, conversations=None, verification=None):
        self.repository, self.documents = repository, documents
        self.conversations, self.verification = conversations, verification

    # -- create --------------------------------------------------------------------------
    def create(self, kind: str, *, document_id: UUID | None = None, text: str | None = None,
               comment: str | None = None, page_number: int | None = None, position: float | None = None,
               tags=(), conversation_id: UUID | None = None, message_id: UUID | None = None) -> NoteView:
        if kind == "answer":
            if conversation_id is None or message_id is None:
                raise InvalidInput("A saved answer needs conversation_id and message_id.")
            existing = self.repository.saved_answer(message_id)
            if existing is not None:
                return self.view(existing)  # saving twice keeps one copy
        now = datetime.now(timezone.utc)
        note = NoteRecord(id=uuid4(), kind=kind, created_at=now, updated_at=now,
                          text=_clean(text, TEXT_LIMIT, "Text"), comment=_clean(comment, COMMENT_LIMIT, "Note"),
                          tags=_tags(tags))
        if kind == "answer":
            self._snapshot_answer(note, conversation_id, message_id)
        else:
            self._attach_document(note, kind, document_id, page_number, position)
        self.repository.save(note)
        return self.view(note)

    def _attach_document(self, note: NoteRecord, kind: str, document_id, page_number, position) -> None:
        if kind == "highlight" and not note.text:
            raise InvalidInput("A highlight needs the selected text.")
        if kind == "note" and not (note.comment or note.text):
            raise InvalidInput("A note needs some text.")
        if kind == "bookmark" and (document_id is None or page_number is None):
            raise InvalidInput("A bookmark needs a document and a page.")
        if document_id is None:
            if kind != "note":
                raise InvalidInput("A document is required.")
            return
        record = self.documents.get(document_id)
        if record is None:
            raise DocumentNotFound("Document not found.")
        pages = record.metadata.get("page_count") or 0
        if page_number is not None and (page_number < 1 or (pages and page_number > pages)):
            raise InvalidInput("Page is outside the document.")
        if position is not None and not 0 <= position <= 1:
            raise InvalidInput("Position must be between 0 and 1.")
        note.document_id, note.document_name = record.id, display_name(record)
        note.source_url = web_url(record.metadata.get("resolved_url") or record.metadata.get("source_url"))
        note.page_number, note.position = page_number, position
        if note.text:
            blocks = locate(record, note.text, page_number)
            note.block_ids, note.generation_id = [b.id for b in blocks], record.generation_id if blocks else None
            if blocks and note.page_number is None:
                note.page_number = min((p.page_number for b in blocks for p in b.provenance), default=None)

    def _snapshot_answer(self, note: NoteRecord, conversation_id: UUID, message_id: UUID) -> None:
        if self.conversations is None:
            raise InvalidInput("Conversations are unavailable.")
        messages = self.conversations.messages(conversation_id)
        index = next((i for i, m in enumerate(messages) if m.message_id == message_id), None)
        if index is None or messages[index].role != "assistant":
            raise ConversationNotFound("Answer not found.")
        message = messages[index]
        if message.status not in ("complete", "stopped") or not message.content.strip():
            raise InvalidInput("Only finished answers can be saved.")
        question = next((m.content for m in reversed(messages[:index]) if m.role == "user"), "")
        sources = [{**source.model_dump(mode="json", include=set(_SOURCE_FIELDS)), "citation": n}
                   for n, source in message.sources]
        verification = self.verification.latest([message_id]).get(message_id) if self.verification else None
        note.conversation_id, note.message_id = conversation_id, message_id
        note.answer = SavedAnswer(question=question, content=message.content, mode=message.payload.get("mode"),
                                  sources=sources, verification=verification)
        documents = {s["document_id"] for s in sources if s.get("document_id")}
        if len(documents) == 1:  # an answer from one document is listed with it
            note.document_id = UUID(documents.pop())
            note.document_name = sources[0].get("document_name")

    # -- read ----------------------------------------------------------------------------
    def view(self, note: NoteRecord, records: dict | None = None) -> NoteView:
        view = NoteView(note)
        if note.kind == "answer" or note.document_id is None:
            return view
        records = records if records is not None else {}
        if note.document_id not in records:
            records[note.document_id] = self.documents.get(note.document_id)
        record = records[note.document_id]
        if record is None:
            view.source_status = "missing"
            return view
        if not note.text or not note.block_ids:
            view.source_status = "unanchored" if note.text else None
            return view
        blocks = {b.id: b for b in record.blocks}
        if note.generation_id == record.generation_id and all(b in blocks for b in note.block_ids):
            found, view.source_status = [blocks[b] for b in note.block_ids], "current"
        else:
            found = locate(record, note.text, note.page_number)
            view.source_status = "relocated" if found else "outdated"
        if found:
            view.block_ids = [b.id for b in found]
            view.provenance = [p for b in found for p in b.provenance]
            pages = [p.page_number for p in view.provenance]
            view.page_range = (min(pages), max(pages)) if pages else None
            chunk = next((c for c in record.chunks if set(view.block_ids) & set(c.block_ids)), None)
            view.section_title = chunk.section_title if chunk else None
        return view

    def _with_verification(self, notes: list[NoteRecord]) -> list[NoteRecord]:
        """Saved answers show the newest verification report while the message still exists."""
        ids = [n.message_id for n in notes if n.kind == "answer" and n.message_id]
        reports = self.verification.latest(ids) if self.verification and ids else {}
        return [n.model_copy(update={"answer": n.answer.model_copy(update={"verification": reports[n.message_id]})})
                if n.kind == "answer" and n.message_id in reports and n.answer else n for n in notes]

    def get(self, note_id: UUID) -> NoteView:
        note = self.repository.get(note_id)
        if note is None:
            raise NoteNotFound("Note not found.")
        return self.view(self._with_verification([note])[0])

    def records(self, note_ids: list[UUID]) -> list[NoteRecord]:
        """Notes in the order given, with current verification; unknown ids are an error."""
        found = self.repository.many(note_ids)
        missing = [n for n in note_ids if n not in found]
        if missing:
            raise NoteNotFound(f"{len(missing)} selected item(s) no longer exist.")
        return self._with_verification([found[n] for n in dict.fromkeys(note_ids)])

    def list(self, *, kind: str | None = None, document_id: UUID | None = None,
             limit: int = 50, offset: int = 0) -> tuple[list[NoteView], int]:
        notes, total = self.repository.list(kind=kind, document_id=document_id, limit=limit, offset=offset)
        records: dict = {}
        return [self.view(n, records) for n in self._with_verification(notes)], total

    # -- change --------------------------------------------------------------------------
    def update(self, note_id: UUID, *, comment=UNSET, tags=UNSET) -> NoteView:
        note = self.repository.get(note_id)
        if note is None:
            raise NoteNotFound("Note not found.")
        if comment is not UNSET:
            note.comment = _clean(comment, COMMENT_LIMIT, "Note")
            if note.kind == "note" and not (note.comment or note.text):
                raise InvalidInput("A note needs some text.")
        if tags is not UNSET:
            note.tags = _tags(tags or [])
        note.updated_at = datetime.now(timezone.utc)
        self.repository.save(note)
        return self.get(note_id)

    def delete(self, note_id: UUID) -> None:
        if not self.repository.delete(note_id):
            raise NoteNotFound("Note not found.")
