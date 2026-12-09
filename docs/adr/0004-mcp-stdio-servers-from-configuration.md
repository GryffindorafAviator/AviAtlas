# ADR 0004 — MCP servers as local stdio processes, registered in configuration

| Field | Description |
|---|---|
| Status | Accepted |
| Date | 2026-12-08 |
| Related | Backend design §3.13–3.14; [docs/design/integrations.md](../design/integrations.md) |

## Decision

1. The backend is an MCP client. Servers run as local child processes over stdio (official `mcp` SDK), one long-lived session per server.
2. Servers are registered only in server-side configuration (built-in Notion, plus an optional JSON file). The API can list, check and use them, never add them.
3. Credentials stay in the environment. Registrations name the variables to pass (`${VAR}`); the child gets those plus the SDK's safe default set.
4. Notion uses its official server (`@notionhq/notion-mcp-server`, pinned) with an internal-integration token, not the hosted server with OAuth.

## Reasons

- Registering a server means running a command: allowing it through the API would be remote code execution.
- A token in `.env` needs no OAuth flow, token store or refresh, and works the same headless and in tests (a fake stdio server stands in for Notion).
- Pinning the package makes a server update a reviewed change.

## Consequences

- The user creates a Notion integration and shares destination pages with it.
- Node.js (`npx`) is required for Notion; the first start downloads the package.

## Revisit when

- AviAtlas is deployed for more than one user (per-user OAuth with the hosted server).
- A target is only available as a remote (HTTP) MCP server.
