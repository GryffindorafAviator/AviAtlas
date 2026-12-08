# Public PDF resource acquisition

## Scope and API

`POST /api/v1/resources/import` acquires a publicly accessible PDF and queues it
for persistent document processing:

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

Download and PDF signature validation complete **during the import request**.
Parsing, chunking, embedding and publication then run through the existing task
system. Poll `/api/v1/tasks/{task_id}` or the document endpoint for progress and
use the existing task retry API for processing failures. Download failures do not
create a processing task; the caller can submit a new import request.

Errors use the existing `{"detail": "..."}` contract:

| Status | Meaning |
|---|---|
| 400 | Unsafe URL, redirect policy violation, unsupported or non-PDF content |
| 404 | Requested collection does not exist |
| 409 | Original/final resource URL or file content already exists |
| 413 | Declared or streamed body exceeds the size limit |
| 422 | Invalid request schema; unsupported fields such as temporary mode |
| 429 | Concurrent download limit reached |
| 502 | DNS, TLS, connection, upstream HTTP or response-framing failure |
| 503 | Resource service is unavailable in the selected application composition |
| 504 | DNS, socket or total download timeout |

Document summaries add `source_url`, `resolved_url`, `acquired_at` and `sha256`.
The two URLs are canonicalized, with normalized host/default port and no fragment;
query strings remain part of source identity. Source metadata is persisted with
the file before queueing and remains intact through parsing and reprocessing.
The authoritative original PDF remains available through the existing file API.

## Module boundaries

- `acquisition/url_policy.py`: URL normalization, address policy and bounded DNS.
- `acquisition/pdf.py`: acquisition result, centralized limits, pinned HTTP/TLS
  transport, redirect handling, temporary streaming storage and PDF validation.
- `services/resources.py`: source deduplication, collection validation, provenance
  persistence and dispatch into `DocumentService`/`TaskService`.
- The composition root creates one resource service; no embedded browser, queue
  server or additional orchestration framework is introduced.

## Limits and connection policy

`DownloadPolicy` defaults to 20 MiB, 30 seconds for the complete network download,
a 10-second socket timeout, 3 redirects and 2 concurrent downloads. DNS resolution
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
full parsing remains the existing parser's responsibility.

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

HTML articles, academic landing-page resolution, authenticated resources,
temporary-resource expiration, durable download jobs and download cancellation
are not implemented by this increment. The application remains single-process.
Native DNS calls are not forcibly cancelled when their request deadline expires;
resolver slots bound the outstanding calls while the OS completes them.

Final regression run: `backend/.venv/bin/python -m pytest backend/tests -q` —
**270 passed**. `git diff --check` also passed.
