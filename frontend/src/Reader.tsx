import React, { useEffect, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Assistant } from './Assistant';
import { ChunkEditor } from './ChunkEditor';
import { canAsk, formatNames, request, type Chunk, type ContentBlock, type Doc, type Selection, type Source } from './api';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
const statusNames: Record<string, string> = { uploaded: 'Pending', queued: 'Queued', parsing: 'Parsing', indexing: 'Indexing', indexed: 'Ready', failed: 'Failed', deleting: 'Deleting' };
const MAX_SELECTION = 2000;

/** Selected text inside `box`, normalized and capped, or null. */
function selectedText(box: HTMLElement | null) {
  const selected = window.getSelection(), text = selected?.toString().replace(/\s+/g, ' ').trim();
  if (!text || !selected?.anchorNode || !box?.contains(selected.anchorNode)) return null;
  return text.slice(0, MAX_SELECTION);
}

function TextBlock({ block, markdown }: { block: ContentBlock; markdown: boolean }) {
  if (block.type === 'heading') return <h3>{block.content}</h3>;
  if (block.type === 'equation' || block.type === 'code') return <pre className={`text-${block.type}`}>{block.content}</pre>;
  if (block.type === 'table' || markdown) return <Markdown remarkPlugins={[remarkGfm]}>{block.content}</Markdown>;
  return <p>{block.content}</p>;
}

