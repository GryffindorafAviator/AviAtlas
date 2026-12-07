import { MoreHorizontal, Plus } from 'lucide-react';
import type { Collection, Conversation } from '@/api';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { plural, timeAgo } from '@/lib/format';
import { cn } from 'cn';
import { ConversationMenu, conversationTitle } from './conversation-menu';

/** Where a conversation searches, in words. */
export function scopeLabel(c: Pick<Conversation, 'document_ids' | 'collection_id'>, names: Map<string, string>, collections: Collection[]) {
  if (c.document_ids?.length === 1) return names.get(c.document_ids[0]) ?? '1 document';
  if (c.document_ids?.length) return plural(c.document_ids.length, 'document');
  if (c.collection_id) return collections.find(x => x.collection_id === c.collection_id)?.name ?? 'A collection';
  return 'Entire library';
}

export function ConversationHistory({ conversations, activeId, busy, names, collections, onOpen, onNew, onRename, onDelete }: {
  conversations: Conversation[] | null; activeId: string | null; busy: boolean; names: Map<string, string>; collections: Collection[];
  onOpen: (id: string) => void; onNew: () => void; onRename: (id: string, title: string) => Promise<unknown>; onDelete: (id: string) => Promise<unknown>;
}) {
  return (
    <nav aria-label="Conversations" className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 p-3">
        <Button variant="outline" className="w-full justify-start" disabled={busy || !activeId} onClick={onNew}><Plus data-icon="inline-start" />New conversation</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {conversations === null ? <div className="flex flex-col gap-2 px-1">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-11" />)}</div>
          : !conversations.length ? <p className="px-2 py-4 text-sm text-muted-foreground">Your conversations will appear here.</p>
          : <ul className="flex flex-col gap-0.5">
            {conversations.map(c => {
              const active = c.conversation_id === activeId;
              return (
                <li key={c.conversation_id} className={cn('group relative flex items-center rounded-md hover:bg-foreground/5', active && 'bg-accent hover:bg-accent')}>
                  <button type="button" disabled={busy} onClick={() => onOpen(c.conversation_id)} aria-current={active ? 'page' : undefined}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md py-2 pr-8 pl-2.5 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed">
                    <span className={cn('truncate text-sm', active && 'font-medium text-accent-foreground')}>{conversationTitle(c)}</span>
                    <span className="truncate text-xs text-muted-foreground">{timeAgo(c.updated_at)} · {scopeLabel(c, names, collections)}</span>
                  </button>
                  <div className={cn('absolute right-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100', active && 'opacity-100')}>
                    <ConversationMenu conversation={c} disabled={busy}
                      trigger={<Button variant="ghost" size="icon-xs" aria-label={`Actions for ${conversationTitle(c)}`}><MoreHorizontal /></Button>}
                      onRename={title => onRename(c.conversation_id, title)} onDelete={() => onDelete(c.conversation_id)} />
                  </div>
                </li>
              );
            })}
          </ul>}
      </div>
    </nav>
  );
}
