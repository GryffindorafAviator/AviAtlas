import { useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { postJson, sourcePage, type SearchResponse, type Source } from '@/api';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { plural } from '@/lib/format';
import { excerpt, highlightTerms } from '@/lib/highlight';

/** Searches this document's indexed passages (not the PDF text layer) and opens a hit at its page or block. */
export function DocumentSearch({ documentId, ready, onOpen }: { documentId: string; ready: boolean; onOpen: (hit: Source) => void }) {
  const [query, setQuery] = useState(''), [data, setData] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false), [error, setError] = useState('');
  async function search(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    if (!q || searching) return;
    setSearching(true); setError('');
    try { setData(await postJson<SearchResponse>('/search', { query: q, document_ids: [documentId], top_k: 20, method: 'hybrid' })); }
    catch (e) { setError((e as Error).message); }
    finally { setSearching(false); }
  }
  return (
    <div className="flex flex-col gap-3 p-3">
      <form role="search" onSubmit={search}>
        <InputGroup>
          <InputGroupAddon>{searching ? <Spinner /> : <Search />}</InputGroupAddon>
          <InputGroupInput type="search" aria-label="Search this document" placeholder="Search this document" value={query}
            onChange={e => setQuery(e.target.value)} disabled={!ready} maxLength={1000} />
        </InputGroup>
      </form>
      {!ready ? <p className="text-xs text-muted-foreground">Search is available once processing finishes.</p>
        : !data && !error && <p className="text-xs text-muted-foreground">Finds passages by meaning and keywords in the processed text.</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {data && (
        <section aria-label="Search results" aria-live="polite" className="flex flex-col gap-1">
          <p className="text-xs text-muted-foreground">{data.results.length ? plural(data.results.length, 'passage') : `No passages match “${data.query}”. Try other wording.`}</p>
          <ol className="flex flex-col">
            {data.results.map(hit => {
              const page = sourcePage(hit);
              return (
                <li key={hit.chunk_id}>
                  <button type="button" onClick={() => onOpen(hit)}
                    className="flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                    <span className="flex items-baseline gap-2 text-xs text-muted-foreground">
                      <span className="min-w-0 flex-1 truncate">{hit.section_title || 'Passage'}</span>
                      {page && <span className="shrink-0 font-mono tabular-nums">p. {page}</span>}
                    </span>
                    <span className="text-[13px] leading-5 text-foreground/90">{highlightTerms(excerpt(hit.content, hit.matched_terms), hit.matched_terms)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
