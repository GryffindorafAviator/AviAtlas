import { useEffect, useRef, type ReactNode } from 'react';
import { MessagesSquare } from 'lucide-react';
import type { Message } from '@/api';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { AnswerTurn, QuestionTurn, type SourceActions } from './message-turns';

/** Questions and answers in order, a welcome when empty, and a progress line while the first event is pending. */
export function MessageThread({ messages, loading, asking, conversationId, fallbackName, actions, welcome, suggestions, disabled, onSuggestion }: {
  messages: Message[]; loading: boolean; asking: boolean; conversationId: string | null; fallbackName?: string; actions: SourceActions;
  welcome: { title: string; description: ReactNode }; suggestions: string[]; disabled: boolean; onSuggestion: (q: string) => void;
}) {
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { bottom.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); }, [messages, asking]);
  if (loading) return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading conversation">
      <Skeleton className="ml-auto h-9 w-2/3 rounded-xl" /><Skeleton className="h-24 rounded-xl" />
    </div>
  );
  if (!messages.length && !asking) return (
    <Empty className="border-0 p-4">
      <EmptyHeader>
        <EmptyMedia variant="icon"><MessagesSquare /></EmptyMedia>
        <EmptyTitle>{welcome.title}</EmptyTitle>
        <EmptyDescription>{welcome.description}</EmptyDescription>
      </EmptyHeader>
      {!!suggestions.length && (
        <EmptyContent className="w-full max-w-md">
          {suggestions.map(q => (
            <Button key={q} variant="outline" disabled={disabled} onClick={() => onSuggestion(q)} className="h-auto w-full justify-start py-2 text-left whitespace-normal">{q}</Button>
          ))}
        </EmptyContent>
      )}
    </Empty>
  );
  return (
    <div className="flex flex-col gap-6" aria-live="polite">
      {messages.map((m, i) => m.role === 'user'
        ? <QuestionTurn key={m.message_id} message={m} />
        : <AnswerTurn key={m.message_id} message={m} question={messages[i - 1]} fallbackName={fallbackName} conversationId={conversationId} actions={actions} />)}
      {asking && !messages.some(m => m.status === 'streaming') && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Searching documents and writing the answer…</p>
      )}
      <div ref={bottom} />
    </div>
  );
}
