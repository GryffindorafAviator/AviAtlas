export type Doc = { document_id: string; filename: string; title: string | null; status: string; page_count: number | null; chunks_count: number; last_error: string | null; uploaded_at: string; last_updated_at?: string; parsed_at?: string | null; indexed_at?: string | null; blocks_count?: number; collection_ids?: string[]; source_format?: SourceFormat; text_layer?: string | null; ocr_page_count?: number; needs_reprocess?: boolean; edited_chunks?: number; excluded_chunks?: number; pending_corrections?: number };
export type SourceFormat = 'pdf' | 'docx' | 'markdown' | 'text';
export const formatNames: Record<SourceFormat, string> = { pdf: 'PDF', docx: 'DOCX', markdown: 'MD', text: 'TXT' };
export const UPLOAD_ACCEPT = '.pdf,.docx,.md,.markdown,.txt';
export const isSupportedFile = (name: string) => /\.(pdf|docx|md|markdown|txt)$/i.test(name);
export type ContentBlock = { block_id: string; type: string; content: string; page_number: number | null };
/** Normalized page region, top-left origin, 0..1. */
export type BBox = { x0: number; y0: number; x1: number; y1: number };
export type Source = { chunk_id: string; content: string; page_range: [number, number] | null; provenance: { page_number: number; bbox?: BBox | null }[]; document_id?: string | null; document_name?: string | null; score?: number; rank?: number | null; retrieval_method?: string | null; scores?: Record<string, number>; ranks?: Record<string, number>; matched_terms?: string[]; citation?: number; block_ids?: string[]; section_title?: string | null;
  /** Saved citations: whether the document changed since the answer. */
  source_status?: 'current' | 'relocated' | 'outdated' | null };
