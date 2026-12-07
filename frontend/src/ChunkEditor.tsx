import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, CircleAlert, Search } from 'lucide-react';
import { request, type Chunk, type Doc, type DocumentChunks, type OrphanedCorrection } from './api';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { pageLabel, plural } from '@/lib/format';
import { cn } from 'cn';

type Filter = 'all' | 'edited' | 'excluded';
const filterNames: Record<Filter, string> = { all: 'All', edited: 'Edited', excluded: 'Excluded' };
const json = (method: string, body?: unknown): RequestInit =>
  ({ method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
const location = (c: { page_range?: [number, number] | null; section_title?: string | null }) =>
  [pageLabel(c.page_range), c.section_title ? `§ ${c.section_title}` : null].filter(Boolean).join(' · ');

const text = 'max-h-80 overflow-auto text-xs leading-5 whitespace-pre-wrap break-words';
const card = 'flex flex-col gap-2 rounded-xl bg-muted p-3 ring-1 ring-foreground/10';

function Original({ children }: { children: string }) {
  return (
    <details className="group text-xs">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-open:rotate-90" />Original generated text
      </summary>
      <p className={cn(text, 'mt-1.5 border-l-2 pl-2.5 text-muted-foreground')}>{children}</p>
    </details>
  );
}

function Meta({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{children}</div>;
}

function Orphan({ orphan, chunks, busy, onAttach, onDismiss }: {
  orphan: OrphanedCorrection; chunks: Map<string, Chunk>; busy: boolean; onAttach: (chunk: string) => void; onDismiss: () => void;
}) {
  const candidates = orphan.candidate_chunk_ids.map(id => chunks.get(id)).filter((c): c is Chunk => !!c);
  return (
    <article className={cn(card, 'ring-warning/40')}>
      <Meta><Badge variant="outline" className="font-normal">{orphan.excluded ? 'Exclusion' : 'Edit'}</Badge><span>{location(orphan.context) || 'Original location unknown'}</span></Meta>
      {orphan.text && <div className="flex flex-col gap-1"><span className="text-xs font-medium">Your correction</span><p className={text}>{orphan.text}</p></div>}
      <Original>{orphan.original_text}</Original>
      {candidates.length ? (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium">Possible matching chunks</span>
          {candidates.map(c => (
            <div key={c.chunk_id} className="flex flex-col items-start gap-1.5 border-l-2 pl-2.5">
              <p className={text}>#{c.position} {c.content.slice(0, 240)}{c.content.length > 240 ? '…' : ''}</p>
              <Button size="xs" disabled={busy} onClick={() => onAttach(c.chunk_id)}>Apply to this chunk</Button>
            </div>
          ))}
        </div>
      ) : <p className="text-xs text-muted-foreground">No new chunk comes from the same passage.</p>}
      <Button variant="ghost" size="xs" className="-ml-2 self-start text-destructive" disabled={busy} onClick={onDismiss}>Discard correction</Button>
    </article>
  );
}

/** The document's chunks as retrieval sees them: edit, exclude, or restore each, and re-home corrections after reprocessing. */
export function ChunkEditor({ doc, onLocate }: { doc: Doc; onLocate: (chunk: Chunk) => void }) {
  const [data, setData] = useState<DocumentChunks | null>(null), [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all'), [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null), [draft, setDraft] = useState(''), [busy, setBusy] = useState(false);
  const { ask, dialog } = useConfirm();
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
  const alert = error && <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive"><CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />{error}</p>;

  if (!data) return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
      {alert || [0, 1, 2].map(i => <Skeleton key={i} className="h-24 rounded-xl" />)}
    </div>
  );
  const counts: Record<Filter, number> = { all: data.chunks.length, edited: data.chunks.filter(c => c.edited).length, excluded: data.chunks.filter(c => c.excluded).length };
  const needle = query.trim().toLowerCase();
  const shown = data.chunks.filter(c => (filter === 'all' || (filter === 'edited' ? c.edited : c.excluded)) && (!needle || c.content.toLowerCase().includes(needle)));
  const byId = new Map(data.chunks.map(c => [c.chunk_id, c]));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={filter} onValueChange={v => v && setFilter(v as Filter)} aria-label="Chunk filter">
          {(Object.keys(filterNames) as Filter[]).map(f => (
            <ToggleGroupItem key={f} value={f} className="px-2.5 text-xs">{filterNames[f]} <span className="tabular-nums text-muted-foreground">{counts[f]}</span></ToggleGroupItem>
          ))}
        </ToggleGroup>
        <InputGroup className="h-8 min-w-36 flex-1 bg-card">
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput aria-label="Filter chunks" placeholder="Filter chunk text" value={query} onChange={e => setQuery(e.target.value)} />
        </InputGroup>
      </div>
      {!editable && <p className="text-xs text-muted-foreground">Chunks can be edited once processing finishes.</p>}
      {alert}
      {!!data.orphaned.length && (
        <section aria-label="Corrections to review" className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-warning">{plural(data.orphaned.length, 'correction')} to review</h3>
          <p className="text-xs text-muted-foreground">The text these corrections applied to changed when the document was reprocessed, so they were not reapplied. Apply each one to a new chunk, or discard it.</p>
          {data.orphaned.map(o => (
            <Orphan key={o.correction_id} orphan={o} chunks={byId} busy={busy || !editable}
              onAttach={chunk => void run(() => request(`${base}/corrections/${o.correction_id}/attach`, json('POST', { chunk_id: chunk })))}
              onDismiss={() => ask({
                title: 'Discard this correction?', description: 'Your edit is removed. The chunk keeps the text generated from the document.',
                action: 'Discard', destructive: true, run: () => run(() => request(`${base}/corrections/${o.correction_id}`, json('DELETE'))),
              })} />
          ))}
        </section>
      )}
      <ol className="flex flex-col gap-2">
        {shown.map(c => (
          <li key={c.chunk_id} className={card}>
            <Meta>
              <span className="citation">{c.position}</span><span>{location(c) || '—'}</span>
              {c.kind === 'table' && <Badge variant="outline" className="font-normal">Table{c.parts ? ` ${c.part}/${c.parts}` : ''}</Badge>}
              {c.edited && <Badge variant="outline" className="border-highlight/50 font-normal text-highlight">Edited</Badge>}
              {c.excluded && <Badge variant="outline" className="border-destructive/40 font-normal text-destructive">Excluded</Badge>}
            </Meta>
            {editing === c.chunk_id ? (
              <form className="flex flex-col gap-2" onSubmit={async e => { e.preventDefault(); if (await save(c, { text: draft })) setEditing(null); }}>
                <Textarea aria-label="Chunk text" autoFocus className="min-h-24 bg-card text-xs leading-5" rows={Math.min(16, Math.max(4, draft.split('\n').length + 1))} value={draft} onChange={e => setDraft(e.target.value)} />
                <div className="flex gap-1.5">
                  <Button type="submit" size="xs" disabled={busy || !draft.trim()}>Save</Button>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
                {c.edited && <Original>{c.original}</Original>}
              </form>
            ) : <>
              <p className={cn(text, c.excluded && 'text-muted-foreground line-through decoration-muted-foreground/50')}>{c.content}</p>
              {c.edited && <Original>{c.original}</Original>}
              <div className="-ml-2 flex flex-wrap gap-0.5">
                <Button variant="ghost" size="xs" disabled={busy || !editable} onClick={() => { setEditing(c.chunk_id); setDraft(c.content); }}>Edit</Button>
                <Button variant="ghost" size="xs" disabled={busy || !editable} onClick={() => void save(c, { excluded: !c.excluded })}>{c.excluded ? 'Include in search' : 'Exclude'}</Button>
                {c.edited && <Button variant="ghost" size="xs" disabled={busy || !editable} onClick={() => void save(c, { text: null })}>Restore original</Button>}
                <Button variant="ghost" size="xs" onClick={() => onLocate(c)}>Show in document</Button>
              </div>
            </>}
          </li>
        ))}
      </ol>
      {!shown.length && <p className="py-8 text-center text-sm text-muted-foreground">No chunks match.</p>}
      {dialog}
    </div>
  );
}
