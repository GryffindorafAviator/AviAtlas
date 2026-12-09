# Notebook

Highlights, notes, bookmarks and saved answers (backend design §3.12). Code: `services/notes.py`,
`storage/note_repository.py`; UI: Notebook page, Reader → Notes, Assistant → Save to Notebook.

## Items

| Kind | Required | Stored |
|---|---|---|
| `highlight` | `document_id`, `text` | passage, page, anchor (block ids + generation) |
| `note` | `comment` or `text` | optional document, passage and anchor |
| `bookmark` | `document_id`, `page_number` | page, optional `position` (0–1) and label (`comment`) |
| `answer` | `conversation_id`, `message_id` of a finished answer | snapshot: question, answer, cited sources, verification |

All kinds take `comment` (≤ 20,000 chars) and up to 20 `tags` (≤ 50 chars). Passages ≤ 10,000 chars.
Saving the same answer twice returns the existing item.

Items keep the document name and their text when the document, conversation or message is
deleted (no foreign keys). A saved answer shows the newest verification report while its message
exists, otherwise the one saved with it.

## Anchoring

The passage is matched against the document's blocks on letters and digits only (NFKC, lower case),
so whitespace, hyphenation and punctuation differences between the PDF text layer and the
extracted text do not matter. The selected page is searched first, then the whole document. The
blocks spanned are stored with the document generation.

`source_status` on read:

| Status | Meaning |
|---|---|
| `current` | same generation, blocks present |
| `relocated` | reprocessed; passage found again (locations updated in the response, not stored) |
| `outdated` | reprocessed; passage not found — saved text kept, page may be stale |
| `unanchored` | never matched the extracted text (e.g. text the parser dropped); page only |
| `missing` | document deleted |

Responses include `block_ids`, `provenance` (boxes), `page_range` and `section_title` of the
current location, in the shape the Reader uses to outline a citation.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/v1/notes` | `kind`, `document_id`, `limit` (≤ 200), `offset`; newest first |
| POST | `/api/v1/notes` | create (201) |
| GET | `/api/v1/notes/{id}` | |
| PATCH | `/api/v1/notes/{id}` | `comment` (null clears), `tags` |
| DELETE | `/api/v1/notes/{id}` | 204 |

Reading progress is separate: `GET/PUT /api/v1/documents/{id}/progress` (Phase 1).
