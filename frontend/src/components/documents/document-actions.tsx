import { useState } from 'react';
import { BookOpen, Folders, Info, MoreHorizontal, RefreshCw, RotateCw, Play, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { request, type Doc } from '@/api';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { forgetReading } from '@/lib/reading';
import { readerHref } from '@/lib/nav';

const BUSY = ['queued', 'parsing', 'indexing', 'deleting'];
export const isBusy = (doc: Doc) => BUSY.includes(doc.status);
export const docName = (doc: Pick<Doc, 'title' | 'filename'>) => doc.title || doc.filename;

/** The processing action a document offers, if any: start, retry, or reprocess with the current chunker. */
export function processAction(doc: Doc) {
  if (doc.status === 'failed') return { label: 'Retry', icon: RotateCw } as const;
  if (doc.status === 'uploaded') return { label: 'Start processing', icon: Play } as const;
  if (doc.needs_reprocess && !isBusy(doc)) return { label: 'Reprocess', icon: RefreshCw } as const;
  return null;
}

/** Process and delete with confirmation where it matters; results are reported as toasts. */
export function useDocumentActions(onChanged: () => Promise<unknown> | void) {
  const { ask, dialog } = useConfirm();
  const [working, setWorking] = useState<string | null>(null);

  async function run(doc: Doc, path: string, method: string, done: string) {
    setWorking(doc.document_id);
    try { await request(path, { method }); toast.success(done); await onChanged(); }
    catch (e) { toast.error(`Couldn’t update ${docName(doc)}`, { description: (e as Error).message }); }
    finally { setWorking(null); }
  }
  function process(doc: Doc) {
    const name = docName(doc);
    if (doc.status === 'failed') return void run(doc, `/documents/${doc.document_id}/retry`, 'POST', `Retrying ${name}`);
    if (doc.status === 'uploaded') return void run(doc, `/documents/${doc.document_id}/process`, 'POST', `Processing ${name}`);
    ask({
      title: `Reprocess ${name}?`,
      description: 'It was chunked with an older version. Reprocessing improves table and formula chunks. The current version stays searchable until the new one is ready, and your chunk corrections are reapplied.',
      action: 'Reprocess',
      run: () => run(doc, `/documents/${doc.document_id}/process`, 'POST', `Reprocessing ${name}`),
    });
  }
  function remove(doc: Doc) {
    const name = docName(doc);
    ask({
      title: `Delete ${name}?`,
      description: 'This removes the file, its index, its document conversations, and its excerpts in other answers. It can’t be undone.',
      action: 'Delete', destructive: true,
      run: async () => { await run(doc, `/documents/${doc.document_id}`, 'DELETE', `Deleted ${name}`); forgetReading([doc.document_id]); },
    });
  }
  return { process, remove, working, dialog };
}

/** Row and card menu. `onDetails` and `onCollections` open page-level panels. */
export function DocumentMenu({ doc, working, onProcess, onRemove, onDetails, onCollections }: {
  doc: Doc; working: boolean; onProcess: () => void; onRemove: () => void; onDetails: () => void; onCollections: () => void;
}) {
  const action = processAction(doc);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${docName(doc)}`}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuItem asChild><Link to={readerHref(doc.document_id)}><BookOpen />Open</Link></DropdownMenuItem>
          <DropdownMenuItem onSelect={onDetails}><Info />Details</DropdownMenuItem>
          <DropdownMenuItem onSelect={onCollections}><Folders />Collections…</DropdownMenuItem>
          {action && <DropdownMenuItem disabled={working} onSelect={onProcess}><action.icon />{action.label}</DropdownMenuItem>}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" disabled={working || isBusy(doc)} onSelect={onRemove}><Trash2 />Delete…</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
