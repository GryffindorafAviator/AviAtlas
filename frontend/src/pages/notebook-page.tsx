import { useEffect, useState } from 'react';
import { CircleAlert, NotebookPen, Upload } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { deleteNote, listNotes, noteSource, type Note, type NoteKind } from '@/api';
import { ExportDialog } from '@/components/notebook/export-dialog';
import { NoteCard, kinds } from '@/components/notebook/note-card';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useTitle } from '@/hooks/use-title';
import { plural } from '@/lib/format';
import { readerHref, type ReaderArrival } from '@/lib/nav';

const PAGE = 50;
type Filter = NoteKind | 'all';

/** Highlights, notes, bookmarks and saved answers, newest first; select items to export them. */
export function NotebookPage() {
  useTitle('Notebook');
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const kind = params.get('kind'), filter: Filter = kind && kind in kinds ? kind as NoteKind : 'all';
  const setFilter = (f: Filter) => setParams(f === 'all' ? {} : { kind: f }, { replace: true });
  const [notes, setNotes] = useState<Note[] | null>(null), [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [selected, setSelected] = useState<string[]>([]), [exporting, setExporting] = useState(false);

  async function load(offset = 0) {
    setLoading(true); setError('');
    try {
      const page = await listNotes({ kind: filter === 'all' ? undefined : filter, limit: PAGE, offset });
      setNotes(prev => offset && prev ? [...prev, ...page.items] : page.items);
      setTotal(page.total);
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }
  useEffect(() => { setSelected([]); void load(); }, [filter]);

  function open(note: Note) {
    if (!note.document_id) return;
    const source = noteSource(note), page = source.page_range?.[0];
    navigate(readerHref(note.document_id, page, note.block_ids[0]), { state: { source } satisfies ReaderArrival });
  }
  function remove(note: Note) {
    confirm.ask({
      title: `Delete this ${kinds[note.kind].label.toLowerCase()}?`, description: 'It is removed from your notebook. Pages already exported to Notion are not changed.',
      action: 'Delete', destructive: true,
      run: async () => {
        try {
          await deleteNote(note.id);
          setNotes(list => list?.filter(n => n.id !== note.id) ?? null); setTotal(t => t - 1);
          setSelected(s => s.filter(id => id !== note.id));
        } catch (e) { toast.error((e as Error).message); }
      },
    });
  }
  const replace = (note: Note) => setNotes(list => list?.map(n => n.id === note.id ? note : n) ?? null);
  const toggle = (id: string, on: boolean) => setSelected(s => on ? [...s, id] : s.filter(x => x !== id));
  const allShown = !!notes?.length && notes.every(n => selected.includes(n.id));

  return (
    <div className="flex flex-col gap-5 p-4 md:p-6">
      <PageHeader title="Notebook" description="Highlights, notes, bookmarks and saved answers, linked to where they came from."
        actions={<Button disabled={!selected.length} onClick={() => setExporting(true)}><Upload data-icon="inline-start" />Export {selected.length ? plural(selected.length, 'item') : ''} to Notion</Button>} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup type="single" variant="outline" size="sm" value={filter} onValueChange={v => v && setFilter(v as Filter)} aria-label="Show">
          <ToggleGroupItem value="all" className="px-3">All</ToggleGroupItem>
          {(Object.keys(kinds) as NoteKind[]).map(k => <ToggleGroupItem key={k} value={k} className="px-3">{kinds[k].label}s</ToggleGroupItem>)}
        </ToggleGroup>
        {!!notes?.length && (
          <Button variant="ghost" size="sm" onClick={() => setSelected(allShown ? [] : notes.map(n => n.id))}>
            {allShown ? 'Clear selection' : `Select ${notes.length === total ? 'all' : 'shown'}`}
          </Button>
        )}
      </div>

      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      {loading && !notes ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading notebook">{[0, 1, 2].map(i => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      ) : notes && !notes.length ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><NotebookPen /></EmptyMedia>
            <EmptyTitle>{filter === 'all' ? 'Nothing saved yet' : `No ${kinds[filter].label.toLowerCase()}s`}</EmptyTitle>
            <EmptyDescription>Select text in the Reader to highlight it or add a note, bookmark a page, or save an answer from the Assistant.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : notes && (
        <section aria-label="Notebook items" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground" aria-live="polite">{plural(total, 'item')}{selected.length ? ` · ${selected.length} selected` : ''}</p>
          <ol className="flex flex-col gap-3">
            {notes.map(n => (
              <li key={n.id}>
                <NoteCard note={n} onOpen={open} onDelete={remove} onChange={replace}
                  selected={selected.includes(n.id)} onSelect={on => toggle(n.id, on)} />
              </li>
            ))}
          </ol>
          {notes.length < total && <Button variant="outline" className="self-center" disabled={loading} onClick={() => void load(notes.length)}>Show more</Button>}
        </section>
      )}
      {confirm.dialog}
      <ExportDialog open={exporting} onOpenChange={setExporting} noteIds={selected} />
    </div>
  );
}
