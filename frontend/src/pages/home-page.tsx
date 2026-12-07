import { useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { BookOpen, FileText, FolderPlus, Folders, MessagesSquare, RotateCw, Send } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ApiError, formatNames, request, type Conversation, type Doc } from '@/api';
import { CollectionNameDialog } from '@/components/documents/collection-name-dialog';
import { StatusBadge } from '@/components/documents/status-badge';
import { UploadButton } from '@/components/documents/upload-button';
import { PageHeader } from '@/components/shared/page-header';
import { ScopeSelect } from '@/components/shared/scope-select';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useCollections } from '@/hooks/use-collections';
import { useDocuments } from '@/hooks/use-documents';
import { plural, timeAgo } from '@/lib/format';
import { readerHref } from '@/lib/nav';
import { forgetReading, readingHistory, type ReadingEntry } from '@/lib/reading';
import { useTitle } from '@/hooks/use-title';

const CONTINUE_LIMIT = 4, RECENT_LIMIT = 5, CONVERSATION_LIMIT = 6;
const noop = () => undefined;
const docName = (doc: Pick<Doc, 'title' | 'filename'>) => doc.title || doc.filename;

/** ui-design.md §5.1. Every section shows real data or says plainly that there is none yet. */
export function HomePage() {
  useTitle('Home');
  const { docs, total, loading, error, refresh, restart } = useDocuments('', 0, noop);
  const { collections, reload: reloadCollections } = useCollections();
  const conversations = useRecentConversations();
  const names = useMemo(() => new Map(docs.map(d => [d.document_id, docName(d)])), [docs]);
  const empty = !loading && !error && total === 0;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Home"
        description={loading ? ' ' : [plural(total, 'document'), plural(collections.length, 'collection')].join(' · ')}
        actions={<>
          <CollectionNameDialog onSaved={c => { void reloadCollections(); toast.success(`Created “${c.name}”`); }}
            trigger={<Button variant="outline"><FolderPlus data-icon="inline-start" />New collection</Button>} />
          <UploadButton onUploaded={() => { restart(); void reloadCollections(); }} />
        </>} />

      {error && (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t reach the AviAtlas server</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
          <AlertAction><Button size="sm" variant="outline" onClick={() => void refresh().catch(noop)}><RotateCw data-icon="inline-start" />Try again</Button></AlertAction>
        </Alert>
      )}

      <AskPanel disabled={empty} collections={collections} />

      {empty ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BookOpen /></EmptyMedia>
            <EmptyTitle>Start your library</EmptyTitle>
            <EmptyDescription>Upload a PDF, DOCX, Markdown, or text file. AviAtlas indexes it so you can read it, search it, and ask questions with cited answers.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><UploadButton onUploaded={() => { restart(); void reloadCollections(); }} /></EmptyContent>
        </Empty>
      ) : (
        <div className="grid items-start gap-6 @5xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="flex min-w-0 flex-col gap-6">
            <ContinueReading known={docs} ready={!loading || !!docs.length} />
            <RecentlyAdded docs={docs.slice(0, RECENT_LIMIT)} loading={loading && !docs.length} />
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <RecentConversations conversations={conversations} names={names} collections={collections} />
            <CollectionsCard collections={collections} />
          </div>
        </div>
      )}
    </div>
  );
}

function AskPanel({ disabled, collections }: { disabled: boolean; collections: ReturnType<typeof useCollections>['collections'] }) {
  const navigate = useNavigate();
  const [question, setQuestion] = useState(''), [collectionId, setCollectionId] = useState('');
  function submit(event?: React.FormEvent) {
    event?.preventDefault();
    const text = question.trim();
    if (!text || disabled) return;
    const params = new URLSearchParams({ q: text, send: '1' });
    if (collectionId) params.set('collection', collectionId);
    navigate(`/assistant?${params}`);
  }
  return (
    <section aria-labelledby="ask-heading" className="rounded-xl border border-primary/15 bg-accent/60 p-4 md:p-5">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="ask-heading" className="font-medium">Ask your library</h2>
          <p className="text-sm text-muted-foreground">Answers cite the passages they come from.</p>
        </div>
        <label htmlFor="home-question" className="sr-only">Question</label>
        <Textarea id="home-question" rows={2} value={question} disabled={disabled}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          placeholder={disabled ? 'Upload a document to start asking questions.' : 'What would you like to know? For example: how do these papers define attention?'}
          className="min-h-16 resize-none bg-card text-base md:text-sm" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ScopeSelect collections={collections} value={collectionId} onChange={setCollectionId} />
          <Button type="submit" disabled={disabled || !question.trim()}><Send data-icon="inline-start" />Ask</Button>
        </div>
      </form>
    </section>
  );
}

