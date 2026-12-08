"""Check that chunking kept every block's text, so content is never lost silently."""
from __future__ import annotations
import re
from uuid import UUID

from aviatlas.parsing.models import Block
from aviatlas.retrieval.models import RetrievalChunk

_SPACE = re.compile(r"\s+")


def _bare(text: str) -> str:
    # Chunkers may rejoin split sentences with different whitespace; characters must survive.
    return _SPACE.sub("", text)


def incomplete_blocks(blocks: list[Block], chunks: list[RetrievalChunk]) -> list[UUID]:
    """Blocks with text whose characters are not all present in the chunks that cite them.

    Overlap copied from the previous chunk is ignored. A block is covered when its text
    appears in order across its chunks, or (split tables, which repeat the header in every
    part) when each of its lines appears in them.
    """
    bodies: dict[UUID, list[str]] = {}
    for chunk in chunks:
        body = chunk.content[chunk.metadata.get("overlap_chars", 0):]
        for block_id in chunk.block_ids:
            bodies.setdefault(block_id, []).append(body)
    missing = []
    for block in blocks:
        text = _bare(block.content)
        if not text:
            continue
        joined = _bare("".join(bodies.get(block.id, [])))
        if text in joined:
            continue
        if all(_bare(line) in joined for line in block.content.splitlines()):
            continue
        missing.append(block.id)
    return missing
