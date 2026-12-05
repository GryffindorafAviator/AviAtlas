import type React from 'react';
import { BookOpen, Folders } from 'lucide-react';
import { Link } from 'react-router';
import { formatNames, type Collection, type Doc } from '@/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { plural } from '@/lib/format';
import { readerHref } from '@/lib/nav';
import type { ReadingEntry } from '@/lib/reading';
import { docName, processAction } from './document-actions';
import { lastRead } from './document-views';
import { StatusBadge } from './status-badge';

const when = (iso?: string | null) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const textLayer: Record<string, string> = { native: 'Text layer on every page', mixed: 'Partly scanned (OCR on some pages)', scanned: 'Scanned (OCR)' };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{children}</dd></>;
}

/** Everything the API reports about one document (ui-design.md §5.2 "optional details panel"). */
export function DocumentDetailsSheet({ doc, collections, reading, onClose, onProcess, onRemove, onCollections }: {
  doc: Doc | null; collections: Collection[]; reading?: ReadingEntry;
  onClose: () => void; onProcess: (doc: Doc) => void; onRemove: (doc: Doc) => void; onCollections: (doc: Doc) => void;
}) {
  const action = doc && processAction(doc);
  const groups = doc ? collections.filter(c => doc.collection_ids?.includes(c.collection_id)) : [];
  return (
    <Sheet open={!!doc} onOpenChange={open => { if (!open) onClose(); }}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        {doc && <>
          <SheetHeader>
            <SheetTitle className="pr-6 break-words">{docName(doc)}</SheetTitle>
            <SheetDescription asChild><div><StatusBadge doc={doc} /></div></SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-5 px-4 pb-4 text-sm">
            {doc.last_error && <p className="rounded-md border border-destructive/30 p-3 break-words text-destructive">{doc.last_error}</p>}
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2">
              {doc.title && <Row label="File">{doc.filename}</Row>}
              <Row label="Format">{formatNames[doc.source_format ?? 'pdf']}</Row>
              {doc.page_count ? <Row label="Pages">{doc.page_count}</Row> : null}
              {doc.text_layer && <Row label="Text">{textLayer[doc.text_layer] ?? doc.text_layer}{doc.ocr_page_count ? ` · ${plural(doc.ocr_page_count, 'OCR page')}` : ''}</Row>}
              <Row label="Last read">{lastRead(reading)}{reading && <span className="text-muted-foreground"> · this browser</span>}</Row>
            </dl>
            <Separator />
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2">
              <Row label="Blocks">{doc.blocks_count ?? '—'}</Row>
              <Row label="Chunks">{doc.chunks_count}{doc.edited_chunks || doc.excluded_chunks ? ` · ${doc.edited_chunks ?? 0} edited, ${doc.excluded_chunks ?? 0} excluded` : ''}</Row>
              {!!doc.pending_corrections && <Row label="Corrections"><span className="text-warning">{doc.pending_corrections} to review in Reader → Chunks</span></Row>}
              {doc.needs_reprocess && <Row label="Chunker">Older version; reprocess for better tables and formulas</Row>}
            </dl>
            <Separator />
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2">
              <Row label="Uploaded">{when(doc.uploaded_at)}</Row>
              <Row label="Parsed">{when(doc.parsed_at)}</Row>
              <Row label="Indexed">{when(doc.indexed_at)}</Row>
              <Row label="Updated">{when(doc.last_updated_at)}</Row>
            </dl>
            <Separator />
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h3 className="font-medium">Collections</h3>
                <Button variant="ghost" size="sm" onClick={() => onCollections(doc)}><Folders data-icon="inline-start" />Edit</Button>
              </div>
              {groups.length ? <div className="flex flex-wrap gap-1">{groups.map(c => <Badge key={c.collection_id} variant="secondary" className="font-normal">{c.name}</Badge>)}</div>
                : <p className="text-muted-foreground">Not in any collection.</p>}
            </div>
          </div>
          <SheetFooter className="mt-auto border-t">
            <Button asChild><Link to={readerHref(doc.document_id, reading?.page)}><BookOpen data-icon="inline-start" />{reading?.page ? `Continue at page ${reading.page}` : 'Open'}</Link></Button>
            {action && <Button variant="outline" onClick={() => onProcess(doc)}><action.icon data-icon="inline-start" />{action.label}</Button>}
            <Button variant="destructive" onClick={() => onRemove(doc)} disabled={['queued', 'parsing', 'indexing', 'deleting'].includes(doc.status)}>Delete…</Button>
          </SheetFooter>
        </>}
      </SheetContent>
    </Sheet>
  );
}
