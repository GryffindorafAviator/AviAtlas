# Chunking — Implementation

Implements System Design §5.4. Status: M5. `chunking/structured_chunker.py`, version `structured-v1` (stored per document as `metadata.chunker`).

## Rules

| Block | Rule |
|---|---|
| table | Own chunk with its caption (adjacent before or after) and the headings directly above. Over `max_chars × slack`: split by rows; every part repeats caption and header row. |
| equation, code | Never split; stays with the preceding text; may push a chunk to `max_chars × slack`. |
| heading | Starts a new chunk once the current one has `min_chars`; never ends a chunk. |
| paragraph over `max_chars` | Split at sentence ends (`。！？；!?` or `.;` + space); a longer sentence is cut hard. |
| other | Packed greedily up to `max_chars`. |

Parameters: `max_chars = 1000`, `min_chars = 200`, `slack = 1.5`, `overlap_chars = 0`.

## Configuration

Environment (`backend/.env`): `AVIATLAS_CHUNK_MAX_CHARS`, `AVIATLAS_CHUNK_MIN_CHARS`,
`AVIATLAS_CHUNK_OVERLAP_CHARS` (0 to half of max). Invalid values stop startup. The settings are
stored per document as `metadata.chunking` (API: `chunking`); a document indexed with other
settings or another chunker version reports `needs_reprocess`. Documents from before settings were
recorded count as the defaults. Reprocessing with new settings changes chunk text, so earlier chunk
corrections may need review ([corrections.md](corrections.md)).

Overlap: a text chunk starts with the last whole sentences (≤ `overlap_chars`) of the previous text
chunk in the same section. It never crosses a heading or table and repeats equations/code only
whole. `metadata.overlap_chars` gives the length of the repeated prefix. Default 0: whether overlap
helps is for the evaluation to decide.

## Coverage check

After chunking, `chunking/coverage.py` verifies every block's characters appear (whitespace
ignored, overlap excluded) in the chunks citing it; split tables pass when each line appears.
Failures are logged and added to `extraction_warnings`; the document is still published.

`section_title`: the heading of the section contributing most of the chunk's text. `metadata.kind`: `text` or `table`; split tables add `part`, `parts`.

Without `min_chars`, papers with many numbered headings produce chunks of a heading and one sentence.

## Effect (Attention paper)

| | Before (greedy) | After |
|---|---|---|
| Chunks | 42 | 49 (43 text, 6 table) |
| Largest | 9608 chars | 988 chars |
| Equations with text | 0 / 5 | 5 / 5 |

## Existing documents

Documents chunked by an older version or other settings report `needs_reprocess`. Reprocessing keeps the previous version searchable until the new one is published ([backend-progress.md](backend-progress.md)).

## Known limit: embedding window

The embedding model reads at most 128 tokens (`max_seq_length`). A 1000-character chunk is roughly 200–250 tokens, so dense retrieval sees only its beginning; BM25 sees all of it. Options: smaller chunks or a long-context model (e.g. BGE-M3, 8192 tokens), decided with evaluation (M3).
