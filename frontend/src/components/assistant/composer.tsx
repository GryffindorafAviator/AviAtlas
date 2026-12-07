import { useEffect, useRef, type FormEvent } from 'react';
import { ArrowUp, CircleAlert, Quote, Square, X } from 'lucide-react';
import type { AnswerMode, Selection } from '@/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/** Grounded answers use only your documents; open answers may add model knowledge, labelled separately. */
export function ModeToggle({ mode, onMode, compact = false }: { mode: AnswerMode; onMode: (mode: AnswerMode) => void; compact?: boolean }) {
  return (
    <ToggleGroup type="single" size="sm" value={mode} onValueChange={v => v && onMode(v as AnswerMode)} aria-label="Answer mode" className="flex-wrap gap-0.5">
      <ToggleGroupItem value="grounded" className="h-7 px-2.5 text-xs">Documents only</ToggleGroupItem>
      <ToggleGroupItem value="open" aria-label="Allow model knowledge" title="Allow model knowledge" className="h-7 px-2.5 text-xs">{compact ? '+ Model knowledge' : 'Allow model knowledge'}</ToggleGroupItem>
      {!compact && (
        <ToggleGroupItem value="research" disabled className="hidden h-7 gap-1 px-2.5 text-xs @lg:inline-flex">
          Research<Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">Soon</Badge>
        </ToggleGroupItem>
      )}
    </ToggleGroup>
  );
}

export function Composer({ question, onQuestion, onSubmit, onStop, asking, disabledNotice, error, selection, onClearSelection, mode, onMode, placeholder, compact = false }: {
  question: string; onQuestion: (q: string) => void; onSubmit: () => void; onStop: () => void; asking: boolean;
  disabledNotice?: string; error?: string; selection?: Selection | null; onClearSelection?: () => void;
  mode: AnswerMode; onMode: (mode: AnswerMode) => void; placeholder: string; compact?: boolean;
}) {
  const disabled = !!disabledNotice;
  const box = useRef<HTMLTextAreaElement>(null);
  // Grow with the text up to a limit, then scroll.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [question]);
  // A passage attached from the page is ready to ask about.
  useEffect(() => { if (selection && !disabled) box.current?.focus({ preventScroll: true }); }, [selection]);
  function submit(event: FormEvent) { event.preventDefault(); onSubmit(); }
  return (
    <form onSubmit={submit} className="@container flex flex-col gap-2">
      {disabledNotice && <p className="text-xs text-muted-foreground">{disabledNotice}</p>}
      {error && <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive"><CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />{error}</p>}
      <div className="rounded-xl border border-input bg-card shadow-xs transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
        {selection && (
          <div className="m-2 mb-0 flex items-start gap-2 rounded-lg bg-accent/70 px-2.5 py-2">
            <Quote aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-highlight" />
            <div className="min-w-0 flex-1">
              <span className="text-xs font-medium text-accent-foreground">Selected text{selection.page_number ? ` · p. ${selection.page_number}` : ''}</span>
              <p className="max-h-16 overflow-auto text-xs leading-5 break-words text-foreground/80">{selection.text}</p>
            </div>
            {!question && <Button type="button" variant="ghost" size="xs" onClick={() => onQuestion('Explain this passage.')}>Explain this</Button>}
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove selected text" onClick={onClearSelection}><X /></Button>
          </div>
        )}
        <label className="sr-only" htmlFor="question">Question</label>
        <textarea ref={box} id="question" rows={compact ? 2 : 3} value={question} disabled={asking || disabled}
          onChange={e => onQuestion(e.target.value)} placeholder={placeholder}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); onSubmit(); } }}
          className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-sm leading-6 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60" />
        <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
          <ModeToggle mode={mode} onMode={onMode} compact={compact} />
          <span className="ml-auto hidden text-[11px] text-muted-foreground @md:inline">Enter to send · Shift+Enter for a new line</span>
          {asking
            ? <Button type="button" size="sm" variant="secondary" onClick={onStop} className="ml-auto @md:ml-0"><Square data-icon="inline-start" />Stop</Button>
            : <Button type="submit" size="sm" disabled={!question.trim() || disabled} className="ml-auto @md:ml-0"><ArrowUp data-icon="inline-start" />Send</Button>}
        </div>
      </div>
      <p className="text-center text-[11px] text-muted-foreground">
        {mode === 'open' ? 'Model-supplied content is not from your documents and is labelled separately.' : 'AI answers can be wrong. Check them against the sources.'}
      </p>
    </form>
  );
}
