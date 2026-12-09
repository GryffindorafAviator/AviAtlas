# Integrations and Notion export

MCP client, controlled tool execution, and the Notion export workflow (backend design §3.13–3.14).
Why stdio servers from configuration with a token: [ADR 0004](../adr/0004-mcp-stdio-servers-from-configuration.md).
Code: `integrations/` (`config`, `mcp_client`, `tools`, `notion`, `document`), `services/exports.py`,
`storage/integration_repository.py`.

## Setup (Notion)

1. Notion → Settings → Connections → Develop or manage integrations → new internal integration.
2. `backend/.env`: `NOTION_TOKEN=<secret>`; restart the backend.
3. In Notion, share each destination page with the integration (page menu → Connections).

Requires Node.js (`npx`). Server: `@notionhq/notion-mcp-server@2.6.1`. `NOTION_TIMEOUT_SECONDS`
(default 30) bounds each call; the first start may take longer (package download, 60 s limit).

Other servers: JSON file named by `AVIATLAS_MCP_CONFIG` (format in `integrations/config.py`);
env values must be `${VAR}` references.

## Tool execution

Every call goes through `ToolRunner.call`, in order:

1. server registered and its variables set — else 404 / 503 naming the missing variable
2. tool in `allowed_tools` — else 403
3. tool in `write_tools` needs `confirmed` — else 409
4. server started (reused; restarted on the next call after it exits) and provides the tool — else 503
5. arguments valid against the tool's input schema — else 400
6. call with the server's timeout (504; the request is cancelled); a failed call is not retried

Notion tools allowed: `API-get-self`, `API-post-search`, `API-retrieve-a-page` (read);
`API-post-page`, `API-patch-block-children` (write). Tools are invoked only by user actions;
no model selects tools.

Audit log (`integration_events`): time, server, tool, write, outcome (`ok`, `denied`, `invalid`,
`unavailable`, `timeout`, `error`), duration, SHA-256 of the arguments, short error. No content.

External data is untrusted: tool descriptions are shown as text; search results contribute only
ids, titles and `https` URLs. The Notion server reports API errors as normal results
(`{"status": "error"}`); they are raised as 502. It also decodes string arguments that look like
JSON, so text wrapped in `[]`, `{}` or `""` gets a trailing zero-width space.

## Export workflow

1. Choose a destination page (`GET /exports/notion/destinations?query=`).
2. `POST /exports/notion/preview` `{note_ids, title?, destination_id?}` → Markdown of exactly
   what will be written, block count, warnings, `content_hash`, and `duplicate` if this content
   was already written to that page.
3. `POST /exports/notion` with the same items and `content_hash` writes a new child page:
   first 100 blocks with the page, the rest appended in batches of 100.

| Rule | |
|---|---|
| Content changed since the preview | 409, nothing written |
| Same content already completed on that page | not written again (`written: false`) unless `allow_duplicate` |
| Failure after the page was created | record kept with blocks written; exporting again appends the rest to the same page |

Sent: selected items' text and notes, document names, page numbers, web links of imported
documents; for answers the question, answer, cited sources' locations and the latest verification
(claims and statuses). Never local paths. Layout: items grouped by document, then saved answers,
then notes without a document. Default title: `Notes on <document>`, the question of a single
answer, or `AviAtlas notes`.

Limits: 200 items per export; 2,000 characters per rich-text run (longer text split).
Known gap: if the page is created but the response is lost (timeout), a retry creates a second page.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/v1/integrations` | status per server: `not_configured`, `disconnected`, `connecting`, `connected`, `failed`; missing variables |
| POST | `/api/v1/integrations/{name}/check` | start, list tools; Notion also returns the account name |
| GET | `/api/v1/integrations/{name}/tools` | discovered tools with `allowed`, `write` |
| GET | `/api/v1/integrations/audit/events` | audit log, newest first |
| GET | `/api/v1/exports/notion/destinations` | pages shared with the integration |
| POST | `/api/v1/exports/notion/preview` | |
| POST | `/api/v1/exports/notion` | |
| GET | `/api/v1/exports` | export history |
