# Verification — Implementation

Implements System Design §11: citation existence, citation support, calculation (FR-VER-08), and a cross-check within the conversation's documents (FR-VER-06/07, limited: no independent sources). Not implemented: verification in notes (FR-VER-11), external sources.

Modules: `verification/claims.py` (claims, local checks), `verification/compute.py` (arithmetic), `verification/support.py` (prompt, parsing, verdict rules), `services/verification.py`, `storage/verification_repository.py`.

## Claims

One claim per sentence of a `library` or `unlabeled` segment, with its citation numbers; Markdown list and heading markers removed; under 8 characters skipped; at most 20 per answer. `model` segments are not checked against documents: their source type already marks them as not from the documents (§11.5); reports count them as `unchecked_segments`.

## Local checks (every answer, no model call)

Stored with each answer as `checks` (conversation messages and `/api/v1/ask`):

| Hint | Meaning |
|---|---|
| `uncited` | document-sourced sentence without a citation |
| `unknown_citation:n` | cites a source number that was not returned |
| `number_not_in_source:x` | a number (2+ digits, decimals, percentages) absent from the cited text; skipped for a result computed correctly from cited inputs |
| `calculation_error:expr` | arithmetic in the sentence does not compute |

Hints are not verdicts: a number may be written differently.

## Calculation

`verification/compute.py` recognizes explicit equations (`12 + 30 = 42`, parentheses, `× ÷ −`), shares
(`25% of 80 is 20`) and changes (`from 80 to 100, an increase of 25%`; year ranges are ignored). It
evaluates only numbers, `+ − × ÷` and parentheses, and compares at the stated precision (half a unit
of the last digit, at least 0.5% relative). Calculation outranks the model's judgement: a wrong result
makes the claim `conflicting` (`calculation_error`); a right one on inputs found in the cited text
makes an otherwise unsupported claim `computed` (`arithmetic_checked`). It shows the arithmetic is
right, not that the inputs are true.

## Citation support check (on request)

`POST /api/v1/conversations/{id}/messages/{message_id}/verification`. One model call with every claim and the answer's stored excerpts; the model returns JSON verdicts with verbatim quotes.

| Model verdict | Status (PRD §7.2) | Condition |
|---|---|---|
| supported | `supported` | at least one quote found in a cited excerpt |
| contradicted | `conflicting` | same |
| not_supported | `unsupported` | the cited text does not establish it |
| partial | `insufficient_evidence` | — |
| supported / contradicted without a found quote | `insufficient_evidence` | note `quote_not_found` / `no_verified_quote` |
| quote only from an uncited excerpt | `insufficient_evidence` | `suggested_citations` lists it |
| claim not returned by the model | `unverified` | `not_judged` |
| all cited sources deleted | `unverified` | `source_removed`; no model call if no source is left |

Uncited claims are judged against all excerpts; a supported one keeps note `uncited`.

The quote check keeps a model's judgement of a model's answer from counting as proof on its own: quotes are matched case- and whitespace-insensitively; `...` separates parts, each of which must occur. In a live run the judge quoted a sentence from a different chunk than the cited one; the claim was correctly reported `insufficient_evidence`.

A failed call or unreadable output is an HTTP error (502/503) and stores nothing: a failure is never shown as a result (§11.5).

## Cross-check (on by default; `?cross_check=false` skips it)

Up to 5 claims that are `unsupported`, `insufficient_evidence`, or supported only without a citation
are searched in the conversation's scope (3 passages each, excluding the claim's own citations; the
answer's uncited sources count as other passages). One more model call judges them, numbered from
101, with the same verbatim-quote rule. Findings are stored as `library_evidence` (`relation`
supports/conflicts, quote, document, chunk, pages): support adds `supported_by_other_source`
(the status stays: the citation was wrong); conflict sets `conflicting` (`conflicts_with_other_source`).
The report sets `cross_checked` and replaces `no_cross_validation` with `conversation_documents_only`;
if the scope cannot be searched (deleted collection, documents processing), `cross_check_unavailable`.

Reports are stored per run in `verifications(id, message_id FK messages ON DELETE CASCADE, created_at, payload)`; the conversation returns the newest per message. Each report lists `limitations`: `model_judgement`, `cited_text_only`, `no_cross_validation`, and `no_sources` when applicable.

Privacy: the request sends the claims and the answer's excerpts — the same data as answering.
