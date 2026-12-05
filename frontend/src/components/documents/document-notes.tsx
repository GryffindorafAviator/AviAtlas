import { CircleAlert } from 'lucide-react';
import type { Collection, Doc } from '@/api';
import { Badge } from '@/components/ui/badge';
import { plural } from '@/lib/format';

/** Collection chips plus anything about the document that needs attention: OCR, old chunker, corrections, errors. */
export function DocumentNotes({ doc, collections }: { doc: Doc; collections: Collection[] }) {
  const groups = collections.filter(c => doc.collection_ids?.includes(c.collection_id));
  const notes = [
    doc.ocr_page_count ? `OCR · ${plural(doc.ocr_page_count, 'page')} (may contain recognition errors)` : null,
    doc.needs_reprocess ? 'Processed with an older chunker; reprocess for better tables and formulas' : null,
    doc.edited_chunks || doc.excluded_chunks ? `${doc.edited_chunks ?? 0} edited · ${doc.excluded_chunks ?? 0} excluded chunks` : null,
  ].filter(Boolean);
  if (!groups.length && !notes.length && !doc.pending_corrections && !doc.last_error) return null;
  return (
    <div className="flex flex-col gap-1">
      {!!groups.length && <div className="flex flex-wrap gap-1">{groups.map(c => <Badge key={c.collection_id} variant="secondary" className="font-normal">{c.name}</Badge>)}</div>}
      {notes.map(n => <p key={n} className="text-xs text-muted-foreground">{n}</p>)}
      {!!doc.pending_corrections && <p className="text-xs text-warning">{plural(doc.pending_corrections, 'correction')} to review in Reader → Chunks</p>}
      {doc.last_error && <p className="flex items-start gap-1 text-xs break-words text-destructive"><CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />{doc.last_error}</p>}
    </div>
  );
}
