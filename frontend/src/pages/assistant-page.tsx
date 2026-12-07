import { useEffect, useRef, useState } from 'react';
import { BookOpen, History } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { request, sourcePage, type AnswerMode, type Scope, type Source } from '@/api';
import { Composer } from '@/components/assistant/composer';
import { ConversationHistory, scopeLabel } from '@/components/assistant/conversation-history';
import { ConversationMenu, conversationTitle } from '@/components/assistant/conversation-menu';
import { MessageThread } from '@/components/assistant/message-thread';
import { SearchPreview, arrival } from '@/components/search/search-result';
import { SearchScopePicker, type SearchScope } from '@/components/search/search-scope';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useChat, useConversationList } from '@/hooks/use-chat';
import { useCollections } from '@/hooks/use-collections';
import { useDocumentNames } from '@/hooks/use-document-names';
import { useTitle } from '@/hooks/use-title';
import { sourceHref } from '@/lib/nav';
import { useShowScores } from '@/lib/preferences';

/** Number of documents in a library or collection scope, or null while unknown (chosen documents aren't counted). */
function useScopeTotal(scope: SearchScope) {
  const [total, setTotal] = useState<number | null>(null);
  const collectionId = scope.collectionId ?? '', chosen = !!scope.documentIds?.length;
  useEffect(() => {
    if (chosen) { setTotal(null); return; }
    let active = true;
    setTotal(null);
    request<{ total: number }>(`/documents?limit=1&offset=0${collectionId ? `&collection_id=${collectionId}` : ''}`)
      .then(data => { if (active) setTotal(data.total); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [collectionId, chosen]);
  return total;
}

const toApiScope = (s: SearchScope): Scope => s.documentIds?.length ? { document_ids: s.documentIds } : s.collectionId ? { collection_id: s.collectionId } : {};

/**
 * The Assistant workspace. The URL holds the open conversation (`conversation`) or, for a new one, its scope
 * (`collection` or `documents`). A question in `q` with `send=1` (from Home or ⌘K) is sent once, then removed.
 */
export function AssistantPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const conversationParam = params.get('conversation');
  const draftScope: SearchScope = params.get('documents') ? { documentIds: params.get('documents')!.split(',').filter(Boolean) }
    : params.get('collection') ? { collectionId: params.get('collection')! } : {};
  const [arrivalQuestion] = useState(() => ({ question: params.get('q') ?? '', send: params.get('send') === '1' }));

  const { collections } = useCollections();
  const names = useDocumentNames();
  const showScores = useShowScores();
  const list = useConversationList();
  // The conversation this page just created: the URL catches up with it, and must not reload it mid-stream.
  const created = useRef<string | null>(null);
  const chat = useChat({
    onCreated: c => { created.current = c.conversation_id; list.add(c); setParams({ conversation: c.conversation_id }, { replace: true }); },
    onSettled: () => void list.reload(),
  });
  const [question, setQuestion] = useState(arrivalQuestion.question), [mode, setMode] = useState<AnswerMode>('grounded');
  const [preview, setPreview] = useState<Source | null>(null), [historyOpen, setHistoryOpen] = useState(false);
  const total = useScopeTotal(draftScope);
  const autoAsked = useRef(false);

  // Follow the URL: open the conversation it names, or start a new one.
  useEffect(() => {
    if (conversationParam === chat.conversationId || (conversationParam && conversationParam === created.current)) return;
    void chat.open(conversationParam);
  }, [conversationParam]);
  // A question handed over from elsewhere is removed from the URL, then sent once in a new conversation.
  // Sending waits for the list (a promise), so it starts after React's development double-mount, which would abort it.
  useEffect(() => {
    const handover = arrivalQuestion.send && !!arrivalQuestion.question.trim() && !conversationParam;
    if (params.has('q') || params.has('send')) {
      const next = new URLSearchParams(params); next.delete('q'); next.delete('send');
      setParams(next, { replace: true });
    }
    void list.reload().then(() => {
      if (!handover || autoAsked.current) return;
      autoAsked.current = true;
      void chat.ask({ question: arrivalQuestion.question, mode, scope: toApiScope(draftScope) }, () => setQuestion(''));
    });
  }, []);

  const active = list.conversations?.find(c => c.conversation_id === chat.conversationId) ?? null;
  const scopeName = active ? scopeLabel(active, names, collections)
    : draftScope.documentIds?.length ? scopeLabel({ document_ids: draftScope.documentIds, collection_id: null }, names, collections)
    : draftScope.collectionId ? scopeLabel({ document_ids: null, collection_id: draftScope.collectionId }, names, collections) : 'your library';
  const quotedScope = active || draftScope.documentIds?.length || draftScope.collectionId ? `“${scopeName}”` : scopeName;
  const disabledNotice = !chat.conversationId && total === 0 ? 'There are no documents in this scope yet. Upload one in the Library.' : undefined;
  useTitle(active ? `${active.title || 'Untitled conversation'} · Assistant` : 'Assistant');
  const singleDocument = active?.document_ids?.length === 1 ? active.document_ids[0] : null;

  function openConversation(id: string | null) {
    setHistoryOpen(false);
    if (id) setParams({ conversation: id });
    else setParams(active ? (active.document_ids?.length ? { documents: active.document_ids.join(',') } : active.collection_id ? { collection: active.collection_id } : {}) : params);
    if (!id) void chat.open(null);
  }
  async function remove(id: string) {
    await list.remove(id);
    if (id === chat.conversationId) openConversation(null);
  }
  function submit() {
    if (disabledNotice) return;
    void chat.ask({ question, mode, scope: active ? toApiScope({ documentIds: active.document_ids ?? undefined, collectionId: active.collection_id ?? undefined }) : toApiScope(draftScope) }, () => setQuestion(''));
  }
  const openSource = (source: Source, page = sourcePage(source)) => {
    const href = sourceHref(source, page);
    if (href) navigate(href, { state: arrival(source) });
  };

  const history = (
    <ConversationHistory conversations={list.conversations} activeId={chat.conversationId} busy={chat.asking} names={names} collections={collections}
      onOpen={id => openConversation(id)} onNew={() => openConversation(null)} onRename={list.rename} onDelete={remove} />
  );

  return (
    <div className="flex h-[calc(100svh-var(--header-height))] min-h-0">
      <aside className="hidden w-64 shrink-0 border-r bg-sidebar @4xl:block">{history}</aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1.5 md:px-4">
          <Button variant="ghost" size="icon-sm" aria-label="Conversation history" className="@4xl:hidden" onClick={() => setHistoryOpen(true)}><History /></Button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{active ? conversationTitle(active) : 'New conversation'}</h1>
          {active
            ? <>
              <Badge variant="secondary" className="hidden max-w-56 font-normal @2xl:inline-flex"><span className="truncate">{scopeName}</span></Badge>
              {singleDocument && <Button asChild variant="ghost" size="sm"><Link to={`/reader/${singleDocument}?conversation=${active.conversation_id}`} aria-label="Open in Reader"><BookOpen data-icon="inline-start" /><span className="hidden @2xl:inline">Open in Reader</span></Link></Button>}
              <ConversationMenu conversation={active} disabled={chat.asking} onRename={t => list.rename(active.conversation_id, t)} onDelete={() => remove(active.conversation_id)} />
            </>
            : <SearchScopePicker collections={collections} scope={draftScope} onChange={s => setParams(s.documentIds?.length ? { documents: s.documentIds.join(',') } : s.collectionId ? { collection: s.collectionId } : {})} />}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6">
            <MessageThread messages={chat.messages} loading={chat.loading} asking={chat.asking} conversationId={chat.conversationId}
              actions={{ onOpenSource: openSource, onPreviewSource: setPreview, canOpen: true }}
              welcome={{ title: `Ask ${quotedScope}`, description: 'Answers come from your documents and cite the passages they use. Follow up to go deeper.' }}
              suggestions={['Which themes do these documents share?', 'Which documents mention the same concepts?']}
              disabled={!!disabledNotice} onSuggestion={setQuestion} />
          </div>
        </div>
        <div className="shrink-0 px-4 pb-4">
          <div className="mx-auto w-full max-w-3xl">
            <Composer question={question} onQuestion={setQuestion} onSubmit={submit} onStop={chat.stop} asking={chat.asking}
              disabledNotice={disabledNotice} error={chat.error || list.error} mode={mode} onMode={setMode}
              placeholder={chat.messages.length ? 'Ask a follow-up…' : `What would you like to know from ${quotedScope}?`} />
          </div>
        </div>
      </div>
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="left" className="w-72 gap-0 p-0 pt-10">
          <SheetHeader className="sr-only"><SheetTitle>Conversation history</SheetTitle><SheetDescription>Open or start a conversation</SheetDescription></SheetHeader>
          {history}
        </SheetContent>
      </Sheet>
      <SearchPreview hit={preview} showScores={showScores} onClose={() => setPreview(null)} />
    </div>
  );
}
