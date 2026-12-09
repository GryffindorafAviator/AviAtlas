import { useState } from 'react';
import { Bookmark, BookOpen, ExternalLink, Highlighter, MessageSquareText, Pencil, StickyNote, Trash2, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { updateNote, type Note, type NoteKind, type NoteSourceStatus } from '@/api';
import { AnswerMarkdown } from '@/components/assistant/answer-markdown';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { pageLabel, plural, timeAgo } from '@/lib/format';
import { cn } from '@/lib/utils';

export const kinds: Record<NoteKind, { label: string; icon: LucideIcon }> = {
  highlight: { label: 'Highlight', icon: Highlighter },
  note: { label: 'Note', icon: StickyNote },
  bookmark: { label: 'Bookmark', icon: Bookmark },
  answer: { label: 'Saved answer', icon: MessageSquareText },
};

const statusNotes: Partial<Record<NoteSourceStatus, { text: string; warn?: boolean }>> = {
  relocated: { text: 'The document was reprocessed; the location was updated.' },
  outdated: { text: 'The document changed; this passage was not found in the current version.', warn: true },
  unanchored: { text: 'Linked to the page only: the passage was not found in the extracted text.' },
  missing: { text: 'The document was deleted. The saved text is kept.', warn: true },
};

const verdictNames: Record<string, string> = {
  supported: 'supported', unsupported: 'unsupported', conflicting: 'conflicting',
  insufficient_evidence: 'insufficient evidence', computed: 'computed', unverified: 'unverified',
};

/** Pages for display: the passage's current pages, else the page it was saved on. */
export function notePages(n: Note) {
  return n.page_range ? pageLabel(n.page_range) : n.page_number ? `p. ${n.page_number}` : null;
}

function Comment({ note, onChange }: { note: Note; onChange: (n: Note) => void }) {
  const [draft, setDraft] = useState<string | null>(null), [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try { onChange(await updateNote(note.id, { comment: draft?.trim() || null })); setDraft(null); }
    catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  }
  if (draft === null) return <>
    {note.comment && <p className="text-sm leading-6 whitespace-pre-wrap break-words">{note.comment}</p>}
    <Button variant="ghost" size="xs" className="-ml-2 self-start" onClick={() => setDraft(note.comment ?? '')}>
      <Pencil data-icon="inline-start" />{note.comment ? 'Edit note' : 'Add a note'}
    </Button>
  </>;
  return (
    <div className="flex flex-col gap-2">
      <Textarea aria-label="Your note" value={draft} onChange={e => setDraft(e.target.value)} maxLength={20000} rows={3} autoFocus />
      <div className="flex gap-2">
        <Button size="xs" disabled={saving} onClick={() => void save()}>{saving && <Spinner data-icon="inline-start" />}Save</Button>
        <Button size="xs" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
      </div>
    </div>
  );
}

function SavedAnswerBody({ note }: { note: Note }) {
  const answer = note.answer!, report = answer.verification;
  const counts = report ? Object.entries(report.summary ?? {}).filter(([, n]) => n).map(([s, n]) => `${n} ${verdictNames[s] ?? s}`) : [];
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">{answer.question || 'Saved answer'}</p>
      <div className="max-h-64 overflow-auto"><AnswerMarkdown text={answer.content} /></div>
      <p className="text-xs text-muted-foreground">
        {[plural(answer.sources.length, 'source'), report ? `Checked: ${counts.join(', ') || 'no checkable claims'}` : 'Citations not checked'].join(' · ')}
      </p>
    </div>
  );
}

/** One notebook item. `onOpen` goes to its place in the document; selection is for export. */
export function NoteCard({ note, onOpen, onDelete, onChange, selected, onSelect, showDocument = true }: {
  note: Note; onOpen?: (n: Note) => void; onDelete: (n: Note) => void; onChange: (n: Note) => void;
  selected?: boolean; onSelect?: (on: boolean) => void; showDocument?: boolean;
}) {
  const kind = kinds[note.kind], status = note.source_status ? statusNotes[note.source_status] : undefined;
  const pages = notePages(note), canOpen = !!onOpen && !!note.document_id && note.source_status !== 'missing' && note.kind !== 'answer';
  return (
    <article className={cn('flex gap-3 rounded-xl bg-muted p-3.5 ring-1 ring-foreground/10', selected && 'ring-2 ring-ring')}>
      {onSelect && (
        <Checkbox checked={selected} onCheckedChange={v => onSelect(v === true)} className="mt-0.5"
          aria-label={`Select ${kind.label.toLowerCase()}${note.document_name ? ` from ${note.document_name}` : ''}`} />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <kind.icon aria-hidden="true" className="size-3.5 text-highlight" />
          <span className="font-medium text-foreground/80">{kind.label}</span>
          {showDocument && note.document_name && <span className="min-w-0 truncate">{note.document_name}</span>}
          {pages && <span>{pages}</span>}
          <span className="ml-auto shrink-0">{timeAgo(note.created_at)}</span>
        </header>
        {note.kind === 'answer' && note.answer ? <SavedAnswerBody note={note} />
          : note.text && <blockquote className="border-l-2 border-highlight/60 pl-3 text-sm leading-6 whitespace-pre-wrap break-words">{note.text}</blockquote>}
        {status && <p className={cn('text-xs', status.warn ? 'text-warning' : 'text-muted-foreground')}>{status.text}</p>}
        <Comment note={note} onChange={onChange} />
        <div className="-ml-2 flex flex-wrap gap-1">
          {canOpen && <Button variant="ghost" size="xs" onClick={() => onOpen!(note)}><BookOpen data-icon="inline-start" />{pages ? `Open ${pages}` : 'Open document'}</Button>}
          {note.source_url && (
            <Button asChild variant="ghost" size="xs">
              <a href={note.source_url} target="_blank" rel="noreferrer noopener"><ExternalLink data-icon="inline-start" />Original</a>
            </Button>
          )}
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onDelete(note)} aria-label={`Delete ${kind.label.toLowerCase()}`}>
            <Trash2 data-icon="inline-start" />Delete
          </Button>
        </div>
      </div>
    </article>
  );
}
