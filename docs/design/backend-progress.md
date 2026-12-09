# Backend implementation progress

## Phase 0 audit — 2026-12-07

Existing modules provide document upload, multi-format parsing, structured chunking,
SQLite document snapshots, collection memberships, dense/BM25/hybrid retrieval,
chunk corrections, grounded answers, streaming conversations, answer logs and basic
claim verification. Existing lifecycle services support retry, reprocessing,
interrupted-process recovery and deletion. These capabilities are partial coverage
of the V1 specification, not a claim of production readiness.

Baseline: `backend/.venv/bin/python -m pytest backend/tests -q` — 161 passed.
This is a regression baseline, not a retrieval or answering quality benchmark.
The evaluation datasets still require reproducible quality runs before changing
retrieval or generation strategies.

## Phase 1 increment

- `PATCH /api/v1/documents/{id}`: partial updates to title, authors and tags.
  A null title clears the override; empty lists clear authors or tags. Unknown
  fields, blank names and empty patches are rejected. User edits survive parsing.
- `GET /api/v1/documents`: adds `query`, `status`, `source_format`, `tag`,
  `sort_by` (uploaded_at, last_updated_at, title) and `order` (asc, desc).
  Search covers filename, title, authors and tags, case-insensitively.
  Filters compose with collection membership; totals are computed before pagination.
- `GET/PUT /api/v1/documents/{id}/progress`: stores a 1-based page number and
  normalized position within that page, with a server timestamp. Unread documents
  default to page 1, position 0, without an update timestamp. Known page counts
  constrain page selection. A PUT replaces the position; this is single-user state.

The existing document snapshot schema stores these fields without adding tables or
changing old response fields. Document deletion also removes saved progress.
Per-document locks serialize these writes with parsing and deletion within the
current single-process service.

## Remaining work

- Library filters currently load snapshots before filtering. Database-side indexing
  and queries will be needed for large libraries.
- Phase 1 now has journaled reprocessing publication and generation identifiers;
  durable task scheduling and chunk-edit recovery (Phase 6) are implemented below.
- Phases 2–6 are complete (below).
- No external model quality measurements or integration claims were added.

## Phase 1 follow-up: reprocessing rollback

Reprocessing now snapshots the previous document and stored vectors before
publication. If vector replacement, keyword replacement or document persistence
raises an exception, the service attempts to restore the previous vectors,
keyword entries and authoritative snapshot while holding the index write lock.
A successful rollback leaves the old version searchable and reports the failed
reprocessing attempt. If rollback also fails, the document is marked failed and
its indexes are cleaned up instead of serving inconsistent artifacts.

Fault-injection tests cover each publication step and rollback failure. This is
exception recovery within the existing single-process service, not an atomic
transaction across Chroma and SQLite: abrupt process termination during a switch
was addressed by the durable recovery journal described below.
Rollback temporarily retains the old document's vectors in memory.


## Phase 1 follow-up: durable publication recovery

Document summaries now include `processing_version` and `generation_id`. Existing
snapshots default to version 0 with no generation; each successfully published
parse increments the version and assigns a UUID. Failed processing preserves the
previous identifiers when rollback succeeds. This identifies processing outputs,
not historical original-file revisions, and does not retain every past version.

An additive, idempotent SQLite schema initialization creates
`document_publications`, with one pending JSON payload per document and cascading
deletion. Before switching serving indexes, the service commits the full target
snapshot, model identity, vectors and correction attachments to this journal.
The entry is removed only after publication completes or handled failure cleanup
finishes. No embedding provider credentials are stored in the journal.

Startup replays pending publications before repair, interrupted-task recovery and
vector garbage collection. Replay replaces both indexes, repairs correction
attachments and persists the target snapshot, then clears the journal. A crash
at any replay step can be retried. Recovery errors abort service initialization
and retain the journal so requests cannot use partially recovered state.
Before a target is journaled, the previous interrupted-processing policy remains
in effect. After journaling, abrupt termination completes the prepared target on
restart; ordinary handled exceptions still attempt the previous-version rollback.

Tests use fresh Python processes and `os._exit` after journal commit, vector
replacement, keyword replacement, document persistence and journal removal.
They verify generation identity, both indexes, obsolete collection cleanup and
repeated recovery without re-embedding. Other tests cover recovery retries,
first-processing recovery, correction links and journal deletion with documents.