export type RetrievalMethod = 'hybrid' | 'dense' | 'bm25';
export const methodNames: Record<RetrievalMethod, string> = { hybrid: 'Hybrid', dense: 'Semantic', bm25: 'Keyword' };
export type DebugResponse = { query: string; method: RetrievalMethod; query_terms: string[]; document_ids: string[]; skipped_document_ids: string[]; dense: Source[]; bm25: Source[]; results: Source[]; timings_ms: Record<string, number>; config: Record<string, string | number> };
export type SourceType = 'library' | 'model' | 'unlabeled';
export type AnswerMode = 'grounded' | 'open';
export type Segment = { source_type: SourceType; text: string };
export type Answer = { answer: string; sources: Source[]; mode?: AnswerMode; segments?: Segment[]; invalid_citations?: number[]; skipped_document_ids?: string[] };
export type Scope = { document_ids?: string[]; collection_id?: string };
export type Selection = { text: string; document_id?: string; page_number?: number };
export type SearchResponse = { query: string; results: Source[]; document_ids: string[]; skipped_document_ids: string[] };
/** An HTTP error from the API; `message` is the server's `detail` when it sent one. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'ApiError'; }
}
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, init);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(typeof data?.detail === 'string' ? data.detail : `Request failed (${response.status}). Try again.`, response.status);
  }
  return response.status === 204 ? undefined as T : response.json();
}
export const postJson = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const sourcePage = (s: Source) => s.page_range?.[0] ?? s.provenance[0]?.page_number;

export type Collection = { collection_id: string; name: string; document_count: number; created_at: string; updated_at: string };

export type MessageStatus = 'complete' | 'streaming' | 'failed' | 'stopped';
export type Message = {
  message_id: string; role: 'user' | 'assistant'; content: string; status: MessageStatus; created_at: string;
  mode?: AnswerMode | null; selection?: Selection | null; segments?: Segment[]; sources?: Source[]; invalid_citations?: number[];
  search_query?: string | null; removed_source_count?: number; skipped_document_ids?: string[]; error?: string | null;
  checks?: ClaimCheck[]; verification?: VerificationReport | null;
};
export type Conversation = { conversation_id: string; title: string | null; document_ids: string[] | null; collection_id: string | null; created_at: string; updated_at: string; message_count: number };
export type ConversationDetail = Conversation & { messages: Message[] };

export function sameScope(c: Conversation, s: Scope) {
  if (s.document_ids) return !!c.document_ids && c.document_ids.length === s.document_ids.length && s.document_ids.every(id => c.document_ids!.includes(id));
  return !c.document_ids && (c.collection_id ?? null) === (s.collection_id ?? null);
}

/** POST and read Server-Sent Events until the stream ends. Errors before the stream starts throw like `request`. */
export async function streamEvents(path: string, body: unknown, onEvent: (name: string, data: any) => void, signal?: AbortSignal) {
  const response = await fetch(`/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), signal });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.detail === 'string' ? data.detail : `Request failed (${response.status}). Try again.`);
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  const flush = (block: string) => {
    let name = 'message', data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (data) onEvent(name, JSON.parse(data));
  };
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) { flush(buffer.slice(0, end)); buffer = buffer.slice(end + 2); }
    if (done) break;
  }
  if (buffer.trim()) flush(buffer);
}

const MARKER = /^[ \t]*\[(LIBRARY|MODEL)\][ \t]*:?[ \t]*/gm;
/** Client-side twin of answering/segments.py, for text that is still streaming. */
export function splitSegments(raw: string, mode: AnswerMode = 'grounded'): Segment[] {
  const text = raw.replace(/\[[A-Z]*$/, '');  // hide a marker that has only partly arrived
  const parts = text.split(MARKER), preamble = parts[0].trim(), out: Segment[] = [];
  if (parts.length === 1) return preamble ? [{ source_type: mode === 'grounded' ? 'library' : 'unlabeled', text: preamble }] : [];
  if (preamble) out.push({ source_type: 'unlabeled', text: preamble });
  for (let i = 1; i < parts.length; i += 2) {
    const body = parts[i + 1]?.trim(), type = parts[i] === 'LIBRARY' ? 'library' : 'model';
    if (!body) continue;
    const last = out[out.length - 1];
    if (last?.source_type === type) last.text += `\n\n${body}`; else out.push({ source_type: type, text: body });
  }
  return out;
}

export type Chunk = {
  chunk_id: string; position: number; content: string; original: string; edited: boolean; excluded: boolean;
  correction_id: string | null; block_ids: string[]; page_range: [number, number] | null; section_title: string | null;
  kind: string; part: number | null; parts: number | null;
};
export type OrphanedCorrection = { correction_id: string; original_text: string; text: string | null; excluded: boolean; context: { section_title?: string | null; page_range?: [number, number] | null }; candidate_chunk_ids: string[]; updated_at: string };
export type DocumentChunks = { document_id: string; status: string; chunks: Chunk[]; orphaned: OrphanedCorrection[] };
export type LogStatus = 'complete' | 'no_evidence' | 'stopped' | 'failed';
export type LogSummary = { log_id: string; created_at: string; kind: 'ask' | 'conversation'; question: string; mode: string; status: LogStatus; source_count: number; model: string | null; timings_ms: Record<string, number>; error: string | null };
export type LogSource = { citation: number; document_id: string | null; document_name: string | null; chunk_id: string | null; page_range: [number, number] | null; section_title: string | null; rank: number | null; retrieval_method: string | null; scores: Record<string, number>; ranks: Record<string, number> };
export type LogDetail = LogSummary & { search_query: string | null; scope: Record<string, unknown>; document_ids: string[]; skipped_document_ids: string[]; sources: LogSource[]; answer: string; segments: Segment[]; invalid_citations: number[]; conversation_id: string | null };
/** A document reprocessing in the background still serves its previous index. */
export const canAsk = (d: Doc) => d.status === 'indexed' || (['queued', 'parsing', 'indexing'].includes(d.status) && d.chunks_count > 0);

export type ClaimCheck = { claim: number; text: string; hints: string[] };
export type VerificationStatus = 'supported' | 'unsupported' | 'conflicting' | 'insufficient_evidence' | 'computed' | 'unverified';
export type LibraryEvidence = { relation: 'supports' | 'conflicts'; quote: string; document_name: string | null; page_range: [number, number] | null };
export type VerifiedClaim = {
  index: number; text: string; source_type: string; citations: number[]; hints: string[]; status: VerificationStatus;
  model_verdict: string | null; reason: string | null; notes: string[]; suggested_citations: number[];
  evidence: { citation: number; quote: string; document_name: string | null; page_range: [number, number] | null }[];
  /** Passages elsewhere in the conversation's documents (cross-check). */
  library_evidence?: LibraryEvidence[];
};
export type VerificationReport = {
  verification_id: string; message_id: string; method: string; model: string | null; created_at: string;
  claims: VerifiedClaim[]; summary: Partial<Record<VerificationStatus, number>>; unchecked_segments: number; limitations: string[];
  cross_checked?: boolean;
};
/** Readable text for a local check hint such as `number_not_in_source:41.0`. */
export function hintText(hint: string) {
  const cut = hint.indexOf(':'), kind = cut < 0 ? hint : hint.slice(0, cut), detail = cut < 0 ? '' : hint.slice(cut + 1);
  if (kind === 'uncited') return 'This sentence cites no source';
  if (kind === 'unknown_citation') return `Cites a source that does not exist: ${detail.split(',').map(n => `[${n}]`).join(' ')}`;
  if (kind === 'number_not_in_source') return `Not in the cited text: ${detail.split(',').join(', ')}`;
  if (kind === 'calculation_error') return `The arithmetic does not compute: ${detail}`;
  return hint;
}

// -- Notebook -------------------------------------------------------------------------------------

export type NoteKind = 'highlight' | 'note' | 'bookmark' | 'answer';
/** Where a saved passage is now: `unanchored` = not found in the extracted text, only the page is known. */
export type NoteSourceStatus = 'current' | 'relocated' | 'outdated' | 'unanchored' | 'missing';
export type SavedAnswer = { question: string; content: string; mode?: AnswerMode | null; sources: Source[]; verification?: VerificationReport | null };
export type Note = {
  id: string; kind: NoteKind; created_at: string; updated_at: string;
  document_id: string | null; document_name: string | null; source_url: string | null;
  text: string | null; comment: string | null; page_number: number | null; position: number | null; tags: string[];
  conversation_id: string | null; message_id: string | null; answer: SavedAnswer | null;
  source_status: NoteSourceStatus | null; block_ids: string[]; provenance: Source['provenance'];
  page_range: [number, number] | null; section_title: string | null;
};
export type NoteInput = { kind: NoteKind; document_id?: string; text?: string; comment?: string; page_number?: number; position?: number; tags?: string[]; conversation_id?: string; message_id?: string };
export type NoteList = { items: Note[]; total: number; limit: number; offset: number };

export const createNote = (body: NoteInput) => postJson<Note>('/notes', body);
export const updateNote = (id: string, body: { comment?: string | null; tags?: string[] }) =>
  request<Note>(`/notes/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const deleteNote = (id: string) => request<void>(`/notes/${id}`, { method: 'DELETE' });
export function listNotes(params: { kind?: NoteKind; document_id?: string; limit?: number; offset?: number } = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
  return request<NoteList>(`/notes?${query}`);
}
/** A note as a Source, so the Reader can outline it like a citation. */
export const noteSource = (n: Note): Source => ({
  chunk_id: n.id, content: n.text ?? '', page_range: n.page_range ?? (n.page_number ? [n.page_number, n.page_number] : null),
  provenance: n.provenance, document_id: n.document_id, document_name: n.document_name, block_ids: n.block_ids,
});

// -- Integrations and export ------------------------------------------------------------------------

export type IntegrationState = 'not_configured' | 'disconnected' | 'connecting' | 'connected' | 'failed';
export type IntegrationStatus = { name: string; label: string; configured: boolean; state: IntegrationState; error: string | null; missing: string[]; tool_count: number; account?: string | null };
export type ExportDestination = { id: string; title: string; url: string | null };
export type ExportRecord = { id: string; destination_id: string; title: string; status: 'writing' | 'completed' | 'failed'; total_blocks: number; written_blocks: number; item_ids: string[]; created_at: string; updated_at: string; page_id: string | null; page_url: string | null; error: string | null };
export type ExportPreview = { title: string; markdown: string; content_hash: string; item_count: number; block_count: number; warnings: string[]; duplicate: ExportRecord | null };

export const listIntegrations = () => request<IntegrationStatus[]>('/integrations');
export const checkIntegration = (name: string) => postJson<IntegrationStatus>(`/integrations/${name}/check`, {});
export const notionDestinations = (query: string) =>
  request<{ items: ExportDestination[] }>(`/exports/notion/destinations?${new URLSearchParams({ query })}`);
export const previewExport = (body: { note_ids: string[]; title?: string; destination_id?: string }) =>
  postJson<ExportPreview>('/exports/notion/preview', body);
export const runExport = (body: { note_ids: string[]; title?: string; destination_id: string; content_hash: string; allow_duplicate?: boolean }) =>
  postJson<{ export: ExportRecord; written: boolean }>('/exports/notion', body);
