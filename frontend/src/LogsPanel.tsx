import React, { useEffect, useState } from 'react';
import { plural } from '@/lib/format';
import { ScoreBadges } from './ScoreBadges';
import { request, type LogDetail, type LogStatus, type LogSummary, type Source } from './api';

const statusNames: Record<LogStatus, string> = { complete: 'Complete', no_evidence: 'No evidence', stopped: 'Stopped', failed: 'Failed' };
const timingNames: Record<string, string> = { retrieval: 'Retrieval', first_token: 'First token', generation: 'Generation', total: 'Total' };
const PAGE = 50;
const ms = (value?: number) => value === undefined ? '—' : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;

function Detail({ id, onOpen }: { id: string; onOpen: (source: Source, page?: number) => void }) {
  const [log, setLog] = useState<LogDetail | null>(null), [error, setError] = useState('');
  useEffect(() => { request<LogDetail>(`/logs/${id}`).then(setLog).catch(e => setError((e as Error).message)); }, [id]);
  if (error) return <p className="error">{error}</p>;
  if (!log) return <p className="placeholder">Loading…</p>;
  return <div className="log-detail">
    <dl className="log-facts">
      {log.search_query && log.search_query !== log.question && <><dt>Search query</dt><dd>{log.search_query}</dd></>}
      <dt>Model</dt><dd>{log.model || 'Not configured'}</dd>
      <dt>Timings</dt><dd>{Object.entries(log.timings_ms).map(([k, v]) => `${timingNames[k] || k} ${ms(v)}`).join(' · ')}</dd>
      <dt>Scope</dt><dd>{plural(log.document_ids.length, 'document')}{log.skipped_document_ids.length ? `, ${log.skipped_document_ids.length} skipped (still processing)` : ''}</dd>
      {!!log.invalid_citations.length && <><dt>Invalid citations</dt><dd>{log.invalid_citations.map(n => `[${n}]`).join(' ')}</dd></>}
      {log.error && <><dt>Error</dt><dd className="error">{log.error}</dd></>}
    </dl>
    {log.answer && <><div className="eyebrow">Answer</div><p className="chunk-text">{log.answer}</p></>}
    {!!log.sources.length && <><div className="eyebrow">Retrieved sources · {log.sources.length}</div><ol className="log-sources">{log.sources.map(s => {
      const page = s.page_range?.[0];
      const source = { chunk_id: s.chunk_id ?? '', content: '', page_range: s.page_range, provenance: [], document_id: s.document_id, document_name: s.document_name, scores: s.scores, ranks: s.ranks, section_title: s.section_title } as Source;
      return <li key={s.citation} className="panel-inset"><div className="search-hit-meta"><span className="source-number">{s.citation}</span><span className="source-name">{s.document_name || 'Deleted document'}</span><span>{page ? `p. ${page}` : s.section_title ? `§ ${s.section_title}` : ''}</span></div><ScoreBadges source={source}/>{s.document_id && <button className="btn text-button" onClick={() => onOpen(source, page)}>Open document</button>}</li>;
    })}</ol></>}
  </div>;
}

export function LogsPanel({ onOpen }: { onOpen: (source: Source, page?: number) => void }) {
  const [items, setItems] = useState<LogSummary[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [status, setStatus] = useState<LogStatus | ''>(''), [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    request<{ items: LogSummary[]; total: number }>(`/logs?limit=${PAGE}&offset=${offset}${status ? `&status=${status}` : ''}`)
      .then(data => { if (active) { setItems(data.items); setTotal(data.total); setError(''); } })
      .catch(e => { if (active) setError((e as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [offset, status, reload]);
  async function clear() {
    if (!window.confirm('Clear all Q&A logs? Conversations are not affected.')) return;
    try { await request('/logs', { method: 'DELETE' }); setOffset(0); setOpen(null); setReload(n => n + 1); }
    catch (e) { setError((e as Error).message); }
  }
  return <section className="logs-panel" aria-label="Q&A logs">
    <div className="library-toolbar">
      <span>{plural(total, 'entry', 'entries')} · the latest 2,000 are kept</span>
      <div className="collection-actions">
        <label className="sr-only" htmlFor="log-status">Status</label>
        <select id="log-status" value={status} onChange={e => { setStatus(e.target.value as LogStatus | ''); setOffset(0); }}>
          <option value="">All statuses</option>{(Object.keys(statusNames) as LogStatus[]).map(s => <option key={s} value={s}>{statusNames[s]}</option>)}
        </select>
        <button className="btn" onClick={() => setReload(n => n + 1)}>Refresh</button>
        <button className="btn btn-warn" disabled={!total} onClick={() => void clear()}>Clear logs</button>
      </div>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {loading && !items.length ? <div className="panel-inset empty">Loading logs…</div>
      : !items.length ? <div className="panel-inset empty"><h3>No Q&A logs yet</h3><p>Each question asked in the Assistant or Reader is logged here with its retrieval and answer.</p></div>
      : <ol className="log-list">{items.map(log => <li key={log.log_id} className={`panel-inset log-item log-${log.status}`}>
          <button className="log-row" aria-expanded={open === log.log_id} onClick={() => setOpen(open === log.log_id ? null : log.log_id)}>
            <span className="log-time">{new Date(log.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
            <span className="log-question">{log.question}</span>
            <span className="format-tag">{log.kind === 'conversation' ? 'Conversation' : 'Single'}{log.mode === 'open' ? ' · model allowed' : ''}</span>
            <span className={`status status-${log.status === 'complete' ? 'indexed' : log.status === 'failed' ? 'failed' : ''}`}>{statusNames[log.status]}</span>
            <span>{plural(log.source_count, 'source')}</span><span>{ms(log.timings_ms.total)}</span>
          </button>
          {open === log.log_id && <Detail id={log.log_id} onOpen={onOpen}/>}
        </li>)}</ol>}
    {total > PAGE && <div className="pagination"><button className="btn" disabled={offset === 0} onClick={() => setOffset(n => n - PAGE)}>Previous</button><span>{offset / PAGE + 1} / {Math.ceil(total / PAGE)}</span><button className="btn" disabled={offset + PAGE >= total} onClick={() => setOffset(n => n + PAGE)}>Next</button></div>}
  </section>;
}