Limitations: one API process remains required. Chroma and SQLite do not share a
transaction; the journal provides restart recovery, not simultaneous cross-store
commit. The journal temporarily duplicates a document snapshot and its vectors,
so storage grows with the largest in-flight document. Chunk edits use a separate
workflow and are not covered by this reprocessing journal. Power-loss/filesystem
corruption and multi-process coordination are outside these tests.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **176 passed**.
`git diff --check` passed. No retrieval or generation strategy changed, so no new
quality benchmark is claimed.

## Phase 1 follow-up: durable processing tasks

The default application composition now attaches a SQLite task repository and a
single background dispatcher to document processing. No queue server or additional
runtime dependency is required. Additive schema initialization creates
`processing_tasks`, an index for due work and a partial unique index allowing one
queued/running task per document. Enqueue commits the task and queued document
snapshot in one transaction. Task claiming uses a compare-and-swap transition;
per-document locks also exclude concurrent processing, deletion and metadata writes.

Task states are `queued`, `running`, `succeeded` and `failed`. Stored fields include
attempt count, maximum attempts, creation/update/start/finish timestamps, next
available time, a sanitized failure summary and the target generation UUID.
The default policy allows **3 total attempts** (the initial attempt plus 2 retries),
with 2-second and 4-second delays. Missing source files end the task immediately.
Other processing failures receive bounded retries; a failed reprocess can leave
its previous indexed version available. A manual retry creates a new task linked
through `retry_of`, preserving the old task and its attempt budget. Only the latest
failed task for a document can be manually retried.

Startup first replays prepared publications, then reconciles tasks. An already
published target generation is marked successful without running a parser or
embedding provider again. Unfinished attempts are requeued within their existing
budget; exhausted attempts are marked failed. A transient completion-write error
can also be reconciled by the running dispatcher after the executor releases its
document lock. Existing queued documents without task records keep the earlier
interruption policy and can be retried explicitly.

The FastAPI lifespan initializes/reconciles services before accepting requests,
starts the dispatcher and stops it on shutdown. Managed processing no longer
spawns a separate FastAPI background job for each request. Shutdown waits for the
current native parser/model call to finish; pending work stays durable. Lightweight
in-memory/test compositions without a task service retain the previous behavior.
Direct users of `get_services()` outside ASGI must explicitly start/stop the task
service if they want automatic dispatch.

### API additions

- `GET /api/v1/tasks?document_id=...&status=...&limit=20&offset=0`: filtered,
  paginated history, including the total before pagination.
- `GET /api/v1/tasks/{task_id}`: state, attempts, timestamps and failure summary.
- `POST /api/v1/tasks/{task_id}/retry`: returns a new queued task with HTTP 202.
  Nonfailed or superseded tasks return 409; unknown tasks return 404.
- Upload, process and document-retry responses add a nullable `task_id` while
  preserving their existing fields. Document summaries expose the associated
  `task_id` for polling. Uploads with `auto_process=false` do not create tasks.
- Deleting a document cascades to its task history and pending publication. A
  running document remains protected from deletion by the processing lock.

### Validation and limits

Tests cover atomic enqueue rollback, duplicate claims, exponential delay,
attempt exhaustion, manual retry history, source removal, old-version availability,
publication/task reconciliation, transient completion-write failure, worker and
HTTP lifespan behavior, pagination and error contracts. Fresh child processes
also exit abruptly while queued, during parsing and after publication; restart
recovers the task without generating the same published version twice.

This remains a **single API process** design; do not run multiple Uvicorn workers
against the same data directory. Interrupted parsing restarts from the beginning
of the pipeline; it does not checkpoint individual parser/model calls. The legacy
synchronous parse endpoint remains available and does not create background tasks.
Hard execution timeouts and cancellation of native parsing/model calls, task
retention policies and multi-process worker coordination remain future work.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **194 passed**.
`git diff --check` passed. Retrieval/generation strategies were unchanged.


## Phase 2 increment: public PDF URL imports

