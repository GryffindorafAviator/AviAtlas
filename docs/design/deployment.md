# Deployment and operations

Docker Compose on one machine. AviAtlas has no login, so the app is published on loopback only.

## Run

```sh
cp -n backend/.env.example backend/.env   # set the answer model key; optional NOTION_TOKEN
docker compose up --build
```

Open http://127.0.0.1:8080. The first document parse and first search download the Docling and
embedding models into the data volume, which takes several minutes once.

| Container | Image | Role |
|---|---|---|
| `backend` | `backend/Dockerfile`: Python 3.12, CPU PyTorch, Node.js 24 (for `npx` MCP servers) | API, one Uvicorn worker, non-root |
| `frontend` | `frontend/Dockerfile`: static build on unprivileged nginx | serves the app, proxies `/api` |

- Data: volume `aviatlas-data` at `/data` holds the database, Chroma, uploads, models (`HF_HOME`) and the npm cache.
  Back up the volume; `docker compose down -v` deletes it.
- Configuration: `backend/.env` (`env_file`). It is not copied into either image.
- The backend is not published; only nginx reaches it. Keep exactly one backend replica and one
  worker: processing, the index guard and recovery are in-process.
- To reach it from another machine, put it behind a reverse proxy with authentication; do not change
  the port binding to `0.0.0.0`.

## Performance

Containers run on CPU: Docker on macOS cannot use the Apple GPU (MPS). Parsing is slower than a
native run, and the optional cross-encoder reranker (`RERANKER_MODEL`, [Retrieval](retrieval.md))
dominates answer latency: `BAAI/bge-reranker-v2-m3` adds about 45 s per question with the default 20
candidates. In Docker, leave `RERANKER_MODEL` unset, lower `RERANK_CANDIDATES`, or run the backend
natively.

## Health

| Endpoint | Meaning |
|---|---|
| `GET /api/v1/health` | process is up (liveness) |
| `GET /api/v1/ready` | startup recovery done, database and storage writable, processing and cleanup workers running; 503 with the failing `checks` otherwise. Also reports `answer_model` (configured or not) and integration states, which do not affect readiness |

The backend container's health check calls `/ready`; the frontend starts once it passes.

## Security

| Area | Measure |
|---|---|
| Network | app on `127.0.0.1:8080`; backend unexposed; URL imports already SSRF-checked ([Resource acquisition](resource-acquisition.md)) |
| Uploads | `AVIATLAS_MAX_UPLOAD_MB` (default 200), enforced while streaming to disk and by nginx `client_max_body_size` |
| Browser | CSP `default-src 'self'` (inline styles allowed for UI components; `wasm-unsafe-eval` for PDF image decoders), `nosniff`, `no-referrer`, no framing ([`frontend/deploy`](../../frontend/deploy)) |
| Secrets | only in `backend/.env` (gitignored, `.dockerignore`d); MCP servers receive only the variables they name ([ADR 0004](../adr/0004-mcp-stdio-servers-from-configuration.md)) |
| Containers | both run as non-root |
| Dependencies | CI runs `pip-audit` and `npm audit`. Ignored: Chroma advisories PYSEC-2026-311, -3813, -3814, -3815, which concern Chroma's HTTP server; AviAtlas embeds Chroma and opens no port for it |

## CI

`.github/workflows/ci.yml` on pushes to `main`/`backend` and on pull requests: backend tests, frontend
tests and build, dependency audit, and `docker compose build`.

## Recovery

Crash recovery runs at startup before requests are served: pending publications (reprocessing and
chunk edits), processing tasks, temporary-resource expiry, interrupted deletions, keyword indexes
and conversations. See [backend progress](backend-progress.md) and [Corrections](corrections.md).
