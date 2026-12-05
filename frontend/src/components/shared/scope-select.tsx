import { useId } from 'react';
import type { Collection } from '@/api';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';

const LIBRARY = '__library__';

/** Library-or-collection scope picker. `value` is a collection id, or '' for the whole library. */
export function ScopeSelect({ collections, value, onChange, label = 'Scope' }: {
  collections: Collection[]; value: string; onChange: (collectionId: string) => void; label?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} className="text-muted-foreground">{label}</Label>
      <Select value={value || LIBRARY} onValueChange={v => onChange(v === LIBRARY ? '' : v)}>
        <SelectTrigger id={id} size="sm" className="w-52">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={LIBRARY}>Entire library</SelectItem>
          </SelectGroup>
          {!!collections.length && <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Collections</SelectLabel>
              {collections.map(c => <SelectItem key={c.collection_id} value={c.collection_id}>{c.name}</SelectItem>)}
            </SelectGroup>
          </>}
        </SelectContent>
      </Select>
    </div>
  );
}
