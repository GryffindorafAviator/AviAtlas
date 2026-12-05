import { useState } from 'react';
import type React from 'react';
import { request, type Collection, type Doc } from '@/api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';

/** Replace a document's collection memberships. Open while mounted; a failed save keeps the selection. */
export function CollectionMembershipDialog({ doc, collections, onClose, onSaved }: {
  doc: Doc; collections: Collection[]; onClose: () => void; onSaved: () => Promise<void> | void;
}) {
  const [ids, setIds] = useState<string[]>(doc.collection_ids ?? []);
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  async function save(event: React.FormEvent) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      await request(`/documents/${doc.document_id}/collections`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ collection_ids: ids }) });
      await onSaved(); onClose();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }
  const toggle = (id: string, on: boolean) => setIds(previous => on ? [...previous, id] : previous.filter(x => x !== id));
  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={save} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Collections</DialogTitle>
            <DialogDescription className="break-words">{doc.title || doc.filename}</DialogDescription>
          </DialogHeader>
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {!collections.length ? <p className="text-sm text-muted-foreground">No collections yet. Create one from the Library.</p> : (
            <FieldSet disabled={saving}>
              <FieldLegend variant="label" className="sr-only">Collections for this document</FieldLegend>
              <FieldGroup className="max-h-72 gap-3 overflow-y-auto">
                {collections.map(c => (
                  <Field key={c.collection_id} orientation="horizontal">
                    <Checkbox id={`member-${c.collection_id}`} checked={ids.includes(c.collection_id)} onCheckedChange={v => toggle(c.collection_id, v === true)} />
                    <FieldLabel htmlFor={`member-${c.collection_id}`} className="font-normal break-words">{c.name}</FieldLabel>
                  </Field>
                ))}
              </FieldGroup>
            </FieldSet>
          )}
          <p className="text-sm text-muted-foreground">Clearing every collection keeps the document; it stays in All documents.</p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving && <Spinner data-icon="inline-start" />}Save collections</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