/** Recent documents from this browser's reading history, resolved against the server; deleted ones are dropped. */
function ContinueReading({ known, ready }: { known: Doc[]; ready: boolean }) {
  const [entries, setEntries] = useState<{ entry: ReadingEntry; doc: Doc }[] | null>(null);
  const knownKey = known.map(d => `${d.document_id}:${d.status}`).join();
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const history = readingHistory().slice(0, CONTINUE_LIMIT);
    Promise.all(history.map(async entry => {
      const listed = known.find(d => d.document_id === entry.documentId);
      if (listed) return { entry, doc: listed };
      try { return { entry, doc: await request<Doc>(`/documents/${entry.documentId}`) }; }
      catch (e) { return { entry, doc: null, deleted: e instanceof ApiError && e.status === 404 }; }
    })).then(results => {
      if (!active) return;
      // Forget only documents the server says are gone, never on a transient failure.
      const deleted = results.filter(r => 'deleted' in r && r.deleted).map(r => r.entry.documentId);
      if (deleted.length) forgetReading(deleted);
      setEntries(results.filter((r): r is { entry: ReadingEntry; doc: Doc } => !!r.doc));
    });
    return () => { active = false; };
  }, [knownKey, ready]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Continue reading</CardTitle>
        <CardDescription>Where you left off, saved in this browser.</CardDescription>
      </CardHeader>
      <CardContent>
        {entries === null ? <ListSkeleton rows={2} />
          : !entries.length ? <p className="text-sm text-muted-foreground">Documents you open appear here so you can pick up where you stopped.</p>
          : <ItemGroup className="gap-1">
            {entries.map(({ entry, doc }) => {
              const position = entry.page && entry.pages ? Math.round((entry.page / entry.pages) * 100) : null;
              return (
                <Item key={doc.document_id} asChild size="sm" className="-mx-3">
                  <Link to={readerHref(doc.document_id, entry.page)}>
                    <ItemMedia variant="icon"><BookOpen /></ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="w-full"><span className="truncate">{docName(doc)}</span></ItemTitle>
                      <ItemDescription>
                        {[entry.page && entry.pages ? `Page ${entry.page} of ${entry.pages}` : formatNames[doc.source_format ?? 'pdf'], `opened ${timeAgo(entry.openedAt)}`].join(' · ')}
                      </ItemDescription>
                      {position !== null && <Progress value={position} className="mt-1.5 h-1 bg-background" aria-label={`Page ${entry.page} of ${entry.pages}`} />}
                    </ItemContent>
                  </Link>
                </Item>
              );
            })}
          </ItemGroup>}
      </CardContent>
    </Card>
  );
}

function RecentlyAdded({ docs, loading }: { docs: Doc[]; loading: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recently added</CardTitle>
        <CardAction><Button variant="link" size="sm" asChild className="px-0"><Link to="/library">View library</Link></Button></CardAction>
      </CardHeader>
      <CardContent>
        {loading ? <ListSkeleton rows={3} /> : (
          <ItemGroup className="gap-1">
            {docs.map(doc => (
              <Item key={doc.document_id} asChild size="sm" className="-mx-3">
                <Link to={readerHref(doc.document_id)}>
                  <ItemMedia variant="icon"><FileText /></ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-full"><span className="truncate">{docName(doc)}</span></ItemTitle>
                    <ItemDescription>
                      {[formatNames[doc.source_format ?? 'pdf'], doc.page_count ? plural(doc.page_count, 'page') : null, new Date(doc.uploaded_at).toLocaleDateString(undefined, { dateStyle: 'medium' })].filter(Boolean).join(' · ')}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions><StatusBadge doc={doc} /></ItemActions>
                </Link>
              </Item>
            ))}
          </ItemGroup>
        )}
      </CardContent>
    </Card>
  );
}

