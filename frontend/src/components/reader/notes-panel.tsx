import { useEffect, useState, type FormEvent } from 'react';
import { Bookmark, CircleAlert, NotebookPen } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { createNote, deleteNote, listNotes, type Note, type Selection } from '@/api';
import { NoteCard } from '@/components/notebook/note-card';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

const LIMIT = 200;

function Composer({ draft, documentId, onSaved, onCancel }: { draft: Selection; documentId: string; onSaved: (n: Note) => void; onCancel: () => void }) {
  const [comment, setComment] = useState(''), [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      onSaved(await createNote({ kind: 'note', document_id: documentId, text: draft.text, comment: comment.trim() || undefined, page_number: draft.page_number }));
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  }
  return (
    <form onSubmit={e => void submit(e)} className="flex flex-col gap-2 rounded-xl bg-muted p-3 ring-1 ring-foreground/10">
      <blockquote className="max-h-28 overflow-auto border-l-2 border-highlight/60 pl-3 text-xs leading-5 whitespace-pre-wrap text-muted-foreground">{draft.text}</blockquote>
      <Textarea aria-label="Your note" value={comment} onChange={e => setComment(e.target.value)} maxLength={20000} rows={3} autoFocus placeholder="Your note on this passage" />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>{saving && <Spinner data-icon="inline-start" />}Save note</Button>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** This document's notebook items. `refresh` changes when an item is added elsewhere in the Reader. */
export function NotesPanel({ documentId, page, draft, refresh, onDraftDone, onOpen }: {
  documentId: string; page: number | null; draft: Selection | null; refresh: number;
  onDraftDone: () => void; onOpen: (n: Note) => void;
}) {
  const [notes, setNotes] = useState<Note[] | null>(null), [error, setError] = useState(''), [marking, setMarking] = useState(false);
  useEffect(() => {
    let active = true;
    listNotes({ document_id: documentId, limit: LIMIT })
      .then(r => { if (active) { setNotes(r.items); setError(''); } })
      .catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [documentId, refresh]);

  const add = (n: Note) => setNotes(list => [n, ...(list ?? []).filter(x => x.id !== n.id)]);
  async function bookmark() {
    if (!page) return;
    setMarking(true);
    try { add(await createNote({ kind: 'bookmark', document_id: documentId, page_number: page })); toast.success(`Bookmarked page ${page}`); }
    catch (e) { toast.error((e as Error).message); }
    finally { setMarking(false); }
  }
  async function remove(n: Note) {
    try { await deleteNote(n.id); setNotes(list => list?.filter(x => x.id !== n.id) ?? null); }
    catch (e) { toast.error((e as Error).message); }
  }
  const marked = page && notes?.some(n => n.kind === 'bookmark' && n.page_number === page);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-2">
        {page && (
          <Button variant="outline" size="sm" disabled={marking || !!marked} onClick={() => void bookmark()}>
            {marking ? <Spinner data-icon="inline-start" /> : <Bookmark data-icon="inline-start" />}{marked ? `Page ${page} bookmarked` : `Bookmark page ${page}`}
          </Button>
        )}
        <Button asChild variant="ghost" size="sm" className="ml-auto"><Link to="/notebook">Open Notebook</Link></Button>
      </div>
      {draft && <Composer draft={draft} documentId={documentId} onCancel={onDraftDone} onSaved={n => { add(n); onDraftDone(); }} />}
      {error && <p className="flex items-start gap-1.5 text-sm text-destructive"><CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{error}</p>}
      {!notes && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Loading notes…</p>}
      {notes && !notes.length && !draft && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><NotebookPen /></EmptyMedia>
            <EmptyTitle>No notes on this document</EmptyTitle>
            <EmptyDescription>Select text to highlight it or add a note.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {notes?.map(n => (
        <NoteCard key={n.id} note={n} showDocument={false} onOpen={onOpen} onDelete={n => void remove(n)}
          onChange={u => setNotes(list => list?.map(x => x.id === u.id ? u : x) ?? null)} />
      ))}
    </div>
  );
}
