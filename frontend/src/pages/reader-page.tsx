import { useEffect, useRef, useState } from 'react';
import { FileX, LibraryBig } from 'lucide-react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { Reader } from '@/Reader';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useSidebar } from '@/components/ui/sidebar';
import { Skeleton } from '@/components/ui/skeleton';
import { useDocument } from '@/hooks/use-document';
import { useTitle } from '@/hooks/use-title';
import type { ReaderArrival } from '@/lib/nav';
import { resumeReading } from '@/lib/preferences';
import { readingHistory, recordReading } from '@/lib/reading';

/** Focus mode also folds the app sidebar away, and puts it back as it was. */
function useSidebarFocus() {
  const { open, setOpen } = useSidebar();
  const restore = useRef<boolean | null>(null);
  useEffect(() => () => { if (restore.current) setOpen(true); }, []);
  return (on: boolean) => {
    if (on && restore.current === null) { restore.current = open; setOpen(false); }
    if (!on && restore.current !== null) { if (restore.current) setOpen(true); restore.current = null; }
  };
}

export function ReaderPage() {
  const { documentId } = useParams();
  const [params] = useSearchParams();
  const arrival = (useLocation().state ?? {}) as ReaderArrival;
  const { doc, error, missing } = useDocument(documentId);
  const onFocusMode = useSidebarFocus();
  useTitle(doc ? doc.title || doc.filename : error ? 'Document not found' : 'Reader');
  // Without an explicit page, reopen where this device last left off.
  const [lastPage] = useState(() => resumeReading() ? readingHistory().find(e => e.documentId === documentId)?.page : undefined);
  const block = params.get('block') ?? undefined;
  const page = Math.max(1, Number(params.get('page')) || (block ? 1 : lastPage ?? 1));
  const conversation = params.get('conversation') ?? undefined;
  // Remember the visit on this device for Home → Continue reading.
  useEffect(() => { if (doc) recordReading(doc.document_id); }, [doc?.document_id]);

  if (error && !doc) return (
    <div className="p-4 md:p-6"><Empty className="min-h-[60svh] border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><FileX /></EmptyMedia>
        <EmptyTitle>{missing ? 'Document not found' : 'Couldn’t open this document'}</EmptyTitle>
        <EmptyDescription>{missing ? 'It may have been deleted, or the link is incomplete.' : error}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button asChild variant="outline"><Link to="/library"><LibraryBig data-icon="inline-start" />Back to Library</Link></Button></EmptyContent>
    </Empty></div>
  );
  if (!doc) return (
    <div className="flex flex-col gap-4 p-4 md:p-6" aria-busy="true" aria-label="Loading document">
      <Skeleton className="h-7 w-72" /><Skeleton className="h-[60svh] w-full" />
    </div>
  );
  return (
    <div className="h-[calc(100svh-var(--header-height))] min-h-[28rem]">
      {/* Remount when the URL target changes (a citation opened from elsewhere). */}
      <Reader key={`${doc.document_id}?${params.toString()}`} doc={doc} initialPage={page} initialBlock={block} initialConversationId={conversation}
        initialSource={arrival.source} initialSelection={arrival.selection}
        onFocusModeChange={onFocusMode}
        onPosition={(current, pages) => recordReading(doc.document_id, { page: current, pages })} />
    </div>
  );
}
