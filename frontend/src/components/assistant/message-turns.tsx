import { useState } from 'react';
import { BookmarkCheck, BookmarkPlus, BookOpen, ChevronRight, CircleAlert, Sparkles, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { createNote, splitSegments, sourcePage, type Message, type Segment, type Source } from '@/api';
import { ScoreBadges } from '@/ScoreBadges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { plural } from '@/lib/format';
import { useShowScores } from '@/lib/preferences';
import { AnswerMarkdown } from './answer-markdown';
import { LocalChecks, VerificationPanel } from './verification';

export type SourceActions = {
  /** Go to the source: jump within the Reader, or open the Reader. */
  onOpenSource: (source: Source, page?: number) => void;
  /** Show the source without leaving (citation markers use this when given). */
  onPreviewSource?: (source: Source) => void;
  canOpen: boolean;
};

function segmentsOf(m: Message): Segment[] {
  if (m.status === 'streaming') return splitSegments(m.content, m.mode ?? 'grounded');
  if (m.segments?.length) return m.segments;
  return m.content ? splitSegments(m.content, m.mode ?? 'grounded') : [];
}

export function QuestionTurn({ message }: { message: Message }) {
  return (
    <div className="flex flex-col items-end gap-1.5">
      {message.selection && (
        <blockquote className="max-h-28 max-w-[85%] overflow-auto border-r-2 border-highlight/60 pr-3 text-right text-xs leading-5 whitespace-pre-wrap text-muted-foreground">
          {message.selection.text}
        </blockquote>
      )}
      <div className="max-w-[85%] rounded-xl rounded-br-sm bg-accent px-3.5 py-2 text-sm leading-6 whitespace-pre-wrap break-words text-accent-foreground">{message.content}</div>
    </div>
  );
}

function SourceItem({ source, index, fallbackName, actions }: { source: Source; index: number; fallbackName?: string; actions: SourceActions }) {
  const page = sourcePage(source), showScores = useShowScores(), n = source.citation ?? index + 1;
  return (
    <details id={`source-${n}`} className="group rounded-lg bg-muted/60 ring-1 ring-foreground/5 open:bg-muted">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <span className="citation">{n}</span>
        <span className="min-w-0 flex-1 truncate text-foreground/90">{source.document_name || fallbackName || 'Document'}</span>
        <span className="shrink-0 text-muted-foreground">{page ? `p. ${page}` : 'No page'}</span>
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>
      <div className="flex flex-col gap-2 px-2.5 pb-2.5">
        {source.section_title && <p className="text-xs text-muted-foreground">§ {source.section_title}</p>}
        {source.source_status === 'relocated' && <p className="text-xs text-muted-foreground">The document was reprocessed; the location was updated.</p>}
        {source.source_status === 'outdated' && <p className="text-xs text-warning">The document changed after this answer; this text may no longer be at this location.</p>}
        <p className="max-h-56 overflow-auto text-xs leading-5 whitespace-pre-wrap break-words">{source.content}</p>
        {showScores && <ScoreBadges source={source} />}
        <div className="-ml-2 flex flex-wrap gap-1">
          {page ? <Button variant="ghost" size="xs" disabled={!actions.canOpen} onClick={() => actions.onOpenSource(source, page)}><BookOpen data-icon="inline-start" />Open page {page}</Button>
            : !!source.block_ids?.length && <Button variant="ghost" size="xs" disabled={!actions.canOpen} onClick={() => actions.onOpenSource(source)}><BookOpen data-icon="inline-start" />Show in document</Button>}
        </div>
      </div>
    </details>
  );
}

/** Keep a copy of the answer, its sources and its latest citation check in the Notebook. */
function SaveAnswer({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  async function save() {
    setState('saving');
    try { await createNote({ kind: 'answer', conversation_id: conversationId, message_id: messageId }); setState('saved'); }
    catch (e) { toast.error((e as Error).message); setState('idle'); }
  }
  if (state === 'saved') return (
    <Button asChild variant="ghost" size="xs" className="-ml-2 self-start"><Link to="/notebook?kind=answer"><BookmarkCheck data-icon="inline-start" />Saved · Open Notebook</Link></Button>
  );
  return (
    <Button variant="ghost" size="xs" className="-ml-2 self-start" disabled={state === 'saving'} onClick={() => void save()}>
      {state === 'saving' ? <Spinner data-icon="inline-start" /> : <BookmarkPlus data-icon="inline-start" />}Save to Notebook
    </Button>
  );
}

const segmentLabel: Record<string, string> = { model: 'From the model · not from your documents, verify independently', unlabeled: 'Source not labelled' };

/** One answer: labelled segments, citations, notices, sources, automatic checks, and the citation check. */
export function AnswerTurn({ message: m, question, fallbackName, conversationId, actions }: {
  message: Message; question?: Message; fallbackName?: string; conversationId: string | null; actions: SourceActions;
}) {
  const sources = m.sources ?? [];
  const byCitation = new Map(sources.map((s, i) => [s.citation ?? i + 1, s]));
  const rewritten = m.search_query && question && !m.search_query.startsWith(question.content);
  function cite(n: number) {
    const source = byCitation.get(n);
    if (!source) return;
    if (actions.onPreviewSource) actions.onPreviewSource(source);
    else if (actions.canOpen) actions.onOpenSource(source, sourcePage(source));
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Sparkles aria-hidden="true" className="size-3.5 text-highlight" />
        <span className="font-medium text-foreground/80">AviAtlas</span>
        {m.mode === 'open' && <Badge variant="outline" className="font-normal">Model knowledge allowed</Badge>}
        {rewritten && <span className="min-w-0 truncate">Searched: {m.search_query}</span>}
      </div>
      {m.status === 'streaming' && !m.content && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{m.search_query ? 'Writing the answer…' : 'Searching documents…'}</p>
      )}
      {segmentsOf(m).map((s, i) => s.source_type === 'library'
        ? <AnswerMarkdown key={i} text={s.text} onCite={cite} />
        : (
          <section key={i} className={`segment-${s.source_type} flex flex-col gap-1.5 rounded-lg border border-dashed border-warning/50 bg-warning/5 px-3 py-2`}>
            <div className="flex items-center gap-1.5 text-xs text-warning"><TriangleAlert aria-hidden="true" className="size-3.5" />{segmentLabel[s.source_type]}</div>
            <AnswerMarkdown text={s.text} onCite={cite} />
          </section>
        ))}
      {!!m.invalid_citations?.length && (
        <p className="flex items-start gap-1.5 text-xs text-destructive"><CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />The answer cites sources that do not exist: {m.invalid_citations.map(n => `[${n}]`).join(' ')}</p>
      )}
      {m.status !== 'streaming' && <LocalChecks checks={m.checks ?? []} />}
      {m.status === 'stopped' && <p className="text-xs text-muted-foreground">Stopped.</p>}
      {m.status === 'failed' && <p className="text-sm text-destructive">Answer failed: {m.error || 'Try again.'}</p>}
      {!!m.skipped_document_ids?.length && <p className="text-xs text-muted-foreground">Skipped {plural(m.skipped_document_ids.length, 'document')} still processing.</p>}
      {!!m.removed_source_count && <p className="text-xs text-muted-foreground">{plural(m.removed_source_count, 'source')} came from deleted documents.</p>}
      {!!sources.length && (
        <section aria-label="Sources" className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">Sources · {sources.length}</p>
          {sources.map((s, i) => <SourceItem key={`${s.chunk_id}-${i}`} source={s} index={i} fallbackName={fallbackName} actions={actions} />)}
        </section>
      )}
      {conversationId && ['complete', 'stopped'].includes(m.status) && !!m.content && (
        <SaveAnswer conversationId={conversationId} messageId={m.message_id} />
      )}
      {conversationId && ['complete', 'stopped'].includes(m.status) && !!m.content && !!sources.length && (
        <VerificationPanel key={m.message_id} conversationId={conversationId} message={m} onOpenSource={actions.onOpenSource} canOpen={actions.canOpen} />
      )}
    </div>
  );
}
