"""Keep saved citations pointing at the right place after their document is reprocessed.

A saved source keeps the excerpt the answer was written from. When the document's generation
has changed, its chunk ids, pages and boxes may no longer match, so the excerpt is looked up
in the current chunks: found → locations are updated (`relocated`); not found → `outdated`
(the excerpt is still what the answer used, but navigation may land in the wrong place).
"""
from __future__ import annotations
from uuid import UUID

from aviatlas.chunking.anchors import normalize
from aviatlas.retrieval.models import RetrievalResult


def _bare(text: str) -> str:
    return normalize(text).lower()


def refresh_sources(sources: list[tuple[int, RetrievalResult]], repository) -> list[tuple[int, RetrievalResult]]:
    records: dict[UUID, object] = {}
    out = []
    for number, source in sources:
        if source.document_id is None or source.generation_id is None:
            out.append((number, source))  # saved before versions were recorded
            continue
        if source.document_id not in records:
            records[source.document_id] = repository.get(source.document_id)
        record = records[source.document_id]
        if record is None or record.generation_id is None:
            out.append((number, source))
            continue
        if record.generation_id == source.generation_id:
            out.append((number, source.model_copy(update={"source_status": "current"})))
            continue
        out.append((number, _relocate(source, record)))
    return out


def _relocate(source: RetrievalResult, record) -> RetrievalResult:
    excerpt = _bare(source.content)
    texts = [(c, {_bare(c.resolved_text), _bare(c.content)}) for c in record.chunks]
    # Same text first (same chunker), then a chunk that contains the whole excerpt (e.g. larger chunks).
    chunk = next((c for c, t in texts if excerpt in t), None) or next(
        (c for c, t in texts if excerpt and any(excerpt in x for x in t)), None)
    if chunk is None:
        return source.model_copy(update={"source_status": "outdated"})
    blocks = {b.id: b for b in record.blocks}
    provenance = [p for bid in chunk.block_ids if bid in blocks for p in blocks[bid].provenance]
    pages = [p.page_number for p in provenance]
    return source.model_copy(update={
        "source_status": "relocated", "chunk_id": chunk.id, "block_ids": list(chunk.block_ids),
        "provenance": provenance, "page_range": (min(pages), max(pages)) if pages else None,
        "section_title": chunk.section_title, "generation_id": record.generation_id,
        "source_anchors": list(dict.fromkeys(blocks[b].source_anchor for b in chunk.block_ids
                                             if b in blocks and blocks[b].source_anchor)),
    })
