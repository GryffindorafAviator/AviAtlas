import { FileText } from 'lucide-react';
import { Link } from 'react-router';
import { formatNames, type Collection, type Doc } from '@/api';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { plural } from '@/lib/format';
import { readerHref } from '@/lib/nav';
import type { ReadingEntry } from '@/lib/reading';
import { DocumentMenu, docName, processAction } from './document-actions';
import { DocumentNotes } from './document-notes';
import { StatusBadge } from './status-badge';

export type ViewProps = {
  docs: Doc[]; collections: Collection[]; reading: Map<string, ReadingEntry>; working: string | null;
  onProcess: (doc: Doc) => void; onRemove: (doc: Doc) => void; onDetails: (doc: Doc) => void; onCollections: (doc: Doc) => void;
};

const added = (doc: Doc) => new Date(doc.uploaded_at).toLocaleDateString(undefined, { dateStyle: 'medium' });
export const lastRead = (entry?: ReadingEntry) => entry?.page && entry.pages ? `p. ${entry.page} of ${entry.pages}` : entry ? 'Opened' : '—';

function PrimaryAction({ doc, working, onProcess }: { doc: Doc; working: boolean; onProcess: () => void }) {
  const action = processAction(doc);
  if (!action) return null;
  return <Button size="sm" variant="outline" disabled={working} onClick={onProcess}><action.icon data-icon="inline-start" />{action.label}</Button>;
}

export function DocumentTable({ docs, collections, reading, working, onProcess, onRemove, onDetails, onCollections }: ViewProps) {
  return (
    <div className="overflow-hidden rounded-xl bg-muted ring-1 ring-foreground/10">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Name</TableHead>
            <TableHead className="hidden @xl:table-cell">Type</TableHead>
            <TableHead className="hidden text-right @3xl:table-cell">Pages</TableHead>
            <TableHead className="hidden @3xl:table-cell">Added</TableHead>
            <TableHead className="hidden @[52rem]:table-cell" title="Saved in this browser">Last read</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="w-0 pr-4"><span className="sr-only">Actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {docs.map(doc => (
            <TableRow key={doc.document_id}>
              <TableCell className="w-full min-w-56 pl-4 whitespace-normal">
                <div className="flex flex-col gap-1">
                  <Link to={readerHref(doc.document_id)} className="font-medium break-words underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none">{docName(doc)}</Link>
                  <DocumentNotes doc={doc} collections={collections} />
                </div>
              </TableCell>
              <TableCell className="hidden text-muted-foreground @xl:table-cell">{formatNames[doc.source_format ?? 'pdf']}</TableCell>
              <TableCell className="hidden text-right text-muted-foreground tabular-nums @3xl:table-cell">{doc.page_count ?? '—'}</TableCell>
              <TableCell className="hidden text-muted-foreground @3xl:table-cell">{added(doc)}</TableCell>
              <TableCell className="hidden text-muted-foreground @[52rem]:table-cell">{lastRead(reading.get(doc.document_id))}</TableCell>
              <TableCell><StatusBadge doc={doc} /></TableCell>
              <TableCell className="pr-4">
                <div className="flex items-center justify-end gap-1">
                  <span className="hidden @lg:contents"><PrimaryAction doc={doc} working={working === doc.document_id} onProcess={() => onProcess(doc)} /></span>
                  <DocumentMenu doc={doc} working={working === doc.document_id} onProcess={() => onProcess(doc)} onRemove={() => onRemove(doc)}
                    onDetails={() => onDetails(doc)} onCollections={() => onCollections(doc)} />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function DocumentGrid({ docs, collections, reading, working, onProcess, onRemove, onDetails, onCollections }: ViewProps) {
  return (
    <ul className="grid gap-4 @xl:grid-cols-2 @5xl:grid-cols-3">
      {docs.map(doc => (
        <li key={doc.document_id} className="flex">
          <Card className="w-full gap-3">
            <CardHeader>
              <CardTitle className="flex min-w-0 items-start gap-2 leading-snug">
                <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <Link to={readerHref(doc.document_id)} className="break-words underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none">{docName(doc)}</Link>
              </CardTitle>
              <CardDescription>
                {[formatNames[doc.source_format ?? 'pdf'], doc.page_count ? plural(doc.page_count, 'page') : null, added(doc)].filter(Boolean).join(' · ')}
              </CardDescription>
              <CardAction>
                <DocumentMenu doc={doc} working={working === doc.document_id} onProcess={() => onProcess(doc)} onRemove={() => onRemove(doc)}
                  onDetails={() => onDetails(doc)} onCollections={() => onCollections(doc)} />
              </CardAction>
            </CardHeader>
            <CardContent className="flex-1"><DocumentNotes doc={doc} collections={collections} /></CardContent>
            <CardFooter className="flex flex-wrap items-center justify-between gap-2">
              <StatusBadge doc={doc} />
              {reading.get(doc.document_id) && <span className="text-xs text-muted-foreground" title="Saved in this browser">Last read {lastRead(reading.get(doc.document_id))}</span>}
              <PrimaryAction doc={doc} working={working === doc.document_id} onProcess={() => onProcess(doc)} />
            </CardFooter>
          </Card>
        </li>
      ))}
    </ul>
  );
}
