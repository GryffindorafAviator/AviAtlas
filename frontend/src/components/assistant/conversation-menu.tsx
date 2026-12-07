import { useState, type FormEvent, type ReactNode } from 'react';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Conversation } from '@/api';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

export const conversationTitle = (c: Pick<Conversation, 'title'> | null | undefined) => c?.title || 'Untitled conversation';

function RenameDialog({ conversation, open, onOpenChange, onRename }: {
  conversation: Conversation; open: boolean; onOpenChange: (open: boolean) => void; onRename: (title: string) => Promise<unknown>;
}) {
  const [title, setTitle] = useState(conversation.title ?? ''), [saving, setSaving] = useState(false), [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) { setError('Enter a title.'); return; }
    setSaving(true); setError('');
    try { await onRename(title.trim()); onOpenChange(false); }
    catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }
  return (
    <Dialog open={open} onOpenChange={o => { if (!saving) { onOpenChange(o); if (o) { setTitle(conversation.title ?? ''); setError(''); } } }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
            <DialogDescription>The title is shown in your conversation history.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="conversation-title">Title</FieldLabel>
              <Input id="conversation-title" autoFocus maxLength={200} value={title} onChange={e => setTitle(e.target.value)} aria-invalid={!!error || undefined} disabled={saving} />
              {error && <FieldError>{error}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline" disabled={saving}>Cancel</Button></DialogClose>
            <Button type="submit" disabled={saving}>{saving && <Spinner data-icon="inline-start" />}Rename</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Rename and delete for one conversation; deleting asks first. */
export function ConversationMenu({ conversation, disabled, onRename, onDelete, trigger }: {
  conversation: Conversation; disabled?: boolean; onRename: (title: string) => Promise<unknown>; onDelete: () => Promise<unknown>; trigger?: ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  const { ask, dialog } = useConfirm();
  const remove = () => ask({
    title: 'Delete this conversation?', description: `“${conversationTitle(conversation)}” and its answers will be removed. This can’t be undone.`,
    action: 'Delete', destructive: true,
    run: async () => {
      try { await onDelete(); toast.success('Conversation deleted'); }
      catch (e) { toast.error('Couldn’t delete the conversation', { description: (e as Error).message }); }
    },
  });
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        {trigger ?? <Button variant="ghost" size="icon-sm" aria-label="Conversation actions"><MoreHorizontal /></Button>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => setRenaming(true)}><Pencil />Rename…</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Delete conversation…</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    <RenameDialog key={`${conversation.conversation_id}-${renaming}`} conversation={conversation} open={renaming} onOpenChange={setRenaming} onRename={onRename} />
    {dialog}
  </>;
}
