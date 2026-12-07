import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import type { AnswerMode, Scope, Selection, Source } from './api';
import { Composer } from '@/components/assistant/composer';
import { ConversationMenu, conversationTitle } from '@/components/assistant/conversation-menu';
import { MessageThread } from '@/components/assistant/message-thread';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useChat, useConversationList } from '@/hooks/use-chat';

const NEW = '__new__';

type Props = {
  scope: Scope;
  /** Shown beside the conversation picker, e.g. a document that is reprocessing. */
  status?: ReactNode;
  disabledNotice?: string;
  placeholder: string;
  suggestions: string[];
  fallbackName?: string;
  selection?: Selection | null;
  onClearSelection?: () => void;
  onOpenSource: (source: Source, page?: number) => void;
  canOpen?: boolean;
  /** Open this conversation instead of the latest one in scope, when it exists. */
  initialConversationId?: string;
};

/** Ask panel for one scope (the Reader's document): conversations in that scope, the thread, and the composer. */
export function Assistant({ scope, status, disabledNotice, placeholder, suggestions, fallbackName, selection, onClearSelection, onOpenSource, canOpen = true, initialConversationId }: Props) {
  const list = useConversationList(scope);
  const chat = useChat({ onCreated: list.add, onSettled: () => void list.reload() });
  const [question, setQuestion] = useState(''), [mode, setMode] = useState<AnswerMode>('grounded');
  const opened = useRef(false);
  const disabled = !!disabledNotice;

  useEffect(() => {
    list.reload().then(items => {
      if (!items || opened.current) return;
      opened.current = true;
      const preferred = items.find(c => c.conversation_id === initialConversationId) ?? items[0];
      void chat.open(preferred?.conversation_id ?? null);
    });
  }, [JSON.stringify(scope)]);

  function submit() {
    if (disabled) return;
    const quoted = selection ?? undefined;
    void chat.ask({ question, mode, selection: quoted, scope }, () => { setQuestion(''); if (quoted) onClearSelection?.(); });
  }
  const active = list.conversations?.find(c => c.conversation_id === chat.conversationId) ?? null;
  const conversations = list.conversations ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <Select value={chat.conversationId ?? NEW} disabled={chat.asking} onValueChange={v => void chat.open(v === NEW ? null : v)}>
          <SelectTrigger size="sm" aria-label="Conversation" className="min-w-0 flex-1 border-transparent bg-transparent shadow-none hover:bg-foreground/5">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {!chat.conversationId && <SelectItem value={NEW}>New conversation</SelectItem>}
              {conversations.map(c => <SelectItem key={c.conversation_id} value={c.conversation_id}>{conversationTitle(c)}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
        {status}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="New conversation" disabled={chat.asking || !chat.conversationId} onClick={() => void chat.open(null)}><Plus /></Button>
          </TooltipTrigger>
          <TooltipContent>New conversation</TooltipContent>
        </Tooltip>
        {active && (
          <ConversationMenu conversation={active} disabled={chat.asking}
            onRename={title => list.rename(active.conversation_id, title)}
            onDelete={async () => {
              await list.remove(active.conversation_id);
              const next = conversations.find(c => c.conversation_id !== active.conversation_id);
              void chat.open(next?.conversation_id ?? null);
            }} />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        <MessageThread messages={chat.messages} loading={chat.loading} asking={chat.asking} conversationId={chat.conversationId}
          fallbackName={fallbackName} actions={{ onOpenSource, canOpen }}
          welcome={{ title: 'Ask about what you’re reading', description: 'Ask about concepts, methods, or details, then follow up. Answers cite the passages they come from.' }}
          suggestions={suggestions} disabled={disabled} onSuggestion={setQuestion} />
      </div>
      <div className="shrink-0 border-t bg-card p-3">
        <Composer compact question={question} onQuestion={setQuestion} onSubmit={submit} onStop={chat.stop} asking={chat.asking}
          disabledNotice={disabledNotice} error={chat.error || list.error} selection={selection} onClearSelection={onClearSelection}
          mode={mode} onMode={setMode} placeholder={chat.messages.length ? 'Ask a follow-up…' : placeholder} />
      </div>
    </div>
  );
}