`POST /api/v1/resources/import` downloads and validates a public PDF, preserves
canonical source/final URLs, acquisition time and SHA-256, optionally assigns a
collection and queues the existing durable processing pipeline. Document summaries
expose the provenance fields. Duplicate URLs, redirect aliases and duplicate file
content are rejected without creating another retained document or task.

The downloader pins validated public IPs, verifies TLS with system trust plus
certifi, checks every redirect and enforces bounded DNS, connection/read/total
time, concurrency and byte limits. Invalid content, access-denied responses and
unsafe network targets do not enter the library. No HTML extraction or temporary
resource mode is simulated. See [Resource acquisition](resource-acquisition.md)
for API contracts, limits, consistency boundaries, references and live smoke-test
results.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **270 passed**.
The public Mozilla PDF.js demonstration PDF also passed a real HTTPS download
smoke test with certificate verification enabled. `git diff --check` passed.
No retrieval/generation quality benchmark was changed or claimed.


## Phase 2 increment: HTML article acquisition and extraction

The resource import API now automatically accepts PDF or HTML, sharing the same
pinned-IP transport, redirect checks and bounded download policy. Original HTML
bytes and their hash are authoritative snapshots; untrusted snapshots are served
as download-only attachments. HTML extraction runs without Docling or a browser.

The new parser extracts title/authors, heading levels, paragraphs, lists, code,
tables and safe source links. It filters known boilerplate and exposes heuristic
fallbacks/limitations through `extraction_warnings`. HTML is limited to 2 MiB, with
additional depth, node and table limits. No JavaScript, external assets or linked
resources are executed/fetched. Empty/script-only pages and recognizable small
login pages are rejected before creating documents/tasks.

Reader block responses expose heading levels, links and source anchors; search
and answer sources expose original URLs and anchors while retaining block IDs.
HTTP encoding/source context survives reprocessing, including user metadata edits.
Local HTML uploads use the same parser. The existing chunking and ranking strategy
was preserved, so this increment makes no retrieval quality benchmark claim.

