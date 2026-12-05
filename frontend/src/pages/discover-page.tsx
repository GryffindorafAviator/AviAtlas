import { useNavigate, useSearchParams } from 'react-router';
import { SearchPanel } from '@/SearchPanel';
import { PageHeader } from '@/components/shared/page-header';
import { ScopeSelect } from '@/components/shared/scope-select';
import { useCollections } from '@/hooks/use-collections';
import { sourceHref } from '@/lib/nav';

export function DiscoverPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const collectionId = params.get('collection') ?? '', query = params.get('q') ?? '';
  const { collections } = useCollections();
  const active = collections.find(c => c.collection_id === collectionId);
  const scopeName = active ? `“${active.name}”` : 'your library';
  return (
    <div className="flex flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Discover" description="Search inside your documents for passages, not just titles."
        actions={<ScopeSelect collections={collections} value={collectionId} onChange={id => setParams(id ? { collection: id } : {})} />} />
      <SearchPanel key={`${collectionId}|${query}`} scope={collectionId ? { collection_id: collectionId } : {}} scopeName={scopeName} initialQuery={query}
        onOpen={(source, page) => { const href = sourceHref(source, page); if (href) navigate(href); }} />
    </div>
  );
}
