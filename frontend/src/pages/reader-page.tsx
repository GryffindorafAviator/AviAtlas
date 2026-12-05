import { useEffect } from 'react';
import { FileX, LibraryBig } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { formatNames } from '@/api';
import { Reader } from '@/Reader';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { useDocument } from '@/hooks/use-document';
import { plural } from '@/lib/format';
import { recordReading } from '@/lib/reading';

export function ReaderPage() {
  const { documentId } = useParams();
  const [params] = useSearchParams();
  const { doc, error } = useDocument(documentId);
  const page = Math.max(1, Number(params.get('page')) || 1), block = params.get('block') ?? undefined;
  const conversation = params.get('conversation') ?? undefined;
  // Remember the visit on this device for Home → Continue reading.
  useEffect(() => { if (doc) recordReading(doc.document_id); }, [doc?.document_id]);

  if (error && !doc) return (
    <Empty className="m-6 border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><FileX /></EmptyMedia>
        <EmptyTitle>Couldn’t open this document</EmptyTitle>
        <EmptyDescription>{error}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button asChild variant="outline"><Link to="/library"><LibraryBig data-icon="inline-start" />Back to Library</Link></Button></EmptyContent>
    </Empty>
  );
  if (!doc) return (
    <div className="flex flex-col gap-4 p-4 md:p-6" aria-busy="true" aria-label="Loading document">
      <Skeleton className="h-7 w-72" /><Skeleton className="h-[60svh] w-full" />
    </div>
  );
  return (
    <div className="flex h-[calc(100svh-var(--header-height))] min-h-0 flex-col gap-4 overflow-y-auto p-4 md:p-6">
      <PageHeader title={doc.title || doc.filename}
        description={[formatNames[doc.source_format ?? 'pdf'], doc.page_count ? plural(doc.page_count, 'page') : null].filter(Boolean).join(' · ')} />
      {/* Remount when the URL target changes (a citation opened from elsewhere). */}
      <Reader key={`${doc.document_id}?${params.toString()}`} doc={doc} initialPage={page} initialBlock={block} initialConversationId={conversation}
        onPosition={(current, pages) => recordReading(doc.document_id, { page: current, pages })} />
    </div>
  );
}
