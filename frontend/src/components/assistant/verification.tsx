import { useState, type ReactNode } from 'react';
import { ChevronRight, ShieldCheck } from 'lucide-react';
import { hintText, request, sourcePage, type ClaimCheck, type Message, type Source, type VerificationReport, type VerificationStatus } from '@/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { plural } from '@/lib/format';
import { cn } from 'cn';

const statusNames: Record<VerificationStatus, string> = { supported: 'Supported', conflicting: 'Conflicts with source', insufficient_evidence: 'Insufficient evidence', unverified: 'Not verified' };
const statusStyle: Record<VerificationStatus, string> = {
  supported: 'border-success/40 text-success', conflicting: 'border-destructive/40 text-destructive',
  insufficient_evidence: 'border-warning/50 text-warning', unverified: 'border-border text-muted-foreground',
};
const noteText: Record<string, string> = {
  quote_not_found: 'The model’s quote is not in the source text, so it was not accepted.',
  no_verified_quote: 'No quote was found in the cited text, so this counts as neither supported nor conflicting.',
  uncited: 'The answer cites no source for this sentence.',
  source_removed: 'Some cited sources came from deleted documents.',
  not_judged: 'The model did not judge this sentence.',
};

function Verdict({ status, children }: { status: VerificationStatus; children: ReactNode }) {
  return <Badge variant="outline" className={cn('font-normal', statusStyle[status])}>{children}</Badge>;
}

/** Deterministic checks the backend runs on every answer (uncited sentences, numbers not in the source). */
export function LocalChecks({ checks }: { checks: ClaimCheck[] }) {
  if (!checks.length) return null;
  return (
    <details className="group text-sm">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-open:rotate-90" />
        Automatic checks · {plural(checks.length, 'note')}
      </summary>
      <ul className="mt-2 flex flex-col gap-2 border-l-2 border-warning/50 pl-3">
        {checks.map(c => (
          <li key={c.claim} className="text-xs">
            <q className="text-foreground/80">{c.text}</q>
            {c.hints.map(h => <span key={h} className="block text-warning">{hintText(h)}</span>)}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Model-judged citation check, run on request. Never shows a verdict without a stored report. */
export function VerificationPanel({ conversationId, message, onOpenSource, canOpen }: {
  conversationId: string; message: Message; onOpenSource: (source: Source, page?: number) => void; canOpen: boolean;
}) {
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
  return (
    <section aria-label="Citation check" className="flex flex-col gap-3 border-t border-dashed pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={running} onClick={() => void verify()}>
          {running ? <Spinner data-icon="inline-start" /> : <ShieldCheck data-icon="inline-start" />}
          {running ? 'Checking…' : report ? 'Check again' : 'Check citations'}
        </Button>
        {report && (
          <span className="flex flex-wrap gap-1.5">
            {(Object.keys(statusNames) as VerificationStatus[]).filter(s => report.summary[s]).map(s => (
              <Verdict key={s} status={s}>{`${statusNames[s]} ${report.summary[s]}`}</Verdict>
            ))}
          </span>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">Check failed: {error}</p>}
      {report && <>
        {!report.claims.length && <p className="text-sm text-muted-foreground">The answer has no claims from your documents to check.</p>}
        <ol className="flex flex-col gap-3">
          {report.claims.map(c => (
            <li key={c.index} className="flex flex-col gap-1.5 text-sm">
              <div className="flex flex-wrap items-baseline gap-2">
                <Verdict status={c.status}>{statusNames[c.status]}</Verdict>
                <span className="min-w-0 flex-1">{c.text}</span>
              </div>
              {c.reason && <p className="text-xs text-muted-foreground">{c.reason}</p>}
              {c.evidence.map((e, i) => (
                <blockquote key={i} className="flex flex-col items-start gap-0.5 border-l-2 border-success/60 pl-3 text-xs">
                  <span>{e.quote}</span>
                  <Button variant="link" size="xs" className="h-auto px-0" disabled={!canOpen || !sources.has(e.citation)} onClick={() => open(e.citation)}>
                    [{e.citation}] {e.document_name || 'Source'}{e.page_range ? ` · p. ${e.page_range[0]}` : ''}
                  </Button>
                </blockquote>
              ))}
              {!!c.suggested_citations.length && <p className="text-xs text-muted-foreground">The cited source does not support this; related text is in {c.suggested_citations.map(n => `[${n}]`).join(' ')}.</p>}
              {c.notes.filter(n => noteText[n]).map(n => <p key={n} className="text-xs text-muted-foreground">{noteText[n]}</p>)}
              {c.hints.map(h => <p key={h} className="text-xs text-muted-foreground">{hintText(h)}</p>)}
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">
          Checked by a model{report.model ? ` (${report.model})` : ''}. It judges only whether the cited text supports each sentence, not whether the claim is true, and does not consult independent sources.{report.unchecked_segments ? ' Content labelled as from the model is not checked.' : ''}
        </p>
      </>}
    </section>
  );
}
