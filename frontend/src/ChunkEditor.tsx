import React, { useEffect, useState } from 'react';
import { pageLabel, plural } from '@/lib/format';
import { request, type Chunk, type Doc, type DocumentChunks, type OrphanedCorrection } from './api';

type Filter = 'all' | 'edited' | 'excluded';
const json = (method: string, body?: unknown): RequestInit =>
  ({ method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
const location = (c: { page_range?: [number, number] | null; section_title?: string | null }) =>
  [pageLabel(c.page_range),
   c.section_title ? `§ ${c.section_title}` : null].filter(Boolean).join(' · ');

function Orphan({ orphan, chunks, busy, onAttach, onDismiss }: { orphan: OrphanedCorrection; chunks: Map<string, Chunk>; busy: boolean; onAttach: (chunk: string) => void; onDismiss: () => void }) {
  const candidates = orphan.candidate_chunk_ids.map(id => chunks.get(id)).filter((c): c is Chunk => !!c);
  return <article className="panel-inset orphan">
    <div className="chunk-meta"><span className="format-tag">{orphan.excluded ? 'Exclusion' : 'Edit'}</span><span>{location(orphan.context) || 'Original location unknown'}</span></div>
    {orphan.text && <><div className="eyebrow">Your correction</div><p className="chunk-text">{orphan.text}</p></>}
    <details><summary>Original generated text</summary><p className="chunk-text">{orphan.original_text}</p></details>
    {candidates.length
      ? <><div className="eyebrow">Possible matching chunks</div>{candidates.map(c => <div className="candidate" key={c.chunk_id}><p className="chunk-text">#{c.position} {c.content.slice(0, 240)}{c.content.length > 240 ? '…' : ''}</p><button className="btn btn-ok" disabled={busy} onClick={() => onAttach(c.chunk_id)}>Apply to this chunk</button></div>)}</>
      : <p className="notice">No new chunk comes from the same passage.</p>}
    <button className="btn btn-warn" disabled={busy} onClick={onDismiss}>Discard correction</button>
  </article>;
}

export function ChunkEditor({ doc, onLocate }: { doc: Doc; onLocate: (chunk: Chunk) => void }) {
  const [data, setData] = useState<DocumentChunks | null>(null), [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all'), [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null), [draft, setDraft] = useState(''), [busy, setBusy] = useState(false);
  const editable = doc.status === 'indexed';
  const base = `/documents/${doc.document_id}`;
  async function load() {
    try { setData(await request<DocumentChunks>(`${base}/chunks`)); setError(''); }
    catch (e) { setError((e as Error).message); }
  }
  useEffect(() => { void load(); }, [doc.document_id, doc.status]);
  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await action(); await load(); return true; }
    catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  }
  const save = (chunk: Chunk, body: { text?: string | null; excluded?: boolean }) => run(() => request(`${base}/chunks/${chunk.chunk_id}`, json('PATCH', body)));
  if (!data) return <div className="chunk-stage">{error ? <p className="error" role="alert">{error}</p> : <p className="placeholder">Loading chunks…</p>}</div>;
  const counts = { all: data.chunks.length, edited: data.chunks.filter(c => c.edited).length, excluded: data.chunks.filter(c => c.excluded).length };
  const needle = query.trim().toLowerCase();
  const shown = data.chunks.filter(c => (filter === 'all' || (filter === 'edited' ? c.edited : c.excluded)) && (!needle || c.content.toLowerCase().includes(needle)));
  const byId = new Map(data.chunks.map(c => [c.chunk_id, c]));
  return <div className="chunk-stage">
    <div className="chunk-toolbar">
      <div className="mode-toggle" role="group" aria-label="Chunk filter">{(['all', 'edited', 'excluded'] as Filter[]).map(f => <button key={f} type="button" className={`btn ${filter === f ? 'is-active' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>{{ all: 'All', edited: 'Edited', excluded: 'Excluded' }[f]} {counts[f]}</button>)}</div>
      <label className="sr-only" htmlFor="chunk-filter">Filter chunks</label>
      <input id="chunk-filter" className="input" placeholder="Filter chunk text" value={query} onChange={e => setQuery(e.target.value)}/>
    </div>
    {!editable && <p className="notice">Chunks can be edited once processing finishes.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!!data.orphaned.length && <section className="orphans" aria-label="Corrections to review">
      <h3>{plural(data.orphaned.length, 'correction')} to review</h3>
      <p className="notice">The text these corrections applied to changed when the document was reprocessed, so they were not reapplied. Apply each one to a new chunk, or discard it.</p>
      {data.orphaned.map(o => <Orphan key={o.correction_id} orphan={o} chunks={byId} busy={busy || !editable}
        onAttach={chunk => void run(() => request(`${base}/corrections/${o.correction_id}/attach`, json('POST', { chunk_id: chunk })))}
        onDismiss={() => { if (window.confirm('Discard this correction?')) void run(() => request(`${base}/corrections/${o.correction_id}`, json('DELETE'))); }}/>)}
    </section>}
    <ol className="chunk-list">{shown.map(c => <li key={c.chunk_id} className={`panel-inset chunk-card${c.excluded ? ' is-excluded' : ''}`}>
      <div className="chunk-meta"><span className="source-number">{c.position}</span><span>{location(c) || '—'}</span>
        {c.kind === 'table' && <span className="format-tag">Table{c.parts ? ` ${c.part}/${c.parts}` : ''}</span>}
        {c.edited && <span className="format-tag tag-edited">Edited</span>}{c.excluded && <span className="format-tag tag-excluded">Excluded</span>}</div>
      {editing === c.chunk_id
        ? <form onSubmit={async e => { e.preventDefault(); if (await save(c, { text: draft })) setEditing(null); }}>
            <label className="sr-only" htmlFor={`edit-${c.chunk_id}`}>Chunk text</label>
            <textarea id={`edit-${c.chunk_id}`} className="input" rows={Math.min(16, Math.max(4, draft.split('\n').length + 1))} value={draft} onChange={e => setDraft(e.target.value)}/>
            <div className="chunk-actions"><button className="btn btn-ok" disabled={busy || !draft.trim()}>Save</button><button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button></div>
            {c.edited && <details><summary>Original generated text</summary><p className="chunk-text">{c.original}</p></details>}
          </form>
        : <>
            <p className="chunk-text">{c.content}</p>
            {c.edited && <details><summary>Original generated text</summary><p className="chunk-text">{c.original}</p></details>}
            <div className="chunk-actions">
              <button className="btn" disabled={busy || !editable} onClick={() => { setEditing(c.chunk_id); setDraft(c.content); }}>Edit</button>
              <button className="btn" disabled={busy || !editable} onClick={() => void save(c, { excluded: !c.excluded })}>{c.excluded ? 'Include in search' : 'Exclude'}</button>
              {c.edited && <button className="btn" disabled={busy || !editable} onClick={() => void save(c, { text: null })}>Restore original</button>}
              <button className="btn text-button" onClick={() => onLocate(c)}>Show in document</button>
            </div>
          </>}
    </li>)}</ol>
    {!shown.length && <p className="placeholder">No chunks match.</p>}
  </div>;
}
