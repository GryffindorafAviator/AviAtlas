import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, CircleAlert, ClipboardList, RefreshCw, Trash2 } from 'lucide-react';
import { request, type LogDetail, type LogStatus, type LogSummary, type Source } from '@/api';
import { ScoreBadges } from '@/ScoreBadges';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { plural } from '@/lib/format';
import { cn } from 'cn';

const statusNames: Record<LogStatus, string> = { complete: 'Complete', no_evidence: 'No evidence', stopped: 'Stopped', failed: 'Failed' };
const statusStyle: Record<LogStatus, string> = { complete: 'border-success/40 text-success', no_evidence: 'border-warning/50 text-warning', stopped: 'text-muted-foreground', failed: 'border-destructive/40 text-destructive' };
const timingNames: Record<string, string> = { retrieval: 'Retrieval', first_token: 'First token', generation: 'Generation', total: 'Total' };
const PAGE = 50, ALL = 'all';
const ms = (value?: number) => value === undefined ? '—' : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-1 text-xs">
      {items.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}
    </dl>
  );
}

function Detail({ id, onOpen }: { id: string; onOpen: (source: Source, page?: number) => void }) {
  const [log, setLog] = useState<LogDetail | null>(null), [error, setError] = useState('');
  useEffect(() => { request<LogDetail>(`/logs/${id}`).then(setLog).catch(e => setError((e as Error).message)); }, [id]);
  if (error) return <p role="alert" className="px-3 pb-3 text-xs text-destructive">{error}</p>;
  if (!log) return <div className="px-3 pb-3"><Skeleton className="h-16" /></div>;
  const facts: [string, ReactNode][] = [
    ...(log.search_query && log.search_query !== log.question ? [['Search query', log.search_query] as [string, ReactNode]] : []),
    ['Model', log.model || 'Not configured'],
    ['Timings', Object.entries(log.timings_ms).map(([k, v]) => `${timingNames[k] || k} ${ms(v)}`).join(' · ')],
    ['Scope', `${plural(log.document_ids.length, 'document')}${log.skipped_document_ids.length ? `, ${log.skipped_document_ids.length} skipped (still processing)` : ''}`],
    ...(log.invalid_citations.length ? [['Invalid citations', log.invalid_citations.map(n => `[${n}]`).join(' ')] as [string, ReactNode]] : []),
    ...(log.error ? [['Error', <span className="text-destructive">{log.error}</span>] as [string, ReactNode]] : []),
  ];
  return (
    <div className="flex flex-col gap-3 border-t px-3 py-3">
      <Facts items={facts} />
      {log.answer && <div className="flex flex-col gap-1"><span className="text-xs text-muted-foreground">Answer</span><p className="max-h-60 overflow-auto text-xs leading-5 whitespace-pre-wrap break-words">{log.answer}</p></div>}
      {!!log.sources.length && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">Retrieved sources · {log.sources.length}</span>
          <ol className="flex flex-col gap-1.5">
            {log.sources.map(s => {
              const page = s.page_range?.[0];
              const source = { chunk_id: s.chunk_id ?? '', content: '', page_range: s.page_range, provenance: [], document_id: s.document_id, document_name: s.document_name, scores: s.scores, ranks: s.ranks, section_title: s.section_title } as Source;
              return (
                <li key={s.citation} className="flex flex-col gap-1.5 rounded-lg bg-background/60 p-2.5 ring-1 ring-foreground/5">
                  <div className="flex items-baseline gap-2 text-xs">
                    <span className="citation">{s.citation}</span>
                    <span className="min-w-0 flex-1 truncate">{s.document_name || 'Deleted document'}</span>
                    <span className="shrink-0 text-muted-foreground">{page ? `p. ${page}` : s.section_title ? `§ ${s.section_title}` : ''}</span>
                  </div>
                  <ScoreBadges source={source} />
                  {s.document_id && <Button variant="ghost" size="xs" className="-ml-2 self-start" onClick={() => onOpen(source, page)}>Open document</Button>}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

/** Every question asked, with retrieval and timing details; kept by the backend up to 2,000 entries. */
export function LogsPanel({ onOpen }: { onOpen: (source: Source, page?: number) => void }) {
  const [items, setItems] = useState<LogSummary[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [status, setStatus] = useState<LogStatus | ''>(''), [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const { ask, dialog } = useConfirm();
  useEffect(() => {
    let active = true;
    setLoading(true);
    request<{ items: LogSummary[]; total: number }>(`/logs?limit=${PAGE}&offset=${offset}${status ? `&status=${status}` : ''}`)
      .then(data => { if (active) { setItems(data.items); setTotal(data.total); setError(''); } })
      .catch(e => { if (active) setError((e as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [offset, status, reload]);
  const clear = () => ask({
    title: 'Clear all Q&A logs?', description: 'Conversations are not affected. This can’t be undone.', action: 'Clear logs', destructive: true,
    run: async () => {
      try { await request('/logs', { method: 'DELETE' }); setOffset(0); setOpen(null); setReload(n => n + 1); }
      catch (e) { setError((e as Error).message); }
    },
  });
  return (
    <section aria-label="Q&A logs" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm text-muted-foreground">{plural(total, 'entry', 'entries')} · the latest 2,000 are kept</span>
        <Select value={status || ALL} onValueChange={v => { setStatus(v === ALL ? '' : v as LogStatus); setOffset(0); }}>
          <SelectTrigger size="sm" aria-label="Status" className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {(Object.keys(statusNames) as LogStatus[]).map(s => <SelectItem key={s} value={s}>{statusNames[s]}</SelectItem>)}
          </SelectGroup></SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={() => setReload(n => n + 1)}><RefreshCw data-icon="inline-start" />Refresh</Button>
        <Button variant="outline" size="sm" disabled={!total} onClick={clear} className="text-destructive"><Trash2 data-icon="inline-start" />Clear logs</Button>
      </div>
      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      {loading && !items.length ? <div className="flex flex-col gap-2" aria-busy="true">{[0, 1, 2].map(i => <Skeleton key={i} className="h-11 rounded-xl" />)}</div>
        : !items.length ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon"><ClipboardList /></EmptyMedia>
              <EmptyTitle>No Q&A logs yet</EmptyTitle>
              <EmptyDescription>Each question asked in the Assistant or Reader is logged here with its retrieval and answer.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {items.map(log => {
              const expanded = open === log.log_id;
              return (
                <li key={log.log_id} className="overflow-hidden rounded-xl bg-muted ring-1 ring-foreground/10">
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : log.log_id)}
                    className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left text-xs hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset @3xl:grid-cols-[auto_9rem_minmax(0,1fr)_auto_auto_auto_4rem]">
                    <ChevronRight aria-hidden="true" className={cn('size-3.5 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
                    <span className="hidden text-muted-foreground tabular-nums @3xl:inline">{new Date(log.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                    <span className="truncate text-sm">{log.question}</span>
                    <Badge variant="outline" className="hidden font-normal @3xl:inline-flex">{log.kind === 'conversation' ? 'Conversation' : 'Single'}{log.mode === 'open' ? ' · model allowed' : ''}</Badge>
                    <Badge variant="outline" className={cn('font-normal', statusStyle[log.status])}>{statusNames[log.status]}</Badge>
                    <span className="hidden text-muted-foreground @3xl:inline">{plural(log.source_count, 'source')}</span>
                    <span className="hidden text-right text-muted-foreground tabular-nums @3xl:inline">{ms(log.timings_ms.total)}</span>
                  </button>
                  {expanded && <Detail id={log.log_id} onOpen={onOpen} />}
                </li>
              );
            })}
          </ol>
        )}
      {total > PAGE && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(n => n - PAGE)}>Previous</Button>
          <span className="text-muted-foreground tabular-nums">{offset / PAGE + 1} / {Math.ceil(total / PAGE)}</span>
          <Button variant="outline" size="sm" disabled={offset + PAGE >= total} onClick={() => setOffset(n => n + PAGE)}>Next</Button>
        </div>
      )}
      {dialog}
    </section>
  );
}
