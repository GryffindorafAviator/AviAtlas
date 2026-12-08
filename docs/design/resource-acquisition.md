# Resource acquisition

## Scope and API

`POST /api/v1/resources/import` acquires a publicly accessible PDF, HTML article, Markdown or text
file, or a scholarly paper by DOI/arXiv reference ([below](#scholarly-references)), and queues it
for document processing:

```json
{
  "url": "https://papers.example/paper.pdf",
  "collection_id": "optional collection UUID"
}
```

Omit `collection_id` to import without a collection. A successful request returns
HTTP 202 with the existing processing response fields and a durable `task_id`:

```json
{
  "document_id": "document UUID",
  "status": "queued",
  "task_id": "task UUID",
  "message": "Document queued. Poll the document detail endpoint for status."
}
```

Download and PDF signature / HTML article validation complete **during the import request**.
Parsing, chunking, embedding and publication then run through the existing task
system. Poll `/api/v1/tasks/{task_id}` or the document endpoint for progress and
use the existing task retry API for processing failures. Download failures do not
create a processing task; the caller can submit a new import request.

Errors use the existing `{"detail": "..."}` contract:

| Status | Meaning |
|---|---|
| 400 | Unsafe URL, redirect policy violation, unsupported or non-article content |
| 404 | Requested collection does not exist |
| 409 | Duplicate source/content in the selected mode, busy processing, or conflicting save destination |
| 410 | Explicitly requested temporary resource has expired and has not yet been purged |
| 413 | Declared or streamed body exceeds the size limit |
| 422 | Invalid request schema, resource mode, TTL or temporary collection assignment |
| 429 | Concurrent download limit reached |
| 502 | DNS, TLS, connection, upstream HTTP or response-framing failure |
| 503 | Resource service is unavailable in the selected application composition |
| 504 | DNS, socket or total download timeout |

Document summaries add `source_url`, `resolved_url`, `acquired_at` and `sha256`.
The two URLs are canonicalized, with normalized host/default port and no fragment;
query strings remain part of source identity. Source metadata is persisted with
the file before queueing and remains intact through parsing and reprocessing.
The authoritative original resource remains available through the existing file API.
HTML snapshots are download-only attachments with `application/octet-stream` and
`nosniff`; the browser reader consumes extracted blocks rather than executing the snapshot.

## Module boundaries

- `acquisition/url_policy.py`: URL normalization, address policy and bounded DNS.
- `acquisition/pdf.py`: shared acquisition result, centralized limits, pinned HTTP/TLS
  transport, redirect handling, temporary streaming storage and format validation.
  `PublicPDFDownloader` remains PDF-only; `PublicResourceDownloader` accepts PDF and HTML.
- `parsing/html_parser.py`: bounded, non-rendering article extraction and metadata.
- `parsing/router.py`: selects HTML extraction without loading Docling, with a
  metadata-aware path for the HTTP charset and final source URL.
- `services/resources.py`: source deduplication, collection validation, provenance
  persistence and dispatch into `DocumentService`/`TaskService`.
- The composition root creates one resource service; no embedded browser, queue
  server or additional orchestration framework is introduced.

## Limits and connection policy

`DownloadPolicy` defaults to 20 MiB, 30 seconds for the complete network download,
a 10-second socket timeout, 3 redirects and 2 concurrent downloads. HTML has an
additional 2 MiB limit. PDF and HTML share the same download/concurrency policy. DNS resolution
uses at most 4 in-flight native lookups and waits within the remaining request
budget. A timed-out lookup retains its slot until the native resolver returns,
so repeated requests cannot grow an unbounded DNS executor queue.

Only HTTP/80 and HTTPS/443 are supported. Userinfo, control characters, whitespace,
backslashes, scoped addresses and malformed hosts are rejected. Every DNS answer
must be public before any connection is made; private, loopback, link-local,
multicast, reserved and shared-address-space targets are rejected. IPv6 mapped,
tunnel and known NAT64 addresses are also rejected. Azure's special platform IP
168.63.129.16 is blocked explicitly because it is a public-looking infrastructure
address, rather than a normal external resource. See
[Microsoft's platform-address description](https://learn.microsoft.com/en-us/azure/virtual-network/what-is-ip-address-168-63-129-16).

Connections use a validated numeric IP directly. HTTP Host and TLS identity remain
bound to the original hostname, avoiding a second hostname resolution between
validation and connection. Failed response openings can fall back to another
validated address, within the same deadline. Response bodies are not retried.
HTTPS uses the default validating SSL context plus the explicit
[certifi CA bundle](https://github.com/certifi/python-certifi); certificate and
hostname checks remain enabled. Environment proxy settings, cookies and
caller-supplied authorization headers are not used.

Every redirect is independently validated and resolved. HTTPS downgrade, redirect
loops and excessive hops are rejected. Restricted/login responses are not retried
with credentials or different identities. Compressed HTTP content is rejected;
streamed and declared sizes are checked independently. Unsupported transfer
encodings, conflicting length/framing headers and incomplete declared bodies are
rejected. A socket shutdown timer also interrupts slow response headers and body
reads at the total deadline. PDF magic must appear within the first 1024 bytes;
full PDF parsing remains the existing parser's responsibility.

This application-layer policy follows the address validation and redirect concerns
in the [OWASP SSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
Deployment-specific egress rules remain necessary for network-specific internal
services that use otherwise public addresses; this policy does not claim to know
every deployment's routing topology.

## Consistency and recovery

Original and redirect-resolved URLs are checked before/after acquisition, under a
service lock for the final check and document creation. Existing SHA-256 upload
deduplication also catches copies at different URLs or previously uploaded files.
A changed body at an existing URL is rejected rather than silently overwriting a
source; URL refresh/version history is future work.

Download failure closes temporary storage before a library record is created.
Queue failure after successful persistence leaves an `uploaded` document and its
source metadata available for explicit processing through the document API.
Collection membership follows the existing collection transaction contract; this
increment does not introduce a single transaction spanning files, memberships and
queue insertion. A missing/deleted collection is checked before downloading and
again before document creation.

## Verification and remaining scope

Deterministic tests cover URL/address policy, mixed public/private DNS answers,
bounded DNS waiting, pinned sockets, Host/TLS identity, proxy isolation, redirect
policy, size/framing/type validation, temporary-file cleanup, deadline shutdown,
concurrency slots, deduplication, provenance, collection selection, task queueing
and the existing document question-answering workflow. Socket-pair protocol tests
exercise actual `http.client` behavior without sending traffic to private servers.

A manual HTTPS smoke test downloaded Mozilla PDF.js's public demonstration file
from `https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf`:
1,016,315 bytes, SHA-256
`3662ff519e485810520552bf301d8c3b2b917fd2f83303f4965d7abed367e113`.
The temporary file was removed; the test did not add a document to the user's
library or run production parsing/model providers. W3C's sample URL returned
HTTP 403 and was left restricted; no access-control bypass was attempted.
The initial Python installation lacked its default CA file; loading certifi fixed
TLS trust validation without changing the machine's certificate settings.

Authenticated resources,
durable download jobs and download cancellation
are not implemented by this increment. The application remains single-process.
Native DNS calls are not forcibly cancelled when their request deadline expires;
resolver slots bound the outstanding calls while the OS completes them.

Final regression run: `backend/.venv/bin/python -m pytest backend/tests -q` —
**270 passed**. `git diff --check` also passed.


## HTML article extraction

The same import API now detects HTML from `text/html`/`application/xhtml+xml`, or
an HTML document signature when a generic/missing MIME type is returned. The
original bytes are retained and hashed, including the original character encoding.
HTTP charset, BOM and HTML meta charset declarations are supported; undeclared
non-UTF-8 text can use Windows-1252 with an explicit inference warning. The saved
HTTP content type is passed back to the parser during every reprocessing run.
Local `.html`/`.htm` uploads use the same parser.

The extractor selects a substantive `<article>`, then `<main>`/`role=main`, then a
body fallback. Body fallback is labeled heuristic. It removes scripts, forms,
known navigation/advertising containers and hidden nodes. It never renders a DOM,
executes JavaScript or fetches scripts, stylesheets, images, linked pages or XML
entities. Short/empty documents and recognizable small login gates are rejected
before library insertion. Minimum substantive body content is 80 characters.

Preserved outputs include headings (levels 1–6), paragraphs, list items, code
whitespace, table cells/captions, available author metadata and HTTP(S)/relative
links. Safe `<base href>` values affect link resolution only; they do not change
source identity or trigger a request. HTTP charset and source URL context are
reused by the background pipeline. Titles and author edits still survive
reprocessing through the existing user-override rules.

Reader block responses add `heading_level`, `source_anchor` and `links` (`text`,
`url`). Anchors prefer the element/section ID, then a preceding heading anchor.
Retrieval/answer source objects add `source_url` and `source_anchors`, retaining
existing document/chunk/block identifiers. HTML does not invent PDF page numbers
or bounding boxes. The retrieval ranking and chunking algorithm are unchanged.
Document summaries add `extraction_strategy` and `extraction_warnings`.

The parser caps the source at 2 MiB, tree nodes/text fragments at 30,000 and nesting
at 128. Tables with more than 128 columns, 2,000 rows or 10,000 cells are rejected
rather than expanded without bound. Row/column spans are flattened with a warning.
Anchor IDs over 512 characters are omitted with a warning; link URLs are capped
at 4,096 characters, labels at 512, and link metadata at 128 entries per block.
Visible link text remains in the body even when navigation metadata is bounded.

Extraction is heuristic, not browser-equivalent. External/computed CSS, JavaScript
content, complex layout and malformed markup can affect selection or visibility.
Multi-column table structure, nested lists/tables, publication metadata and
arbitrary publisher-specific boilerplate may need future extractor improvements.
HTML reader strings and metadata remain untrusted source content; clients should
display them as text/code and must not treat them as trusted application markup.
Native extraction does not bypass authentication or paywalls.

A real HTTPS smoke test against Python's public tutorial at
`https://docs.python.org/3/tutorial/datastructures.html` downloaded 111,008 bytes
and produced 149 blocks, 14 headings and 40 code blocks, with title
`5. Data Structures`. It used temporary storage only, with no library writes or
model calls. Tests also cover GB18030 text across reprocessing, optional closing
tags, inline whitespace, source navigation, raw-snapshot response headers,
reader/search/answer integration, rejection of nonarticles and complexity limits.

Final HTML regression run: `backend/.venv/bin/python -m pytest backend/tests -q` —
**302 passed**. `git diff --check` passed.


## Temporary resource mode

URL imports now accept a storage mode. Existing clients remain persistent by
default; the local upload endpoint remains persistent in this increment.

```json
{
  "url": "https://papers.example/article",
  "mode": "temporary",
  "ttl_seconds": 3600
}
```

PDF and HTML use the same path. Temporary lifetime defaults to one hour and can
be set from 60 through 86,400 seconds. It starts after download, when the resource
is persisted, and includes processing time. Retries and restart do not reset the
original deadline. Persistent imports reject `ttl_seconds`; temporary imports
reject `collection_id` until saved. Request-schema violations return 422 before
network access. Processing responses/document summaries expose `resource_mode`
and an absolute timezone-aware `expires_at` (null for persistent documents).

`DocumentRecord` adds backward-compatible fields: old records load as persistent.
Temporary snapshots require an explicit timezone-aware expiration. Original files
are initially stored under `uploads/temporary`; parsed snapshots, corrections,
keyword entries and vectors retain document-scoped identifiers in the existing
stores. Temporary data is durable until application cleanup; it is not memory-only.

### Scope isolation and temporary questions

- `/api/v1/documents` and default/collection retrieval scopes exclude temporary
  resources, including skipped-document IDs. Collection assignment is rejected.
- `GET /api/v1/resources/temporary?limit=20&offset=0` lists unexpired temporary
  resources with the existing paginated document-list schema.
- Explicit `document_ids` can select temporary resources through the existing
  `/search`, `/search/debug`, `/ask` and single-document question APIs. Explicit
  mixtures of permanent and temporary documents are allowed; there is no implicit
  inclusion in library-wide retrieval.
- Default task listings hide temporary task history. An explicit `document_id`
  filter or known task ID can inspect its active task before expiration.
- Temporary one-shot questions do not persist Q&A logs. A scope keeps its temporary
  marker even if cleanup/promotion happens after resolution, preventing an error
  path from accidentally persisting the temporary question or selected text.
- Persistent conversations reject temporary documents. Save to the library before
  creating durable conversation history or message-based verification. Temporary
  selected text must identify an explicitly selected live document; a stale or
  missing selected-document ID is rejected before message/log creation.

This is resource-scope isolation within the existing single-user backend, not a
new multi-user authorization or tenant isolation system. Raw file and content APIs
remain accessible by explicit live document ID, subject to the normal expiry check.

### Expiration and cleanup

New explicit reads, processing/retry/save requests and scope resolution refuse a
retained expired resource with HTTP 410. It disappears from temporary listings
immediately, before physical deletion. Search/answer completion also rechecks live
temporary IDs; an answer that finishes after expiration is discarded and not logged.
After physical deletion, normal missing-document/task errors are 404. Already sent
bytes and content delivered to an authorized external model cannot be recalled.

The ASGI lifespan starts/stops a maintenance thread with the resource service.
It scans on startup and every 30 seconds, independently of the processing worker.
`get_services()` users outside ASGI must start/stop the resource service explicitly
for periodic cleanup, or call `documents.cleanup_expired()` themselves.

Cleanup uses the existing document lock/deletion workflow and index write guard:
remove vector/keyword artifacts and the original file, then delete the authoritative
row. Foreign-key cascades remove task history, pending publication journals,
corrections and memberships; reading progress/parsed blocks/chunks live in the
deleted snapshot. No temporary conversation or Q&A answer history is created to
retain its excerpts. New data stores must participate in this lifecycle if added.

An active parser holds the document lock, so cleanup skips it rather than deleting
its input midway. Publication checks the deadline, and the worker removes an expired
result instead of retrying it or serving it. Failed cleanup leaves a nonserving
`deleting` record and is retried by maintenance/startup. With the application stopped,
physical data stays on disk until the next startup; access deadlines are not renewed.
Expired resources are purged **before** prepared publications/tasks are recovered,
so an old journal cannot resurrect an expired resource. These are application-level
logical deletions, not a guarantee of erasure from filesystem/database backups or
external providers.

### Save to library

```http
POST /api/v1/resources/{document_id}/save
Content-Type: application/json

{"collection_id": "optional destination collection UUID"}
```

Send `{}` to save without a collection. Before expiration, this returns the
persistent document summary with the same ID, original file, chunks and generation;
no download or embedding rebuild occurs. Mode/expiry removal and optional collection
membership are committed in one SQLite transaction. The original blob path may
remain under `uploads/temporary`; mode/expiry metadata, not the directory name,
controls retention. Do not independently sweep that directory.

Processing in progress returns 409; queued/ready/failed resources can be saved.
If a persistent resource already has the same original/final URL or content hash,
return 409 and leave the temporary record unchanged. Duplicate detection is otherwise
partitioned by mode: a temporary session can inspect an already saved source without
reusing its permanent record. Expired temporary duplicates do not prevent a new import.

Retrying a completed save with the same destination is idempotent and returns the
saved record without rewriting timestamps or indexes. A different destination on
a repeated save returns 409; use existing collection-management APIs to change it.
An ordinary persistent import cannot be converted by this endpoint. Cleanup rechecks
mode under the document lock, so a stale cleanup scan cannot delete a promoted blob.

### Temporary-resource validation

Tests cover library/collection/task isolation, explicit scopes, TTL validation,
PDF/HTML import, source reads after expiration, omitted logs, rejected persistent
conversations, stale selected text, expiry/deletion during generation, idempotent
save, duplicate conflicts and atomic collection rollback. Cleanup tests cover
corrections/progress/tasks/indexes, transient deletion failure, active parsing,
background maintenance and promotion races. Fresh Python processes verify active
resource isolation across restart and deletion of an expired pending publication
before any re-embedding or replay.

Final temporary-resource regression run:
`backend/.venv/bin/python -m pytest backend/tests -q` — **329 passed**.
`git diff --check` passed.


## Scholarly references

`url` also accepts a DOI (`doi:10.x/y` or bare `10.x/y` → `https://doi.org/…`) or an arXiv
identifier (`arXiv:1706.03762`). arXiv PDF links are rewritten to the abstract page so the
import gets metadata. `acquisition/scholarly.py` does the mapping; no third-party API is called.

When the downloaded page is HTML, its Highwire Press `citation_*` meta tags (the tags Google
Scholar indexes; emitted by arXiv, ACL Anthology, PMC, OpenReview and most publishers) are read:

1. `citation_pdf_url` names the full text → download it as a second, PDF-only request under the
   same policy (its own 30 s budget; the page's download slot is released first).
2. PDF unavailable (HTTP error, not a PDF, too large, timeout) → import the landing page itself
   if it has article text, with a warning that it may be only the abstract. Otherwise 400.
   Paywalls and logins are reported, never bypassed.
3. No citation tags → ordinary HTML article import.

Stored: `source_url` (the reference as resolved, e.g. the doi.org URL), `landing_url`,
`resolved_url` (the PDF) and `publication` (`doi`, `arxiv_id`, `published`, `venue`, `pdf_url`).
A DOI used for the import is kept when the page omits it. Title and authors from the tags take
precedence over the parser's; user edits take precedence over both and survive reprocessing.
Duplicate detection compares all three URLs, so the same paper via DOI, landing page or PDF link
is one document.

Limits: one publisher redirect chain must fit in 3 redirects and stay on HTTPS; landing pages
that need JavaScript to show the tags, or that block automated clients, are not resolved.

Live check (2026-12-08, temporary files only, no library writes, no model calls): `arXiv:1706.03762`
→ 2,215,244-byte PDF with 8 authors; `https://aclanthology.org/N19-1423/` → PDF with DOI and venue;
`10.48550/arXiv.1810.04805` → doi.org → arXiv → PDF.

## Markdown and text URLs

`text/markdown`, `text/x-markdown` and `text/plain` responses are accepted, as are generic types
(`application/octet-stream`) for `.md`, `.markdown` and `.txt` paths. Markdown is chosen by type or
suffix; otherwise plain text. Limit 2 MiB. The body must decode as UTF-8 or GB18030 and contain text,
checked before a record is created. The existing Markdown/text parsers process it. Raw file URLs
work (e.g. `raw.githubusercontent.com`); repository *pages* are HTML and go through HTML extraction.