function useRecentConversations() {
  const [items, setItems] = useState<Conversation[] | null>(null);
  useEffect(() => {
    let active = true;
    request<{ items: Conversation[] }>(`/conversations?limit=${CONVERSATION_LIMIT}`)
      .then(data => { if (active) setItems(data.items); })
      .catch(() => { if (active) setItems([]); });
    return () => { active = false; };
  }, []);
  return items;
}

/** Where a conversation lives: its document's Reader, or the Assistant for a collection or the library. */
function conversationTarget(c: Conversation, names: Map<string, string>, collections: { collection_id: string; name: string }[]) {
  if (c.document_ids?.length === 1) {
    const id = c.document_ids[0];
    return { href: `/reader/${id}?conversation=${c.conversation_id}`, scope: names.get(id) ?? '1 document' };
  }
  if (c.document_ids?.length) return { href: `/assistant?conversation=${c.conversation_id}`, scope: plural(c.document_ids.length, 'document') };
  const params = new URLSearchParams({ conversation: c.conversation_id });
  if (c.collection_id) params.set('collection', c.collection_id);
  const collection = collections.find(x => x.collection_id === c.collection_id);
  return { href: `/assistant?${params}`, scope: c.collection_id ? (collection?.name ?? 'A collection') : 'Library' };
}

function RecentConversations({ conversations, names, collections }: {
  conversations: Conversation[] | null; names: Map<string, string>; collections: { collection_id: string; name: string }[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent conversations</CardTitle>
        <CardAction><Button variant="link" size="sm" asChild className="px-0"><Link to="/assistant">Assistant</Link></Button></CardAction>
      </CardHeader>
      <CardContent>
        {conversations === null ? <ListSkeleton rows={3} />
          : !conversations.length ? <p className="text-sm text-muted-foreground">Questions you ask in the Assistant or Reader appear here.</p>
          : <ItemGroup className="gap-1">
            {conversations.map(c => {
              const target = conversationTarget(c, names, collections);
              const body = <>
                <ItemMedia variant="icon"><MessagesSquare /></ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="w-full"><span className="truncate">{c.title || 'Untitled conversation'}</span></ItemTitle>
                  <ItemDescription className="truncate">{timeAgo(c.updated_at)} · {target.scope}</ItemDescription>
                </ItemContent>
              </>;
              return target.href
                ? <Item key={c.conversation_id} asChild size="sm" className="-mx-3"><Link to={target.href}>{body}</Link></Item>
                : <Item key={c.conversation_id} size="sm" className="-mx-3">{body}</Item>;
            })}
          </ItemGroup>}
      </CardContent>
    </Card>
  );
}

function CollectionsCard({ collections }: { collections: { collection_id: string; name: string; document_count: number }[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Collections</CardTitle>
      </CardHeader>
      <CardContent>
        {!collections.length ? <p className="text-sm text-muted-foreground">Group related documents, then search or ask within a group.</p>
          : <ItemGroup className="gap-1">
            {collections.map(c => (
              <Item key={c.collection_id} asChild size="sm" className="-mx-3">
                <Link to={`/library?collection=${c.collection_id}`}>
                  <ItemMedia variant="icon"><Folders /></ItemMedia>
                  <ItemContent className="min-w-0"><ItemTitle className="w-full"><span className="truncate">{c.name}</span></ItemTitle></ItemContent>
                  <ItemActions className="text-sm text-muted-foreground tabular-nums">{plural(c.document_count, 'doc')}</ItemActions>
                </Link>
              </Item>
            ))}
          </ItemGroup>}
      </CardContent>
    </Card>
  );
}

function ListSkeleton({ rows }: { rows: number }) {
  return <div className="flex flex-col gap-3" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>;
}
