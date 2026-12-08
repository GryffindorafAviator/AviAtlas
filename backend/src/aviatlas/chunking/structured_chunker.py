"""Structure-aware chunking: protects tables, formulas, and code.

Rules, in order of precedence:
- A table is its own chunk, with its caption and any headings directly above it.
  A table longer than `max_chars * slack` is split by rows; every part repeats
  the caption and the header row.
- Equations and code are never split and stay with the preceding text; they may
  push a chunk up to `max_chars * slack`.
- A heading starts a new chunk once the current one has `min_chars`, and a
  heading never ends a chunk.
- A paragraph longer than `max_chars` is split at sentence boundaries.
- Other blocks are packed greedily up to `max_chars`.
- With `overlap_chars`, a text chunk starts with the last sentences (up to that many
  characters) of the previous text chunk in the same section. Tables, equations and code
  are only repeated whole, and overlap never crosses a heading.
"""
from __future__ import annotations
import re
import uuid

from aviatlas.chunking.base import Chunker
from aviatlas.parsing.models import Block, BlockType
from aviatlas.retrieval.models import RetrievalChunk

CHUNKER_VERSION = "structured-v1"
# Configuration of documents chunked before it was stored per document.
LEGACY_CHUNKING = {CHUNKER_VERSION: {"max_chars": 1000, "min_chars": 200, "slack": 1.5, "overlap_chars": 0}}
_SENTENCE_END = re.compile(r"(?<=[。！？；!?])\s*|(?<=[.;])\s+")
_TABLE_SEPARATOR = re.compile(r"^\s*\|?\s*:?-{3,}")
_ATOMIC = {BlockType.EQUATION, BlockType.CODE}

Part = tuple[Block, str, str | None]  # block, text (may be a piece of the block), section


def join(a: str, b: str) -> str:
    # The split drops the space after Western punctuation; CJK text has none.
    return a + b if not a or a.endswith(("。", "！", "？", "；")) else f"{a} {b}"


def split_sentences(text: str, limit: int) -> list[str]:
    """Pack sentences into pieces of at most `limit` characters; a longer sentence is cut hard."""
    pieces, current = [], ""

    for sentence in (s.strip() for s in _SENTENCE_END.split(text)):
        if not sentence:
            continue
        while len(sentence) > limit:
            if current:
                pieces.append(current)
                current = ""
            pieces.append(sentence[:limit])
            sentence = sentence[limit:]
        if current and len(join(current, sentence)) > limit:
            pieces.append(current)
            current = sentence
        else:
            current = join(current, sentence)
    if current:
        pieces.append(current)
    return pieces


