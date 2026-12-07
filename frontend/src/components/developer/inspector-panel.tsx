import { useState, type FormEvent, type ReactNode } from 'react';
import { CircleAlert, Search } from 'lucide-react';
import { methodNames, postJson, sourcePage, type DebugResponse, type RetrievalMethod, type Scope, type Source } from '@/api';
import { ScoreBadges } from '@/ScoreBadges';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { plural } from '@/lib/format';
import { cn } from 'cn';

const stageNames: Record<string, string> = { scope: 'Scope check', dense: 'Semantic recall', bm25: 'Keyword recall', fusion: 'Fusion', total: 'Total' };
const configNames: Record<string, string> = { rrf_k: 'RRF k', candidate_k: 'Candidates per strategy', embedding_model: 'Embedding model', tokenizer: 'Tokenizer' };

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-muted p-3 ring-1 ring-foreground/10">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-1.5 text-sm">{children}</div>
    </div>
  );
}

function Column({ title, items, both, onOpen }: { title: string; items: Source[]; both: Set<string>; onOpen: (s: Source, p?: number) => void }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium">{title} <span className="font-normal text-muted-foreground">{items.length}</span></h3>
      {!items.length ? <p className="text-sm text-muted-foreground">No candidates.</p> : (
        <ol className="flex flex-col gap-2">
          {items.map(s => {
            const p = sourcePage(s), shared = both.has(s.chunk_id);
            return (
              <li key={s.chunk_id} className={cn('flex flex-col gap-1.5 rounded-xl bg-muted p-3 ring-1 ring-foreground/10', shared && 'ring-highlight/50')}>
                <div className="flex items-baseline gap-2 text-xs">
                  <span className="citation">{s.rank}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{s.document_name || 'Document'}</span>
                  <span className="shrink-0 text-muted-foreground">{p ? `p. ${p}` : '—'}</span>
                  {shared && <Badge variant="outline" className="shrink-0 border-highlight/50 font-normal text-highlight">In both</Badge>}
                </div>
                <p className="text-xs leading-5 break-words text-foreground/85">{s.content.length > 160 ? `${s.content.slice(0, 160)}…` : s.content}</p>
                <ScoreBadges source={s} />
                <Button variant="ghost" size="xs" className="-ml-2 self-start" onClick={() => onOpen(s, p)}>Open</Button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Retrieval inspector (system design §16.3): every stage of one query, side by side. */
export function InspectorPanel({ scope, scopeName, onOpen }: { scope: Scope; scopeName: string; onOpen: (source: Source, page?: number) => void }) {
  const [query, setQuery] = useState(''), [method, setMethod] = useState<RetrievalMethod>('hybrid'), [topK, setTopK] = useState(10);
  const [data, setData] = useState<DebugResponse | null>(null), [running, setRunning] = useState(false), [error, setError] = useState('');
  async function run(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || running) return;
    setRunning(true); setError('');
    try { setData(await postJson<DebugResponse>('/search/debug', { ...scope, query: query.trim(), top_k: topK, method })); }
    catch (e) { setError((e as Error).message); }
    finally { setRunning(false); }
  }
  const denseIds = new Set(data?.dense.map(s => s.chunk_id)), both = new Set(data?.bm25.map(s => s.chunk_id).filter(id => denseIds.has(id)));
  return (
    <section aria-label="Retrieval inspector" className="flex flex-col gap-4">
      <form onSubmit={run} className="flex flex-wrap gap-2">
        <InputGroup className="min-w-64 flex-1 bg-card">
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput aria-label="Query" value={query} onChange={e => setQuery(e.target.value)} placeholder={`Run a query against ${scopeName}`} maxLength={1000} />
        </InputGroup>
        <Select value={method} onValueChange={v => setMethod(v as RetrievalMethod)}>
          <SelectTrigger aria-label="Retrieval method" className="w-32"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{(Object.keys(methodNames) as RetrievalMethod[]).map(m => <SelectItem key={m} value={m}>{methodNames[m]}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
        <Select value={String(topK)} onValueChange={v => setTopK(Number(v))}>
          <SelectTrigger aria-label="Results" className="w-24"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{[5, 10, 20].map(n => <SelectItem key={n} value={String(n)}>Top {n}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
        <Button type="submit" disabled={running || !query.trim()}>{running && <Spinner data-icon="inline-start" />}Run</Button>
      </form>
      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      {data && <>
        <div className="grid gap-3 @3xl:grid-cols-2 @6xl:grid-cols-4">
          <Fact label="Query terms">{data.query_terms.length ? data.query_terms.map(t => <code key={t} className="rounded bg-foreground/6 px-1.5 font-mono text-xs leading-5">{t}</code>) : '—'}</Fact>
          <Fact label="Stage timings (ms)">{Object.entries(data.timings_ms).map(([k, v]) => <span key={k} className="tabular-nums">{`${stageNames[k] || k} ${v}`}</span>)}</Fact>
          <Fact label="Configuration">{Object.entries(data.config).map(([k, v]) => <span key={k}>{`${configNames[k] || k}: ${v}`}</span>)}</Fact>
          <Fact label="Scope">{plural(data.document_ids.length, 'document')} searched{data.skipped_document_ids.length ? `, ${data.skipped_document_ids.length} still processing` : ''}</Fact>
        </div>
        <div className={cn('grid gap-4', data.method === 'hybrid' && '@5xl:grid-cols-3')}>
          {data.method !== 'bm25' && <Column title="Semantic candidates" items={data.dense} both={both} onOpen={onOpen} />}
          {data.method !== 'dense' && <Column title="Keyword candidates" items={data.bm25} both={both} onOpen={onOpen} />}
          {data.method === 'hybrid' && <Column title="Fused (RRF)" items={data.results} both={both} onOpen={onOpen} />}
        </div>
      </>}
    </section>
  );
}
