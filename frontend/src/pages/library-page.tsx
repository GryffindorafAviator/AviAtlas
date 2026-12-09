import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, FolderPlus, LayoutGrid, LibraryBig, List, Pencil, RotateCw, Search, SearchX, Trash2 } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { request, type Collection, type Doc, type SourceFormat } from '@/api';
import { CollectionMembershipDialog } from '@/components/documents/collection-membership-dialog';
import { CollectionNameDialog } from '@/components/documents/collection-name-dialog';
import { docName, useDocumentActions } from '@/components/documents/document-actions';
import { DocumentDetailsSheet } from '@/components/documents/document-details-sheet';
import { DocumentGrid, DocumentTable } from '@/components/documents/document-views';
import { documentState } from '@/components/documents/status-badge';
import { UploadButton } from '@/components/documents/upload-button';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useCollections } from '@/hooks/use-collections';
import { useDocuments } from '@/hooks/use-documents';
import { plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { readingHistory } from '@/lib/reading';
import { useTitle } from '@/hooks/use-title';

/**
 * The API's largest page. Libraries up to this size are loaded whole, so search, filters, and sort are exact;
 * larger ones are paged and those controls are disabled rather than applied to one page (ui-design.md §10).
 */
const FULL = 100;
const VIEW_KEY = 'aviatlas-library-view';

type Status = 'all' | 'ready' | 'processing' | 'pending' | 'failed';
type Sort = 'newest' | 'oldest' | 'name';
const statusOptions: [Status, string][] = [['all', 'Any status'], ['ready', 'Ready'], ['processing', 'Processing'], ['pending', 'Pending'], ['failed', 'Failed']];
const formatOptions: [SourceFormat | 'all', string][] = [['all', 'Any type'], ['pdf', 'PDF'], ['docx', 'DOCX'], ['markdown', 'Markdown'], ['text', 'Text']];
const sortOptions: [Sort, string][] = [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['name', 'Name A–Z']];

function arrange(docs: Doc[], query: string, status: Status, format: string, sort: Sort) {
  const needle = query.trim().toLocaleLowerCase();
  const shown = docs.filter(d =>
    (!needle || `${d.title ?? ''} ${d.filename}`.toLocaleLowerCase().includes(needle))
    && (status === 'all' || documentState(d).kind === status)
    && (format === 'all' || (d.source_format ?? 'pdf') === format));
  if (sort === 'oldest') return [...shown].reverse();
  if (sort === 'name') return [...shown].sort((a, b) => docName(a).localeCompare(docName(b), undefined, { numeric: true, sensitivity: 'base' }));
  return shown;
}

function FilterSelect<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled: boolean }) {
  return (
    <Select value={value} onValueChange={v => onChange(v as T)} disabled={disabled}>
      <SelectTrigger size="sm" aria-label={label} className="w-36"><SelectValue /></SelectTrigger>
      <SelectContent><SelectGroup>{options.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
  );
}

function CollectionNav({ collections, active, onCreated }: { collections: Collection[]; active: string; onCreated: (c: Collection) => void }) {
  const item = 'flex shrink-0 items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-sm transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-accent-foreground';
  return (
    <nav aria-label="Collections" className="flex min-w-0 flex-col gap-2 @4xl:w-56 @4xl:shrink-0">
      <h2 className="hidden px-2.5 text-xs font-medium text-muted-foreground @4xl:block">Collections</h2>
      <ul className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 @4xl:mx-0 @4xl:flex-col @4xl:overflow-visible @4xl:px-0 @4xl:pb-0">
        <li><Link to="/library" aria-current={!active ? 'page' : undefined} className={item}><span>All documents</span></Link></li>
        {collections.map(c => (
          <li key={c.collection_id} className="min-w-0">
            <Link to={`/library?collection=${c.collection_id}`} aria-current={active === c.collection_id ? 'page' : undefined} className={cn(item, 'max-w-56 @4xl:max-w-none')}>
              <span className="truncate">{c.name}</span><span className="sr-only">, {plural(c.document_count, 'document')}</span>
              <span aria-hidden="true" className="text-xs text-muted-foreground tabular-nums">{c.document_count}</span>
            </Link>
          </li>
        ))}
        <li className="shrink-0 @4xl:mt-1">
          <CollectionNameDialog onSaved={onCreated}
            trigger={<Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground"><FolderPlus data-icon="inline-start" />New collection</Button>} />
        </li>
      </ul>
    </nav>
  );
}

export function LibraryPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const collectionId = params.get('collection') ?? '';
  const [offset, setOffset] = useState(0);
  const { docs, total, loading, error, refresh, restart } = useDocuments(collectionId, offset, setOffset, FULL);
  const { collections, reload: reloadCollections } = useCollections();
  const active = collections.find(c => c.collection_id === collectionId);
  useTitle(active ? `${active.name} · Library` : 'Library');
  const complete = total <= FULL;

  const [query, setQuery] = useState(''), [status, setStatus] = useState<Status>('all');
  const [format, setFormat] = useState<SourceFormat | 'all'>('all'), [sort, setSort] = useState<Sort>('newest');
  const [view, setView] = useState<'list' | 'grid'>(() => localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list');
  const [detailsId, setDetailsId] = useState<string | null>(null), [membershipId, setMembershipId] = useState<string | null>(null);
  useEffect(() => { setOffset(0); }, [collectionId]);
  useEffect(() => { localStorage.setItem(VIEW_KEY, view); }, [view]);

  const shown = useMemo(() => complete ? arrange(docs, query, status, format, sort) : docs, [docs, complete, query, status, format, sort]);
  const reading = useMemo(() => new Map(readingHistory().map(e => [e.documentId, e])), [docs]);
  const filtered = query.trim() !== '' || status !== 'all' || format !== 'all';
  const clearFilters = () => { setQuery(''); setStatus('all'); setFormat('all'); };

  const changed = async () => { await Promise.all([refresh().catch(() => undefined), reloadCollections()]); };
  const actions = useDocumentActions(changed);
  const collectionConfirm = useConfirm();
  const details = docs.find(d => d.document_id === detailsId) ?? null;
  const membership = docs.find(d => d.document_id === membershipId) ?? null;
  const viewProps = {
    docs: shown, collections, reading, working: actions.working,
    onProcess: actions.process, onRemove: (doc: Doc) => { setDetailsId(null); actions.remove(doc); },
    onDetails: (doc: Doc) => setDetailsId(doc.document_id), onCollections: (doc: Doc) => setMembershipId(doc.document_id),
  };

  function deleteCollection(collection: Collection) {
    collectionConfirm.ask({
      title: `Delete the collection “${collection.name}”?`,
      description: 'Its documents stay in your library, with their indexes and conversations.',
      action: 'Delete collection', destructive: true,
      run: async () => {
        try {
          await request(`/collections/${collection.collection_id}`, { method: 'DELETE' });
          toast.success(`Deleted “${collection.name}”`);
          navigate('/library'); await changed(); restart();
        } catch (e) { toast.error('Couldn’t delete the collection', { description: (e as Error).message }); }
      },
    });
  }

  const description = loading && !docs.length ? ' ' : active ? `${plural(total, 'document')} in this collection` : plural(total, 'document');
  return (
    <div className="flex flex-col gap-6 p-4 md:p-6">
      <PageHeader title={active?.name ?? 'Library'} description={description}
        actions={<>
          {active && <>
            <CollectionNameDialog collection={active} onSaved={c => { toast.success(`Renamed to “${c.name}”`); void reloadCollections(); }}
              trigger={<Button variant="outline"><Pencil data-icon="inline-start" />Rename</Button>} />
            <Button variant="outline" onClick={() => deleteCollection(active)}><Trash2 data-icon="inline-start" />Delete collection</Button>
          </>}
          <UploadButton collectionId={collectionId || undefined} onUploaded={() => { setOffset(0); restart(); void reloadCollections(); }}>
            {active ? 'Upload to collection' : 'Upload document'}
          </UploadButton>
        </>} />

      <div className="flex flex-col gap-6 @4xl:flex-row">
        <CollectionNav collections={collections} active={collectionId} onCreated={c => { toast.success(`Created “${c.name}”`); void reloadCollections(); navigate(`/library?collection=${c.collection_id}`); }} />

        <section aria-label="Documents" className="@container flex min-w-0 flex-1 flex-col gap-4">
          {error && (
            <Alert variant="destructive">
              <AlertTitle>Couldn’t load documents</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
              <AlertAction><Button size="sm" variant="outline" onClick={() => void refresh().catch(() => undefined)}><RotateCw data-icon="inline-start" />Try again</Button></AlertAction>
            </Alert>
          )}

          <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Search and filter documents">
            <InputGroup className="w-full sm:w-64">
              <InputGroupInput aria-label="Search by name" placeholder="Search by name" value={query} onChange={e => setQuery(e.target.value)} disabled={!complete} />
              <InputGroupAddon><Search /></InputGroupAddon>
            </InputGroup>
            <FilterSelect label="Status" value={status} options={statusOptions} onChange={setStatus} disabled={!complete} />
            <FilterSelect label="Type" value={format} options={formatOptions} onChange={setFormat} disabled={!complete} />
            <FilterSelect label="Sort" value={sort} options={sortOptions} onChange={setSort} disabled={!complete} />
            <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={v => v && setView(v as 'list' | 'grid')} aria-label="Layout" className="ml-auto">
              <ToggleGroupItem value="list" aria-label="List"><List /></ToggleGroupItem>
              <ToggleGroupItem value="grid" aria-label="Grid"><LayoutGrid /></ToggleGroupItem>
            </ToggleGroup>
            {!complete && <p className="w-full text-xs text-muted-foreground">Search, filters, and sorting work for up to {FULL} documents. This view has {total}, shown newest first in pages of {FULL}.</p>}
          </div>

          {loading && !docs.length ? (
            <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading documents">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-14 w-full" />)}</div>
          ) : !docs.length && !error ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">{active ? <FolderOpen /> : <LibraryBig />}</EmptyMedia>
                <EmptyTitle>{active ? 'This collection is empty' : 'Upload your first document'}</EmptyTitle>
                <EmptyDescription>{active
                  ? 'Upload a document here, or add existing ones from All documents with Collections… in a document’s menu.'
                  : 'PDF, DOCX, Markdown, and text files are indexed so you can read, search, and ask questions with cited answers.'}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent><UploadButton collectionId={collectionId || undefined} onUploaded={() => { restart(); void reloadCollections(); }} /></EmptyContent>
            </Empty>
          ) : !shown.length ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon"><SearchX /></EmptyMedia>
                <EmptyTitle>No documents match</EmptyTitle>
                <EmptyDescription>Nothing here matches the current search and filters.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent><Button variant="outline" onClick={clearFilters}>Clear filters</Button></EmptyContent>
            </Empty>
          ) : (
            <>
              {filtered && <p className="text-sm text-muted-foreground" aria-live="polite">{plural(shown.length, 'match', 'matches')} of {total}</p>}
              {view === 'grid' ? <DocumentGrid {...viewProps} /> : <DocumentTable {...viewProps} />}
            </>
          )}

          {!complete && (
            <nav aria-label="Pages" className="flex items-center justify-center gap-3 text-sm">
              <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(offset - FULL)}>Previous</Button>
              <span className="text-muted-foreground tabular-nums">{Math.floor(offset / FULL) + 1} / {Math.ceil(total / FULL)}</span>
              <Button variant="outline" size="sm" disabled={offset + FULL >= total} onClick={() => setOffset(offset + FULL)}>Next</Button>
            </nav>
          )}
        </section>
      </div>

      <DocumentDetailsSheet doc={details} collections={collections} reading={details ? reading.get(details.document_id) : undefined}
        onClose={() => setDetailsId(null)} onProcess={actions.process} onRemove={viewProps.onRemove} onCollections={doc => setMembershipId(doc.document_id)} />
      {membership && <CollectionMembershipDialog doc={membership} collections={collections} onClose={() => setMembershipId(null)} onSaved={changed} />}
      {actions.dialog}
      {collectionConfirm.dialog}
    </div>
  );
}
