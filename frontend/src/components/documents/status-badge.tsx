import { CircleAlert, CircleCheck, CircleDashed, LoaderCircle, Trash2 } from 'lucide-react';
import type { Doc } from '@/api';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/** The four processing states of ui-design.md §5.2, each with an icon and text so colour is never the only signal. */
export function documentState(doc: Pick<Doc, 'status' | 'chunks_count'>) {
  switch (doc.status) {
    case 'indexed': return { kind: 'ready', label: 'Ready', icon: CircleCheck } as const;
    case 'failed': return { kind: 'failed', label: 'Failed', icon: CircleAlert } as const;
    case 'uploaded': return { kind: 'pending', label: 'Pending', icon: CircleDashed } as const;
    case 'deleting': return { kind: 'processing', label: 'Deleting', icon: Trash2 } as const;
    default: {
      // A reprocessing document keeps serving its previous index.
      if (doc.chunks_count > 0) return { kind: 'processing', label: 'Reprocessing', icon: LoaderCircle, hint: 'Still searchable with the previous version' } as const;
      const label = doc.status === 'queued' ? 'Queued' : doc.status === 'parsing' ? 'Parsing' : doc.status === 'indexing' ? 'Indexing' : doc.status;
      return { kind: 'processing', label, icon: LoaderCircle } as const;
    }
  }
}

const tone = {
  ready: 'text-success border-success/30',
  failed: 'text-destructive border-destructive/30',
  pending: 'text-muted-foreground',
  processing: 'text-foreground',
};

export function StatusBadge({ doc, className }: { doc: Pick<Doc, 'status' | 'chunks_count'>; className?: string }) {
  const state = documentState(doc);
  return (
    <Badge variant="outline" className={cn('gap-1 font-normal', tone[state.kind], className)} title={'hint' in state ? state.hint : undefined}>
      <state.icon aria-hidden="true" className={cn(state.icon === LoaderCircle && 'motion-safe:animate-spin')} />
      {state.label}
    </Badge>
  );
}