class StructuredChunker(Chunker):
    version = CHUNKER_VERSION

    def __init__(self, max_chars: int = 1000, min_chars: int = 200, slack: float = 1.5, overlap_chars: int = 0):
        if max_chars < 1 or not 0 <= min_chars <= max_chars or slack < 1:
            raise ValueError("Chunking needs max_chars >= 1, 0 <= min_chars <= max_chars and slack >= 1.")
        if not 0 <= overlap_chars <= max_chars // 2:
            raise ValueError("Chunk overlap must be between 0 and half of max_chars.")
        self.max_chars, self.min_chars, self.slack, self.overlap_chars = max_chars, min_chars, slack, overlap_chars

    @property
    def config(self) -> dict:
        """Stored with each document; a change marks documents for reprocessing."""
        return {"max_chars": self.max_chars, "min_chars": self.min_chars, "slack": self.slack,
                "overlap_chars": self.overlap_chars}

    def _tail(self, parts: list[Part]) -> list[Part]:
        """The end of the previous chunk to repeat: whole blocks, then whole sentences, within the budget."""
        budget, picked = self.overlap_chars, []
        for block, text, section in reversed(parts):
            if block.type == BlockType.HEADING:
                break
            cost = len(text) + (1 if picked else 0)
            if cost <= budget:
                picked.insert(0, (block, text, section))
                budget -= cost
                continue
            if block.type not in _ATOMIC and block.type != BlockType.TABLE:
                tail = ""
                for sentence in reversed([s.strip() for s in _SENTENCE_END.split(text) if s.strip()]):
                    longer = join(sentence, tail) if tail else sentence
                    if len(longer) + (1 if picked else 0) > budget:
                        break
                    tail = longer
                if tail:
                    picked.insert(0, (block, tail, section))
            break
        return picked

    def chunk(self, blocks: list[Block], document_id: uuid.UUID | None = None,
              knowledge_base_id: uuid.UUID | None = None) -> list[RetrievalChunk]:
        blocks = [b for b in blocks if b.content.strip()]
        chunks: list[RetrievalChunk] = []
        current: list[Part] = []
        section: str | None = None
        previous: list[list[Part] | None] = [None]  # the last text chunk, for overlap

        def size(parts: list[Part]) -> int:
            return len("\n".join(text for _, text, _ in parts))

        def has_body(parts: list[Part]) -> bool:
            return any(block.type != BlockType.HEADING for block, _, _ in parts)

        def emit(items: list[Part], kind: str = "text", **extra) -> None:
            lead: list[Part] = []
            if (kind == "text" and self.overlap_chars and previous[0] and items[0][0].type != BlockType.HEADING
                    and previous[0][-1][2] == items[0][2]):
                lead = self._tail(previous[0])
            previous[0] = items if kind == "text" else None
            body = [p for p in items if p[0].type != BlockType.HEADING] or items
            # A chunk can span a short section end and the next section; label it with the one
            # that contributes most of the text.
            weight: dict[str | None, int] = {}
            for _, text, sec in body:
                weight[sec] = weight.get(sec, 0) + len(text)
            label = max(weight, key=weight.get)
            ids = list(dict.fromkeys(block.id for block, _, _ in lead + items))
            content = "\n".join(text for _, text, _ in items)
            if lead:
                overlap = "\n".join(text for _, text, _ in lead) + "\n"
                content, extra = overlap + content, {**extra, "overlap_chars": len(overlap)}
            chunks.append(RetrievalChunk(
                id=uuid.uuid4(), content=content, block_ids=ids,
                document_id=document_id, knowledge_base_id=knowledge_base_id,
                section_title=label, metadata={"kind": kind, **extra}))

        def flush(parts: list[Part]) -> list[Part]:
            """Emit everything but trailing headings; return those headings to start the next chunk."""
            if not has_body(parts):
                return parts
            cut = len(parts)
            while parts[cut - 1][0].type == BlockType.HEADING:
                cut -= 1
            emit(parts[:cut])
            return parts[cut:]

        i = 0
        while i < len(blocks):
            block = blocks[i]
            part: Part = (block, block.content, section)
            if block.type == BlockType.HEADING:
                if has_body(current) and size(current) >= self.min_chars:
                    current = flush(current)
                section = " ".join(block.content.split())[:200]
                current.append((block, block.content, section))
            elif block.type == BlockType.TABLE:
                captions = []
                if current and current[-1][0].type == BlockType.CAPTION:
                    captions.append(current.pop())
                if i + 1 < len(blocks) and blocks[i + 1].type == BlockType.CAPTION:
                    i += 1
                    captions.append((blocks[i], blocks[i].content, section))
                headings = flush(current)
                current = []
                self._table(emit, headings, captions, part)
            elif block.type in _ATOMIC:
                if has_body(current) and size(current + [part]) > self.max_chars * self.slack:
                    current = flush(current)
                current.append(part)
            elif len(block.content) > self.max_chars:
                current = flush(current)
                pieces = split_sentences(block.content, self.max_chars)
                for k, piece in enumerate(pieces):
                    current.append((block, piece, section))
                    if k < len(pieces) - 1:
                        emit(current)
                        current = []
            else:
                if has_body(current) and size(current + [part]) > self.max_chars:
                    current = flush(current)
                current.append(part)
            i += 1
        if current:
            emit(current)
        return chunks

    def _table(self, emit, headings: list[Part], captions: list[Part], table: Part) -> None:
        context = headings + captions
        if len("\n".join(t for _, t, _ in context + [table])) <= self.max_chars * self.slack:
            emit(context + [table], "table")
            return
        block, content, section = table
        lines = content.split("\n")
        header, rows = (lines[:2], lines[2:]) if len(lines) > 2 and _TABLE_SEPARATOR.match(lines[1]) else ([], lines)
        fixed = len("\n".join(t for _, t, _ in captions + [(block, "\n".join(header), section)]))
        budget = max(self.max_chars - fixed, 1)
        groups, group = [], []
        for row in rows:
            if group and len("\n".join(group + [row])) > budget:
                groups.append(group)
                group = []
            group.append(row)
        if group:
            groups.append(group)
        for k, group in enumerate(groups, 1):
            piece = (block, "\n".join(header + group), section)
            # Headings once; caption and header row in every part so each part reads as a table.
            emit((headings if k == 1 else []) + captions + [piece], "table", part=k, parts=len(groups))
