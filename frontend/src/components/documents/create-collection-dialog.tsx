import { useState } from 'react';
import type React from 'react';
import { request, type Collection } from '@/api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

export function CreateCollectionDialog({ trigger, onCreated }: { trigger: React.ReactNode; onCreated: (collection: Collection) => void }) {
  const [open, setOpen] = useState(false), [name, setName] = useState('');
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  function change(next: boolean) { setOpen(next); if (!next) { setName(''); setError(''); } }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) { setError('Enter a name.'); return; }
    setSaving(true); setError('');
    try {
      const created = await request<Collection>('/collections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }) });
      change(false); onCreated(created);
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New collection</DialogTitle>
            <DialogDescription>Collections group documents. A document can be in several.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="new-collection-name">Name</FieldLabel>
              <Input id="new-collection-name" autoFocus maxLength={100} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Quantum mechanics" aria-invalid={!!error || undefined} disabled={saving} />
              {error && <FieldError>{error}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline" disabled={saving}>Cancel</Button></DialogClose>
            <Button type="submit" disabled={saving}>{saving && <Spinner data-icon="inline-start" />}Create collection</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
