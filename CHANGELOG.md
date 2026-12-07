# Changelog

## Unreleased — Frontend redesign (ui-design.md)

Reader, continuous scrolling:
- PDFs scroll through all pages by default; the toolbar (or Settings → Reading → Page layout) switches to one page at a time.
- Only pages near the view are rendered, so long scans stay light. The page number follows the scroll; page input, contents, thumbnails, citations, and search hits scroll to their page and keep it in place while pages finish loading or the zoom changes.
- A selection is quoted with the page it is on.

Phase 1, foundation:
- English UI. Arctic Ivory (default) and Deep Space themes with System option; tokens in `frontend/src/index.css`. Muted text and input borders darkened from the spec for WCAG AA.
- App shell: collapsible sidebar (remembered), header with search, Ask, and theme menu; ⌘/Ctrl+K command menu for pages, recent documents, content search, and questions.
- Routes replace tabs: `/library`, `/reader/:id`, `/discover`, `/assistant`, `/settings`. Citations open `/reader/:id?page=` or `?block=`. Retrieval inspector and Q&A logs moved to Settings → Developer tools.
- Stack: React 19, Tailwind v4, shadcn/ui (Radix), React Router, Lucide, self-hosted Geist and JetBrains Mono. Retro cassette theme removed. Node.js 22.22+.
- Known: the two backend no-evidence answers are still Chinese (`services/qa.py`).

Phase 2, Home:
- Ask your library (or a collection) from Home; the question is sent in a new conversation.
- Continue reading from where you left off (saved in this browser; deleted documents are dropped), recently added documents with processing status, recent conversations that reopen in place, collections with counts.
- Upload and new-collection quick actions with toasts. No notes section: there is no notes backend yet.

Phase 3, Library:
- Table or grid (remembered) with type, pages, date added, last read (this browser), and status with icon and text; collections, OCR, chunker, correction, and error notes per document.
- Search by name, filter by status and type, sort by date or name. Exact for up to 100 documents in view (one API request); above that the controls are disabled and the list is paged.
- Details panel with every reported field; collection membership, create, rename, and delete in dialogs; process, retry, reprocess, and delete with confirmation and toasts. No more browser confirm/prompt.

Phase 4, Reader:
- Toolbar with page navigation (← → while the page has focus), zoom, fit width or page (remembered), download, and focus mode (hides panels and the sidebar; Esc exits).
- Left panel: PDF bookmarks or text headings with the current section marked, lazily rendered page thumbnails, and search within the document (processed text, not the PDF text layer).
- Right panel: Ask and Chunks; Notes shown as coming later. Both panels resize and collapse; sizes are remembered.
- Citations and search hits open at their page with the cited region outlined, using the bounding boxes the parser already stores.
- Without `?page=`, a PDF reopens at the last page read in this browser. Below 768px wide, one pane at a time with contents in a drawer.

Phase 5, Discover:
- Search by Hybrid, Semantic, or Keyword in the whole library, a collection, or chosen documents; query, method, and scope are in the URL.
- Results show document, section, and page with matched terms highlighted; a side panel shows the full passage.
- Open a result at its page with the passage outlined, or “Ask about this” to open it in the Reader with the passage attached to Ask.
- Retrieval scores are hidden unless Settings → Developer tools → Show retrieval scores is on (also applies to answer sources).
- Links to page 1 now open page 1 instead of resuming the last page read.

Phase 6, Assistant:
- Conversation history across all scopes (library, collection, chosen documents, one document) with rename and delete; the open conversation is in the URL.
- A new conversation's scope is picked before the first question; an existing one shows its scope (and opens in the Reader when it is one document).
- Answers render Markdown, tables, code, and KaTeX math; [n] citations are buttons that open the cited passage (Assistant) or jump to it (Reader).
- Model-supplied segments stay labelled; automatic checks and the citation check are restyled; Research is shown as coming later.
- The Reader's Ask panel shares the same pieces: conversation picker, rename, delete with confirmation.
- Fixed: model output with `\[ … \]` followed by citations no longer breaks math rendering; KaTeX CSS now matches the renderer version.

Phase 7, Settings:
- Appearance: theme and text size (small, default, large), applied before first paint.
- Reading: the zoom PDFs open with (shared with the Reader), reopening where you left off, and clearing this device's reading history.
- Developer tools: the score switch, and the retrieval inspector and Q&A logs rebuilt on the design system; clearing logs asks in a dialog.
- No model, retrieval, or storage settings: the backend has no configuration endpoint, so they would not take effect.

