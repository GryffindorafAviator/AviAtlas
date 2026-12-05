import React, { useState } from 'react';
import { plural } from '@/lib/format';
import { methodNames, postJson, sourcePage, type DebugResponse, type RetrievalMethod, type Scope, type Source } from './api';
import { ScoreBadges } from './ScoreBadges';

const stageNames: Record<string, string> = { scope: 'Scope check', dense: 'Semantic recall', bm25: 'Keyword recall', fusion: 'Fusion', total: 'Total' };
const configNames: Record<string, string> = { rrf_k: 'RRF k', candidate_k: 'Candidates per strategy', embedding_model: 'Embedding model', tokenizer: 'Tokenizer' };

function Column({ title, items, both, onOpen }: { title: string; items: Source[]; both: Set<string>; onOpen: (s: Source, p?: number) => void }) {
  return <section className="inspector-column" aria-label={title}>
    <h3>{title} <span>{items.length}</span></h3>
    {!items.length ? <p className="notice">No candidates.</p> : <ol>{items.map(s => {
      const p = sourcePage(s);
      return <li key={s.chunk_id} className={`panel-inset ${both.has(s.chunk_id) ? 'in-both' : ''}`}>
        <div className="search-hit-meta"><span className="source-number">{s.rank}</span><span className="source-name">{s.document_name || 'Document'}</span><span>{p ? `p.${p}` : '—'}</span>{both.has(s.chunk_id) && <span className="both-tag">In both</span>}</div>
        <p>{s.content.length > 160 ? `${s.content.slice(0, 160)}…` : s.content}</p>
        <ScoreBadges source={s}/>
        <button className="btn text-button" onClick={() => onOpen(s, p)}>Open</button>
      </li>;
    })}</ol>}
  </section>;
}

/** Retrieval Inspector (System Design §16.3): every stage of one query, side by side. */
export function InspectorPanel({ scope, scopeName, onOpen }: { scope: Scope; scopeName: string; onOpen: (source: Source, page?: number) => void }) {
  const [query, setQuery] = useState(''), [method, setMethod] = useState<RetrievalMethod>('hybrid'), [topK, setTopK] = useState(10);
  const [data, setData] = useState<DebugResponse | null>(null), [running, setRunning] = useState(false), [error, setError] = useState('');
  async function run(event: React.FormEvent) {
    event.preventDefault();
    if (!query.trim() || running) return;
    setRunning(true); setError('');
    try { setData(await postJson<DebugResponse>('/search/debug', { ...scope, query: query.trim(), top_k: topK, method })); }
    catch (e) { setError((e as Error).message); }
    finally { setRunning(false); }
  }
  const denseIds = new Set(data?.dense.map(s => s.chunk_id)), both = new Set(data?.bm25.map(s => s.chunk_id).filter(id => denseIds.has(id)));
  return <section className="inspector" aria-label="Retrieval inspector">
    <form className="search-form" onSubmit={run}>
      <label className="sr-only" htmlFor="inspect-query">Query</label>
      <input id="inspect-query" className="input" value={query} onChange={e => setQuery(e.target.value)} placeholder={`Run a query against ${scopeName}`} maxLength={1000}/>
      <label className="sr-only" htmlFor="inspect-method">Retrieval method</label>
      <select id="inspect-method" value={method} onChange={e => setMethod(e.target.value as RetrievalMethod)}>{(Object.keys(methodNames) as RetrievalMethod[]).map(m => <option key={m} value={m}>{methodNames[m]}</option>)}</select>
      <label className="sr-only" htmlFor="inspect-topk">Results</label>
      <select id="inspect-topk" value={topK} onChange={e => setTopK(Number(e.target.value))}>{[5, 10, 20].map(n => <option key={n} value={n}>Top {n}</option>)}</select>
      <button className="btn btn-ok" disabled={running || !query.trim()}>{running ? 'Running…' : 'Run'}</button>
    </form>
    {error && <p className="error" role="alert">{error}</p>}
    {data && <>
      <div className="inspector-summary panel-inset">
        <div><span className="eyebrow">Query terms</span><p>{data.query_terms.length ? data.query_terms.map(t => <code key={t}>{t}</code>) : '—'}</p></div>
        <div><span className="eyebrow">Stage timings (ms)</span><p>{Object.entries(data.timings_ms).map(([k, v]) => <span key={k} className="timing">{stageNames[k] || k} {v}</span>)}</p></div>
        <div><span className="eyebrow">Configuration</span><p>{Object.entries(data.config).map(([k, v]) => <span key={k} className="timing">{configNames[k] || k}: {v}</span>)}</p></div>
        <div><span className="eyebrow">Scope</span><p>{plural(data.document_ids.length, 'document')} searched{data.skipped_document_ids.length ? `, ${data.skipped_document_ids.length} still processing` : ''}</p></div>
      </div>
      <div className={`inspector-columns ${data.method === 'hybrid' ? '' : 'single'}`}>
        {data.method !== 'bm25' && <Column title="Semantic candidates" items={data.dense} both={both} onOpen={onOpen}/>}
        {data.method !== 'dense' && <Column title="Keyword candidates" items={data.bm25} both={both} onOpen={onOpen}/>}
        {data.method === 'hybrid' && <Column title="Fused (RRF)" items={data.results} both={both} onOpen={onOpen}/>}
      </div>
    </>}
  </section>;
}