See [Resource acquisition](resource-acquisition.md#html-article-extraction) for the
API extension, parsing limits, real public-document smoke test and known limits.
Temporary-resource expiration/isolation is implemented in the following increment.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **302 passed**.
`git diff --check` passed. A real HTTPS fetch of Python's public Data Structures
tutorial produced 149 blocks, 14 headings and 40 code blocks; only temporary files
were used, with no user-library writes or model calls.


## Phase 2 increment: isolated temporary resources

URL imports support `mode=temporary` with a default one-hour TTL (60–86,400 seconds).
Temporary records/files remain durable until expiration cleanup but are absent from
Library, collection/default retrieval and default task listings. Explicit document
IDs support search and stateless questions. Temporary Q&A logs and persistent
conversations are intentionally disabled; saved conversations/verification require
promotion to the library. Missing/expired selected-document IDs cannot leak into
persistent history.

Expired retained IDs return 410; physically removed IDs return 404. A separate
resource-maintenance thread cleans expired files, both indexes and cascading task,
publication/correction data every 30 seconds. Processing locks, publication checks
and completion-time validation prevent active processing or model generation from
serving an expired result. Startup purges expiration before journal/task recovery.
Transient deletion failure remains nonserving and is retried.

`GET /api/v1/resources/temporary` lists active temporary records.
`POST /api/v1/resources/{id}/save` promotes before expiry, reusing IDs, generation
and the blob while atomically updating mode/expiry and optional collection membership.
Promotion checks existing persistent URL/hash conflicts, and matching retries are
idempotent. A stale expiry scan cannot remove a promoted resource.

Old snapshots default to persistent. Mode/expiry fields use the existing snapshot
store; no new database engine, queue system or embedding/retrieval strategy was added.
See [Resource acquisition](resource-acquisition.md#temporary-resource-mode) for
contracts, retention boundaries, lifecycle checks and known single-process limits.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **329 passed**.
Fresh-process tests verify active isolation and expired-journal cleanup. `git diff
--check` passed. No retrieval/generation benchmark changes are claimed.


## Phase 2 completion: scholarly references, text URLs, extraction and chunking

- Imports accept DOI and arXiv references; landing-page `citation_*` metadata resolves the public
  full-text PDF and publication metadata (DOI, date, venue, authors). Inaccessible PDFs fall back to
  the landing page with a warning. Markdown/text URLs are imported. See
  [Resource acquisition](resource-acquisition.md#scholarly-references).
- PDF/DOCX record `extraction_strategy` and warnings (OCR, equations, image-only figures). See
  [Parsing](parsing.md#extraction-strategy-and-warnings).
- Chunk size and overlap are configurable and stored per document; changes flag reprocessing.
  A coverage check reports text that chunking did not include. See [Chunking](chunking.md#configuration).
- API additions to document summaries: `landing_url`, `publication`, `chunking`. Defaults keep
  existing chunking unchanged, so no retrieval quality change is claimed.

Not done: OCR quality was not re-measured (routing unchanged since M5); LaTeX equation recovery
and per-site landing-page scrapers are out of scope.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **344 passed**.
`git diff --check` passed. Live acquisition check listed in the resource document.


## Phase 3: reranking, context selection, diagnostics

- Optional cross-encoder reranking after dense, BM25 or hybrid retrieval (`RERANKER_MODEL`,
  `RERANK_CANDIDATES`, `RERANKER_DEVICE`); search requests take `rerank`. See
  [Retrieval](retrieval.md#reranking).
- Answers and conversation turns select evidence from spare candidates: near-duplicates dropped,
  6,000-token evidence budget, history by token budget; the Q&A log records the selection. See
  [Answering](answering.md#context-selection).
- Search diagnostics add the reranker's input order, rerank scores, timing and configuration.
- Fixed no-evidence replies are now English.

Defaults: reranking off; hybrid RRF parameters unchanged.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **351 passed**.


## Phase 4: provenance, calculation, cross-check

- Saved citations record the document generation and are relocated after reprocessing
  (`source_status`). See [Conversations](conversations.md#saved-citations-after-reprocessing).
- Arithmetic in answers is computed on every answer (`calculation_error`) and in verification
  (`computed`, or `conflicting` when wrong). New `unsupported` status for claims the cited text does
  not establish. See [Verification](verification.md#calculation).
- Verification cross-checks weak claims against other passages in the conversation's documents
  (support or conflict, verbatim quotes). See [Verification](verification.md#cross-check-on-by-default-cross_checkfalse-skips-it).
- Provider rate limits (HTTP 429) are reported as such instead of as a configuration problem.
- Answer evidence includes section titles and web addresses. The Assistant shows the new statuses,
  cross-check passages and citation states.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **357 passed**; frontend 63 passed.


## Phase 5: notebook and Notion export over MCP

- Highlights, notes, bookmarks and saved answers, anchored to blocks and followed across
  reprocessing. See [Notebook](notebook.md).
- MCP client (stdio, official SDK), controlled tool runner (allow-list, write confirmation, schema
  validation, timeouts, audit log), Notion through its official server. See
  [Integrations](integrations.md) and [ADR 0004](../adr/0004-mcp-stdio-servers-from-configuration.md).
- Notion export: destination search, exact preview, confirmation by content hash, no duplicate
  writes, resume after a partial failure.
- UI: Notebook page (filters, select, export dialog); Reader → Highlight / Add note / Notes tab with
  bookmarks; Assistant → Save to Notebook.

Tests use a local fake Notion MCP server; no write to a real Notion workspace has been made yet.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **370 passed**; frontend 67 passed.


## Phase 6: production readiness

- Chunk edits are published through the publication journal; a crash at any write completes on
  restart. See [Corrections](corrections.md#rebuilding).
- `GET /api/v1/ready` (readiness) next to `/health` (liveness).
- Uploads limited by `AVIATLAS_MAX_UPLOAD_MB` (default 200; 413).
- Dependencies: Docling, Chroma and OpenTelemetry stacks upgraded (Pillow 13); frontend on Vite 8,
  Vitest 4, KaTeX 0.19, jsdom 27. Audits clean except Chroma server advisories, which do not apply.
  The newer jsdom exposed a missing space in the Library collection links' accessible name; fixed.
- Docker Compose deployment, GitHub Actions CI. See [Deployment](deployment.md).

Not done: hard timeouts for parsing/embedding, task and audit-log retention, multi-user access.

Validation: `backend/.venv/bin/python -m pytest backend/tests -q` — **382 passed**; frontend 67 passed.
