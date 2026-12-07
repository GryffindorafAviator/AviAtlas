# AviAtlas frontend

React 19 + Vite + TypeScript, Tailwind v4, shadcn/ui (Radix), React Router. Design: [ui-design.md](../docs/design/ui-design.md).

## Run

Start the backend (see [docs/README.md](../docs/README.md)), then, with Node.js 22.22+:

```sh
cd frontend
npm ci
npm run dev
```

Open http://127.0.0.1:5173. `/api` is proxied to FastAPI on port 8000 in development only; a production host must route `/api` to the backend. There is no authentication, so do not expose this setup publicly. Provider credentials belong in `backend/.env`, never here.

```sh
npm run build
npm test
```

## Structure

| Path | Contents |
|---|---|
| `src/index.css` | Design tokens (Arctic Ivory / Deep Space) and Tailwind theme |
| `src/components/ui/` | shadcn components (`npx shadcn@latest add …`) |
| `src/components/layout/` | App shell: sidebar, header, theme menu, ⌘/Ctrl+K command menu |
| `src/components/reader/` | Reader toolbar, PDF and text views, contents, thumbnails, document search |
| `src/components/assistant/` | Answers (Markdown, math, citations), composer, conversation history and menu, verification |
| `src/components/developer/` | Retrieval inspector and Q&A logs (Settings → Developer tools) |
| `src/components/search/` | Discover results, preview, and scope picker |
| `src/pages/` | One component per route, each loaded as its own chunk |
| `src/hooks/` | Data hooks (documents with 3 s status polling, collections, chat) |
| `src/lib/` | Formatting, navigation, preferences, reading history, PDF helpers |
| `src/api.ts` | API client, SSE reader, shared types |

## Routes

| Route | Page |
|---|---|
| `/` | Home: ask, continue reading, recent documents, conversations, collections |
| `/library?collection=` | Documents and collections |
| `/reader/:documentId?page=&block=&conversation=` | Reader: contents, thumbnails, in-document search, Q&A, chunks; `page` or `block` opens at a cited location, otherwise the last page read |
| `/discover?q=&method=&collection=&documents=` | Passage search; scope is a collection or comma-separated document ids |
| `/assistant?conversation=`, or `?collection=` / `?documents=` with optional `q=&send=1` | Conversation workspace; a new conversation takes its scope from the URL, and `send=1` asks `q` once |
| `/settings?section=` (`reading`, `developer`) `&tool=logs` | Theme and text size; reading defaults; developer tools (scores, retrieval inspector, Q&A logs) |

Notebook, Connections, and Learning are listed as unavailable.

## Behaviour

- Upload, then open the document; PDFs can be read before indexing completes. Ready means it can be asked.
- In the Reader, select text to ask about it; Enter sends, Shift+Enter adds a line. Answers stream; Stop keeps the partial answer.
- Citations open the cited page (PDF) or block (other formats). Check citations runs model verification of each claim.
- Theme, text size, PDF zoom, score display, and reading positions (Home → Continue reading) are saved in this browser only.
- Accessibility: skip link, page titles per route, landmarks, visible focus, reduced motion respected; status is never shown by colour alone.
