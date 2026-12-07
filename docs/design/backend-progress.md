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
- Phase 1 still needs stronger atomic index publication and version tracking.
- URL acquisition, temporary resources, notes/annotations, MCP/Notion export,
  durable background jobs and production deployment remain outstanding.
- No external model quality measurements or integration claims were added.
