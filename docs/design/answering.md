# Answering — Implementation

Implements System Design §10 for single questions. Status: M1. Multi-turn answering: [conversations.md](conversations.md); it reuses the modes, segments, and selection rules below.

Entry: `POST /api/v1/ask` → `QuestionAnsweringService.answer` (`services/qa.py`). Retrieval is hybrid (see [retrieval.md](retrieval.md)).

## Modes

| `mode` | Instructions | No evidence |
|---|---|---|
| `grounded` (default) | Answer only from evidence; cite `[n]` | Model not called; fixed reply |
| `open` | May add own knowledge; mark sections `[LIBRARY]` / `[MODEL]` | Model still called |

Fixed replies (English): `NO_EVIDENCE` (scope had documents, nothing retrieved), `NO_DOCUMENTS` (empty scope). Grounded mode skips the model here because, given no evidence, it would answer from its own knowledge and break the mode.

## Context selection

`answering/context.py`. Retrieval returns `min(2 × top_k, 20)` candidates; selection keeps them in
rank order up to `top_k`, dropping:

| Reason | Rule |
|---|---|
| `duplicate` | ≥ 80% of its terms are in one already chosen source (same passage in two documents, overlapping chunks) |
| `budget` | would push estimated evidence past 6,000 tokens; the top candidate is always kept |

Citation numbers are assigned after selection. Documents are not forced in for diversity; rank decides.
Tokens are estimated without a tokenizer: one per CJK character, one per four other characters.
Conversation history keeps the newest whole exchanges within 2,000 estimated tokens (was 8,000
characters). Evidence and history are JSON fields of the request, separate from the instructions,
which tell the model to treat them as untrusted content.

The Q&A log records the selection as `context`: `evidence_tokens`, `selected`, `dropped` (chunk id,
rank, reason); `GET /api/v1/logs/{id}` returns it.

Each evidence item carries `citation`, `document`, `pages`, `text`, and `section` / `url` when known.

## Segments

`answering/segments.py` splits output on line-leading `[LIBRARY]` / `[MODEL]`:

- `grounded`, no markers → one `library` segment.
- `open`, no markers → one `unlabeled` segment. Defaulting it to `library` would present possible model knowledge as document content.
- Text before the first marker → `unlabeled`. Adjacent segments of the same type are merged.

Labels are the model's own claims, not verification. Real-model adherence to markers is untested.

`invalid_citations`: cited numbers outside `1..len(sources)`.

## Selected text

`selection {text ≤ 2000, document_id?, page_number?}` is appended to the retrieval query, since questions like "explain this" carry no searchable terms on their own, and sent to the model as `selected_passage`. The frontend captures it from the PDF text layer.

## Response

`SourceAwareAnswer`: `answer`, `segments`, `sources` (retrieval results), `mode`, `invalid_citations`, `document_ids`, `skipped_document_ids`.
