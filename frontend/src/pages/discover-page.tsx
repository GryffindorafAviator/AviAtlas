import { useEffect, useState, type FormEvent } from 'react';
import { CircleAlert, MessagesSquare, Search, Telescope } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { methodNames, postJson, type RetrievalMethod, type SearchResponse, type Source } from '@/api';
import { SearchResult, SearchPreview } from '@/components/search/search-result';
import { SearchScopePicker, type SearchScope } from '@/components/search/search-scope';
import { PageHeader } from '@/components/shared/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useCollections } from '@/hooks/use-collections';
import { plural } from '@/lib/format';
import { useShowScores } from '@/lib/preferences';
import { useTitle } from '@/hooks/use-title';

const PAGE = 20, MORE = 50; // MORE is the API's maximum
const METHODS: { value: RetrievalMethod; hint: string }[] = [
  { value: 'hybrid', hint: 'Meaning and exact words, combined' },
  { value: 'dense', hint: 'Passages that mean the same, even in other words' },
  { value: 'bm25', hint: 'Exact words: names, symbols, formulas' },
];
const isMethod = (v: string | null): v is RetrievalMethod => v === 'hybrid' || v === 'dense' || v === 'bm25';

/** Query, method, and scope live in the URL so results survive back/forward and can be linked. */
function useSearchState() {
  const [params, setParams] = useSearchParams();
  const query = params.get('q')?.trim() ?? '';
  const method: RetrievalMethod = isMethod(params.get('method')) ? params.get('method') as RetrievalMethod : 'hybrid';
  const documentIds = params.get('documents')?.split(',').filter(Boolean) ?? [];
  const scope: SearchScope = documentIds.length ? { documentIds } : params.get('collection') ? { collectionId: params.get('collection')! } : {};
  function update(next: { query?: string; method?: RetrievalMethod; scope?: SearchScope }) {
    const q = next.query ?? query, m = next.method ?? method, s = next.scope ?? scope;
    const out = new URLSearchParams();
    if (q) out.set('q', q);
    if (m !== 'hybrid') out.set('method', m);
    if (s.collectionId) out.set('collection', s.collectionId);
    if (s.documentIds?.length) out.set('documents', s.documentIds.join(','));
    setParams(out, { replace: next.query === undefined });
  }
  return { query, method, scope, update };
}

function Results({ loading, error, data, limit, showScores, onMore, onPreview }: {
  loading: boolean; error: string; data: SearchResponse | null; limit: number; showScores: boolean;
  onMore: () => void; onPreview: (hit: Source) => void;
}) {
  if (error) return <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>;
  if (loading && !data) return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Searching">
      {[0, 1, 2].map(i => <Skeleton key={i} className="h-32 rounded-xl" />)}
    </div>
  );
  if (!data) return null;
  if (!data.results.length) return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Search /></EmptyMedia>
        <EmptyTitle>No matching passages</EmptyTitle>
        <EmptyDescription>{data.document_ids.length ? 'Try other wording, another method, or a wider scope.' : 'No documents in this scope have finished processing.'}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
  return <>
    <ol className="flex flex-col gap-3" aria-busy={loading}>
      {data.results.map(hit => <li key={hit.chunk_id}><SearchResult hit={hit} showScores={showScores} onPreview={() => onPreview(hit)} /></li>)}
    </ol>
    {data.results.length === limit && limit < MORE && (
      <Button variant="outline" className="self-center" disabled={loading} onClick={onMore}>Show more results</Button>
    )}
  </>;
}

export function DiscoverPage() {
  const { query, method, scope, update } = useSearchState();
  const { collections } = useCollections();
  const showScores = useShowScores();
  useTitle(query ? `${query} · Discover` : 'Discover');
  const [draft, setDraft] = useState(query);
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState<SearchResponse | null>(null), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const [preview, setPreview] = useState<Source | null>(null);
  const scopeKey = `${scope.collectionId ?? ''}|${scope.documentIds?.join(',') ?? ''}`;

  useEffect(() => setDraft(query), [query]);
  useEffect(() => setLimit(PAGE), [query, method, scopeKey]);
  useEffect(() => {
    if (!query) { setData(null); setError(''); return; }
    let active = true;
    setLoading(true); setError('');
    const body = { query, top_k: limit, method, ...(scope.documentIds?.length ? { document_ids: scope.documentIds } : scope.collectionId ? { collection_id: scope.collectionId } : {}) };
    postJson<SearchResponse>('/search', body)
      .then(result => { if (active) setData(result); })
      .catch(e => { if (active) { setError((e as Error).message); setData(null); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, method, scopeKey, limit]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const q = draft.trim();
    if (q) update({ query: q });
  }
  const collection = collections.find(c => c.collection_id === scope.collectionId);
  const scopeName = scope.documentIds?.length ? `the ${plural(scope.documentIds.length, 'chosen document')}` : collection ? `“${collection.name}”` : 'your library';
  const documents = data ? new Set(data.results.map(r => r.document_id)).size : 0;
  const askHref = `/assistant?${new URLSearchParams({ q: query, send: '1', ...(scope.collectionId ? { collection: scope.collectionId } : {}) })}`;

  return (
    <div className="flex flex-col gap-5 p-4 md:p-6">
      <PageHeader title="Discover" description="Search inside your documents for passages, not just titles." />
      <div className="flex flex-col gap-3">
        <form role="search" onSubmit={submit}>
          <InputGroup className="h-10 bg-card">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput aria-label="Search content" value={draft} onChange={e => setDraft(e.target.value)} maxLength={1000}
              placeholder={`Search ${scopeName} for a concept, term, or sentence`} />
            <InputGroupAddon align="inline-end">
              <InputGroupButton type="submit" variant="default" size="sm">Search</InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <ToggleGroup type="single" variant="outline" size="sm" value={method} onValueChange={v => isMethod(v) && update({ method: v })} aria-label="Retrieval method">
              {METHODS.map(m => <ToggleGroupItem key={m.value} value={m.value} className="px-3">{methodNames[m.value]}</ToggleGroupItem>)}
            </ToggleGroup>
            <span className="text-xs text-muted-foreground">{METHODS.find(m => m.value === method)!.hint}</span>
          </div>
          <SearchScopePicker collections={collections} scope={scope} onChange={s => update({ scope: s })} />
        </div>
      </div>

      {!query ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Telescope /></EmptyMedia>
            <EmptyTitle>Find a passage</EmptyTitle>
            <EmptyDescription>Search by meaning or by exact words. Each result opens at the page it comes from, with the passage outlined.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <section aria-label="Search results" className="flex flex-col gap-3">
          {data && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <p aria-live="polite">“{data.query}” · {plural(data.results.length, 'passage')} in {plural(documents, 'document')} · {methodNames[method]}</p>
              {!scope.documentIds?.length && !!data.results.length && (
                <Button asChild variant="ghost" size="sm"><Link to={askHref}><MessagesSquare data-icon="inline-start" />Ask the assistant</Link></Button>
              )}
            </div>
          )}
          {!!data?.skipped_document_ids.length && (
            <p className="text-sm text-muted-foreground">Skipped {plural(data.skipped_document_ids.length, 'document')} still processing.</p>
          )}
          <Results loading={loading} error={error} data={data} limit={limit} showScores={showScores} onMore={() => setLimit(MORE)} onPreview={setPreview} />
        </section>
      )}
      <SearchPreview hit={preview} showScores={showScores} onClose={() => setPreview(null)} />
    </div>
  );
}
