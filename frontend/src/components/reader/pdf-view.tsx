import { useEffect, useRef, type KeyboardEvent, type Ref } from 'react';
import { Document, Page } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import type { BBox } from '@/api';
import type { PdfDocument } from '@/lib/pdf';

export type Highlight = { page: number; boxes: BBox[]; key: number };

function Region({ box, first }: { box: BBox; first: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (first) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); }, [first]);
  return (
    <div ref={ref} aria-hidden="true" className="pointer-events-none absolute z-10 rounded-sm bg-highlight/20 ring-2 ring-highlight/70"
      style={{ left: `${box.x0 * 100}%`, top: `${box.y0 * 100}%`, width: `${(box.x1 - box.x0) * 100}%`, height: `${(box.y1 - box.y0) * 100}%` }} />
  );
}

/** One PDF page at a time. Arrow keys turn pages while the page area has focus. */
export function PdfView({ documentId, page, width, highlight, stageRef, onLoad, onPageSize, onSelect, onTurn }: {
  documentId: string; page: number; width: number; highlight: Highlight | null; stageRef: Ref<HTMLDivElement>;
  onLoad: (pdf: PdfDocument) => void; onPageSize: (size: { width: number; height: number }) => void;
  onSelect: () => void; onTurn: (delta: number) => void;
}) {
  function keyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); onTurn(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); onTurn(1); }
  }
  const boxes = highlight?.page === page ? highlight.boxes : [];
  return (
    <div ref={stageRef} tabIndex={0} role="region" aria-label={`Page ${page}`} aria-keyshortcuts="ArrowLeft ArrowRight"
      onMouseUp={onSelect} onKeyUp={onSelect} onKeyDown={keyDown}
      className="min-h-0 flex-1 overflow-auto bg-muted/70 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:p-6">
      {/* Links inside the PDF (references, contents) turn to their page. */}
      <Document file={`/api/v1/documents/${documentId}/file`} onLoadSuccess={onLoad} onItemClick={({ pageNumber }) => onTurn(pageNumber - page)}
        loading={<p className="py-16 text-center text-sm text-muted-foreground">Opening PDF…</p>}
        error={<p role="alert" className="py-16 text-center text-sm text-destructive">Couldn’t open the PDF. Check that the original file still exists, then reopen the document.</p>}>
        <Page pageNumber={page} width={width} className="mx-auto w-fit bg-white shadow-md ring-1 ring-foreground/10"
          onLoadSuccess={p => onPageSize({ width: p.originalWidth, height: p.originalHeight })}
          loading={<div className="bg-white" style={{ width, height: width * 1.3 }} />}
          error={<p role="alert" className="py-16 text-center text-sm text-destructive">This page failed to render. Try another page.</p>}>
          {boxes.map((box, i) => <Region key={`${highlight!.key}-${i}`} box={box} first={i === 0} />)}
        </Page>
      </Document>
    </div>
  );
}