Phase 8, hardening:
- Pages load as separate chunks: the initial script drops from 1.58 MB to 0.50 MB; the PDF viewer and answer rendering load only where used.
- Chunk editor rebuilt on the design system; the transitional `legacy.css` is gone. Discarding a correction asks in a dialog.
- Accessibility: skip link, a title per page, the sidebar as a navigation landmark, card titles as headings, no stray dialog heading, no skipped heading level in answers.
- Links inside a PDF turn to their page when the file defines the destination.

Polish:
- Cards, the Library table, and older panels sit on the tinted surface instead of white; selected toggles use the Selected colour.
- Not-found pages no longer overflow; a missing document says so instead of showing the HTTP error.

## M7 — Citation verification

- Every answer gets local checks: uncited sentences, unknown citation numbers, numbers absent from the cited text (自动检查).
- 核查引用: one model call judges each claim against the excerpts it cites; statuses supported / conflicting / insufficient evidence / unverified.
- A verdict counts only if the model's quote is found in the cited excerpt; failures are errors, never results.
- Reports are stored per answer and shown with the conversation; model-supplied segments are reported as not checked.
- Migration: table created on startup.

## M6 — Chunk corrections, safe rebuilding, Q&A logs

- Reader 分块 tab: view, edit, exclude, and restore chunks; edits re-embed only that chunk.
- Corrections stored separately, anchored to generated text, reapplied after reprocessing; corrections that cannot be placed are listed for review (attach to a suggested chunk or discard).
- Reprocessing keeps the current version searchable and keeps it when parsing or embedding fails; a crash mid-reprocess restores it on startup; leftover vector collections are removed.
- Searches wait for index switches instead of failing (previously ~140 ms of errors per reprocess).
- Q&A logs for single questions and conversation turns, with source references, timings, model, status; 问答日志 tab.
- Library cards show edited/excluded counts and corrections awaiting review.
- Migration: tables created on startup; chunks of failed documents without an index are cleared.

## M5 — Formats, OCR, structured chunking

- Upload DOCX, Markdown, and TXT (UTF-8 or GBK) besides PDF; content is checked against the extension.
- PDFs routed by text layer: no OCR for text PDFs, region OCR for mixed, full-page OCR for scans. OCR page count shown in the library.
- PDF formulas recovered from the text layer (previously empty); duplicate table captions and table padding removed.
- Structured chunker: tables with captions in their own chunks (long tables split by rows with repeated header), formulas and code kept with their text, headings never end a chunk, section titles on every chunk.
- Text reader for non-PDF documents; sources jump to the cited block. Results carry `block_ids`.
- `GET /api/v1/documents/{id}/content`; `/file` serves the original with its media type.
- Documents from the old chunker show 重新处理.
- Fixes: concurrent document processing crashed the server (Apple GPU); embeddings now run on CPU and calls are serialized. Docling models are no longer reloaded for every document.
- Migration: none required; reprocess documents to apply the new chunking.

## M4 — Conversations

- Multi-turn conversations per document, collection, or library; stored in SQLite.
- Each turn is a LangGraph graph: follow-up rewrite → hybrid retrieval → streamed generation → citations.
- `POST /api/v1/conversations/{id}/messages` streams SSE; plus create, list, read, rename, delete endpoints.
- Stop button; disconnecting keeps the partial answer as `stopped`.
- Frontend: conversation picker, 新对话, 删除, live streaming, rewritten query shown as `检索：…`.
- Document deletion removes its single-document conversations and its excerpts elsewhere.
- New dependency: `langgraph`. Migration: tables created on startup.

## M2 — Hybrid retrieval (fe5f7ec)

- BM25 keyword retrieval (jieba) with a SQLite keyword index.
- Hybrid retrieval: dense + BM25, fused with RRF. Default for search and ask.
- `POST /api/v1/search` accepts `method`: `hybrid` | `dense` | `bm25`. Results add `rank`, `retrieval_method`, `scores`, `ranks`, `matched_terms`.
- `POST /api/v1/search/debug` and the 检索调试 tab.
- Migration: keyword index built at startup from stored chunks. No reparsing.

## Fixes (e96039b)

- Identical uploads rejected with 409 (SHA-256); duplicates made every hit appear twice. Existing duplicates are kept for the user to delete.
- Titles come from the parser's first title block; UUID titles cleared at startup. Docling used the storage filename (a UUID) as the title. `document_name` is the original filename.

## M1 — Library search and answering (1ef40f0)

- `POST /api/v1/search`: document, collection, or library scope.
- `POST /api/v1/ask`: same scopes, `grounded` / `open` modes, source-typed segments, citation check, selected-text questions.
- Frontend: 搜索 and 问答 tabs, mode toggle, selection chip, source labels.
- `POST /api/v1/documents/ask` kept for compatibility.
