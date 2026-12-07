import { useEffect, useId, useMemo, useState } from 'react';
import { Pencil, Search } from 'lucide-react';
import { canAsk, request, type Collection, type Doc } from '@/api';
import { docName } from '@/components/documents/document-actions';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { plural } from '@/lib/format';

/** Where a search looks: the whole library (both empty), one collection, or chosen documents. */
export type SearchScope = { collectionId?: string; documentIds?: string[] };

const LIBRARY = '__library__', DOCUMENTS = '__documents__';
const MAX_DOCUMENTS = 100; // the API's limit per request

function DocumentPicker({ open, initial, onCancel, onDone }: {
  open: boolean; initial: string[]; onCancel: () => void; onDone: (ids: string[]) => void;
}) {
  const [docs, setDocs] = useState<Doc[] | null>(null), [error, setError] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set(initial)), [filter, setFilter] = useState('');
  useEffect(() => {
    if (!open) return;
    setChosen(new Set(initial)); setFilter('');
    let active = true;
    request<{ items: Doc[] }>(`/documents?limit=${MAX_DOCUMENTS}&offset=0`)
      .then(data => { if (active) { setDocs(data.items); setError(''); } })
      .catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [open]);
  const shown = useMemo(() => (docs ?? []).filter(d => docName(d).toLowerCase().includes(filter.trim().toLowerCase())), [docs, filter]);
  const toggle = (id: string, on: boolean) => setChosen(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Search specific documents</DialogTitle>
          <DialogDescription>Only processed documents can be searched.</DialogDescription>
        </DialogHeader>
        <InputGroup>
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput aria-label="Filter documents" placeholder="Filter by name" value={filter} onChange={e => setFilter(e.target.value)} />
        </InputGroup>
        <div className="-mx-1 max-h-80 overflow-y-auto px-1">
          {error ? <p role="alert" className="py-6 text-center text-sm text-destructive">{error}</p>
            : !docs ? <div className="flex flex-col gap-2 py-1">{[0, 1, 2].map(i => <Skeleton key={i} className="h-8" />)}</div>
            : !shown.length ? <p className="py-6 text-center text-sm text-muted-foreground">{docs.length ? 'No documents match.' : 'Your library is empty.'}</p>
            : <ul className="flex flex-col">
              {shown.map(d => {
                const ready = canAsk(d), id = `pick-${d.document_id}`;
                return (
                  <li key={d.document_id} className="relative flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-foreground/5">
                    <Checkbox id={id} checked={chosen.has(d.document_id)} disabled={!ready} onCheckedChange={v => toggle(d.document_id, v === true)} />
                    <Label htmlFor={id} className="min-w-0 flex-1 cursor-pointer font-normal">
                      <span className="truncate">{docName(d)}</span>
                      {!ready && <span className="ml-auto shrink-0 text-xs text-muted-foreground">Processing</span>}
                    </Label>
                  </li>
                );
              })}
            </ul>}
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-sm text-muted-foreground">{plural(chosen.size, 'document')} selected</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onCancel}>Cancel</Button>
            <Button disabled={!chosen.size} onClick={() => onDone([...chosen])}>Search {plural(chosen.size, 'document')}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Scope picker for search: library, a collection, or a hand-picked set of documents. */
export function SearchScopePicker({ collections, scope, onChange }: {
  collections: Collection[]; scope: SearchScope; onChange: (scope: SearchScope) => void;
}) {
  const id = useId();
  const [picking, setPicking] = useState(false);
  const docs = scope.documentIds ?? [];
  const value = docs.length ? DOCUMENTS : scope.collectionId || LIBRARY;
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} className="text-muted-foreground">Scope</Label>
      <Select value={value} onValueChange={v => {
        if (v === DOCUMENTS) setPicking(true);
        else onChange(v === LIBRARY ? {} : { collectionId: v });
      }}>
        <SelectTrigger id={id} size="sm" className="w-52">
          <SelectValue>{docs.length ? plural(docs.length, 'document') : undefined}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup><SelectItem value={LIBRARY}>Entire library</SelectItem></SelectGroup>
          {!!collections.length && <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Collections</SelectLabel>
              {collections.map(c => <SelectItem key={c.collection_id} value={c.collection_id}>{c.name}</SelectItem>)}
            </SelectGroup>
          </>}
          <SelectSeparator />
          <SelectGroup><SelectItem value={DOCUMENTS}>{docs.length ? plural(docs.length, 'document') : 'Specific documents…'}</SelectItem></SelectGroup>
        </SelectContent>
      </Select>
      {!!docs.length && <Button variant="ghost" size="icon-sm" aria-label="Change documents" onClick={() => setPicking(true)}><Pencil /></Button>}
      <DocumentPicker open={picking} initial={docs} onCancel={() => setPicking(false)}
        onDone={ids => { setPicking(false); onChange({ documentIds: ids }); }} />
    </div>
  );
}