function TextView({ doc, focus, box, onSelect }: { doc: Doc; focus: string[]; box: React.RefObject<HTMLDivElement | null>; onSelect: () => void }) {
  const [blocks, setBlocks] = useState<ContentBlock[] | null>(null), [error, setError] = useState('');
  const ready = canAsk(doc);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    request<{ blocks: ContentBlock[] }>(`/documents/${doc.document_id}/content`)
      .then(data => { if (active) { setBlocks(data.blocks); setError(''); } })
      .catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [doc.document_id, ready]);
  useEffect(() => {
    if (focus.length && blocks) document.getElementById(`block-${focus[0]}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [focus, blocks]);
  const cited = new Set(focus), markdown = doc.source_format === 'markdown';
  return <div className="text-stage" ref={box} onMouseUp={onSelect} onKeyUp={onSelect}>
    {error ? <p className="error">{error}</p>
      : !ready ? <p className="placeholder">You can read this document once processing finishes.</p>
      : !blocks ? <p className="placeholder">Opening document…</p>
      : !blocks.length ? <p className="placeholder">No text was extracted from this document.</p>
      : blocks.map(b => <div key={b.block_id} id={`block-${b.block_id}`} className={`text-block text-block-${b.type}${cited.has(b.block_id) ? ' is-cited' : ''}`}><TextBlock block={b} markdown={markdown}/></div>)}
  </div>;
}

export function Reader({ doc, initialPage = 1, initialBlock, initialConversationId, onPosition }: {
  doc: Doc; initialPage?: number; initialBlock?: string; initialConversationId?: string;
  /** Called with the current PDF page and page count whenever either changes. */
  onPosition?: (page: number, pages: number) => void;
}) {
  const isPdf = (doc.source_format ?? 'pdf') === 'pdf';
  const [page, setPage] = useState(initialPage), [pages, setPages] = useState(0), [scale, setScale] = useState(1);
  const [width, setWidth] = useState(600), [selection, setSelection] = useState<Selection | null>(null);
  const [focus, setFocus] = useState<string[]>(initialBlock ? [initialBlock] : []);
  const [view, setView] = useState<'document' | 'chunks'>('document');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isPdf || view !== 'document') return;
    const observer = new ResizeObserver(entries => setWidth(Math.max(240, entries[0].contentRect.width - 48)));
    if (box.current) observer.observe(box.current);
    return () => observer.disconnect();
  }, [isPdf, view]);
  useEffect(() => { if (pages && page > pages) setPage(pages); }, [pages, page]);
  useEffect(() => { if (isPdf && pages && page <= pages) onPosition?.(page, pages); }, [isPdf, page, pages]);
  const jump = (p: number) => { if (pages) setPage(Math.max(1, Math.min(pages, p))); };
  function captureSelection() {
    const text = selectedText(box.current);
    if (text) setSelection({ text, document_id: doc.document_id, ...(isPdf ? { page_number: page } : {}) });
  }
  function openSource(source: Source, p?: number) {
    if (isPdf) { if (p) jump(p); }
    else if (source.block_ids?.length) setFocus([...source.block_ids]);
  }
  function locate(chunk: Chunk) {
    setView('document');
    if (isPdf) { if (chunk.page_range) jump(chunk.page_range[0]); }
    else setFocus([...chunk.block_ids]);
  }
  const ready = canAsk(doc);
  return <div className="workspace">
    <section className="reader" aria-label={isPdf ? 'PDF reader' : 'Document reader'}>
      <div className="reader-tabs" role="tablist" aria-label="Reader view">
        <button role="tab" aria-selected={view === 'document'} className={`btn ${view === 'document' ? 'is-active' : ''}`} onClick={() => setView('document')}>Document</button>
        <button role="tab" aria-selected={view === 'chunks'} className={`btn ${view === 'chunks' ? 'is-active' : ''}`} onClick={() => setView('chunks')}>Chunks{doc.pending_corrections ? ` · ${doc.pending_corrections} to review` : ''}</button>
      </div>
      {view === 'chunks' ? <ChunkEditor doc={doc} onLocate={locate}/> : isPdf
        ? <>
          <div className="reader-toolbar"><h2 className="sr-only">Page controls</h2><div className="controls"><button className="btn" disabled={page <= 1} onClick={() => jump(page - 1)} aria-label="Previous page">←</button><label><input aria-label="Page number" type="number" min="1" max={pages || 1} value={page} onChange={e => jump(Number(e.target.value) || 1)} /> / {pages || '—'}</label><button className="btn" disabled={!pages || page >= pages} onClick={() => jump(page + 1)} aria-label="Next page">→</button><span className="divider"/><button className="btn" onClick={() => setScale(s => Math.max(.5, s - .1))} aria-label="Zoom out">−</button><span>{Math.round(scale * 100)}%</span><button className="btn" onClick={() => setScale(s => Math.min(2, s + .1))} aria-label="Zoom in">+</button></div></div>
          <div className="pdf-stage" ref={box} onMouseUp={captureSelection} onKeyUp={captureSelection}><Document file={`/api/v1/documents/${doc.document_id}/file`} onLoadSuccess={({ numPages }) => setPages(numPages)} loading={<p className="placeholder">Opening PDF…</p>} error={<p className="error">Couldn’t open the PDF. Check that the original file still exists, then reopen the document.</p>}><Page pageNumber={page} width={Math.min(width, 900) * scale} loading={<p>Rendering page…</p>} error={<p className="error">This page failed to render. Try another page.</p>} /></Document></div>
        </>
        : <>
          <div className="reader-toolbar"><h2>{formatNames[doc.source_format ?? 'text']} document</h2><div className="controls"><a className="btn" href={`/api/v1/documents/${doc.document_id}/file`} download={doc.filename}>Download original</a></div></div>
          <TextView doc={doc} focus={focus} box={box} onSelect={captureSelection}/>
        </>}
      {view === 'document' && <p className="reader-hint">Select text{isPdf ? ' on the page' : ''} to ask about that passage.</p>}
    </section>
    <Assistant
      scope={{ document_ids: [doc.document_id] }}
      title="Ask this document" subtitle="Answers cite the passages they come from."
      disabledNotice={ready ? undefined : doc.status === 'failed' ? 'Processing failed. Retry it from the Library.' : 'You can ask questions once the document is ready.'}
      status={<span className="pill">{doc.status !== 'indexed' && ready ? 'Reprocessing · still answerable' : statusNames[doc.status] || doc.status}</span>}
      placeholder="What would you like to know about this document?"
      suggestions={['What are the main questions this document discusses?', 'What method does it propose?']}
      fallbackName={doc.filename}
      initialConversationId={initialConversationId}
      selection={selection} onClearSelection={() => setSelection(null)}
      onOpenSource={openSource} canOpen={isPdf ? !!pages : true}
    />
  </div>;
}
