import React, { useState } from 'react';
import { plural } from '@/lib/format';
import { hintText, request, sourcePage, type ClaimCheck, type Message, type Source, type VerificationReport, type VerificationStatus } from './api';

const statusNames: Record<VerificationStatus, string> = { supported: 'Supported', conflicting: 'Conflicts with source', insufficient_evidence: 'Insufficient evidence', unverified: 'Not verified' };
const noteText: Record<string, string> = {
  quote_not_found: 'The model’s quote is not in the source text, so it was not accepted.',
  no_verified_quote: 'No quote was found in the cited text, so this counts as neither supported nor conflicting.',
  uncited: 'The answer cites no source for this sentence.',
  source_removed: 'Some cited sources came from deleted documents.',
  not_judged: 'The model did not judge this sentence.',
};

export function LocalChecks({ checks }: { checks: ClaimCheck[] }) {
  if (!checks.length) return null;
  return <details className="local-checks"><summary>Automatic checks · {plural(checks.length, 'note')}</summary><ul>
    {checks.map(c => <li key={c.claim}><q>{c.text}</q>{c.hints.map(h => <span key={h} className="check-hint">{hintText(h)}</span>)}</li>)}
  </ul></details>;
}

export function VerificationPanel({ conversationId, message, onOpenSource, canOpen }: { conversationId: string; message: Message; onOpenSource: (source: Source, page?: number) => void; canOpen: boolean }) {
  const [report, setReport] = useState<VerificationReport | null>(message.verification ?? null);
  const [running, setRunning] = useState(false), [error, setError] = useState('');
  const sources = new Map((message.sources ?? []).map((s, i) => [s.citation ?? i + 1, s]));
  async function verify() {
    setRunning(true); setError('');
    try { setReport(await request<VerificationReport>(`/conversations/${conversationId}/messages/${message.message_id}/verification`, { method: 'POST' })); }
    catch (e) { setError((e as Error).message); }
    finally { setRunning(false); }
  }
  const open = (citation: number) => { const s = sources.get(citation); if (s) onOpenSource(s, sourcePage(s)); };
  return <section className="verification" aria-label="Citation check">
    <div className="verification-head">
      <button className="btn" disabled={running} onClick={() => void verify()}>{running ? 'Checking…' : report ? 'Check again' : 'Check citations'}</button>
      {report && <span className="verification-summary">{(Object.keys(statusNames) as VerificationStatus[]).filter(s => report.summary[s]).map(s => <span key={s} className={`verdict verdict-${s}`}>{statusNames[s]} {report.summary[s]}</span>)}</span>}
    </div>
    {error && <p className="error" role="alert">Check failed: {error}</p>}
    {report && <>
      {!report.claims.length && <p className="notice">The answer has no claims from your documents to check.</p>}
      <ol className="verified-claims">{report.claims.map(c => <li key={c.index} className={`verified verified-${c.status}`}>
        <div><span className={`verdict verdict-${c.status}`}>{statusNames[c.status]}</span> <span className="claim-text">{c.text}</span></div>
        {c.reason && <p className="claim-reason">{c.reason}</p>}
        {c.evidence.map((e, i) => <blockquote key={i} className="claim-evidence"><span>{e.quote}</span><button className="btn text-button" disabled={!canOpen || !sources.has(e.citation)} onClick={() => open(e.citation)}>[{e.citation}] {e.document_name || 'Source'}{e.page_range ? ` · p. ${e.page_range[0]}` : ''}</button></blockquote>)}
        {!!c.suggested_citations.length && <p className="claim-note">The cited source does not support this; related text is in {c.suggested_citations.map(n => `[${n}]`).join(' ')}.</p>}
        {c.notes.filter(n => noteText[n]).map(n => <p key={n} className="claim-note">{noteText[n]}</p>)}
        {c.hints.map(h => <p key={h} className="claim-note">{hintText(h)}</p>)}
      </li>)}</ol>
      <p className="fine verification-limits">Checked by a model{report.model ? ` (${report.model})` : ''}. It judges only whether the cited text supports each sentence, not whether the claim is true, and does not consult independent sources.{report.unchecked_segments ? ' Content labelled as from the model is not checked.' : ''}</p>
    </>}
  </section>;
}
