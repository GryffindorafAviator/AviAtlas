import React, { useEffect, useRef, useState } from 'react';
import { plural } from '@/lib/format';
import { methodNames, postJson, sourcePage, type RetrievalMethod, type Scope, type SearchResponse, type Source } from './api';
import { ScoreBadges } from './ScoreBadges';

const excerpt = (text: string, limit = 320) => text.length > limit ? `${text.slice(0, limit)}…` : text;

export function SearchPanel({ scope, scopeName, onOpen, initialQuery = '' }: { scope: Scope; scopeName: string; onOpen: (source: Source, page?: number) => void; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery), [data, setData] = useState<(SearchResponse & { method: RetrievalMethod }) | null>(null);
  const [searching, setSearching] = useState(false), [error, setError] = useState('');
  const [method, setMethod] = useState<RetrievalMethod>('hybrid');
  const form = useRef<HTMLFormElement>(null);
  // A query arriving in the URL (from the command menu) runs once on mount.
  useEffect(() => { if (initialQuery.trim()) form.current?.requestSubmit(); }, []);
  async function search(event: React.FormEvent) {
    event.preventDefault();
    if (!query.trim() || searching) return;
    setSearching(true); setError('');
    try { setData({ ...await postJson<SearchResponse>('/search', { ...scope, query: query.trim(), top_k: 10, method }), method }); }
    catch (e) { setError((e as Error).message); }
    finally { setSearching(false); }
  }
  return <section className="search-panel" aria-label="Search document content">
    <form ref={form} className="search-form" onSubmit={search} role="search">
      <label className="sr-only" htmlFor="search-query">Search content</label>
      <input id="search-query" className="input" value={query} onChange={e => setQuery(e.target.value)} placeholder={`Search ${scopeName} for a concept, term, or sentence`} maxLength={1000}/>
      <label className="sr-only" htmlFor="search-method">Retrieval method</label>
      <select id="search-method" value={method} onChange={e => setMethod(e.target.value as RetrievalMethod)}>{(Object.keys(methodNames) as RetrievalMethod[]).map(m => <option key={m} value={m}>{methodNames[m]}</option>)}</select>
      <button className="btn btn-ok" disabled={searching || !query.trim()}>{searching ? 'Searching…' : 'Search'}</button>
    </form>
    {error && <p className="error" role="alert">{error}</p>}
    {data && <>
      <div className="library-toolbar"><span>“{data.query}” · {plural(data.results.length, 'result')} · {plural(data.document_ids.length, 'document')}</span><span>{methodNames[data.method]}{data.method === 'hybrid' ? ' · semantic and keyword results fused' : ''}</span></div>
      {!!data.skipped_document_ids.length && <p className="notice">Skipped {plural(data.skipped_document_ids.length, 'document')} still processing.</p>}
      {!data.results.length ? <div className="panel-inset empty"><h3>No matching passages</h3><p>{data.document_ids.length ? 'Try different wording or a wider scope.' : 'No documents in this scope have finished processing.'}</p></div>
        : <ol className="search-results">{data.results.map(r => {
          const p = sourcePage(r);
          return <li className="panel-inset search-hit" key={r.chunk_id}>
            <div className="search-hit-meta"><span className="source-number">{r.rank}</span><span className="source-name">{r.document_name || 'Document'}</span><span>{p ? `p. ${p}` : 'No page'}</span></div>
            <p>{excerpt(r.content)}</p>
            <ScoreBadges source={r}/>
            <button className="btn text-button" onClick={() => onOpen(r, p)}>{p ? `Open page ${p}` : 'Open document'}</button>
          </li>;
        })}</ol>}
    </>}
  </section>;
}
