import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { Document, Page } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import type { BBox } from '@/api';
import type { PdfDocument } from '@/lib/pdf';
import type { PageLayout } from '@/lib/preferences';

export type Highlight = { page: number; boxes: BBox[]; key: number };

const LETTER = 11 / 8.5; // height/width before a page reports its size
const NEARBY = '200% 0px'; // pages within two screens of the view are rendered
const pageClass = 'mx-auto w-fit bg-white shadow-md ring-1 ring-foreground/10';
const failed = <p role="alert" className="py-16 text-center text-sm text-destructive">This page failed to render. Try another page.</p>;

function Region({ box, first }: { box: BBox; first: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (first) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); }, [first]);
  return (
    <div ref={ref} aria-hidden="true" data-highlight={first || undefined} className="pointer-events-none absolute z-10 rounded-sm bg-highlight/20 ring-2 ring-highlight/70"
      style={{ left: `${box.x0 * 100}%`, top: `${box.y0 * 100}%`, width: `${(box.x1 - box.x0) * 100}%`, height: `${(box.y1 - box.y0) * 100}%` }} />
  );
}

const regions = (highlight: Highlight | null, n: number) =>
  highlight?.page === n ? highlight.boxes.map((box, i) => <Region key={`${highlight.key}-${i}`} box={box} first={i === 0} />) : null;

/**
 * Every page in one column. Only pages near the view are rendered; the rest are placeholders of the same size,
 * so long scans stay light. Scrolling reports the page under the upper third of the view; a page set from
 * outside (toolbar, contents, citations) scrolls into view.
 */
function ContinuousPages({ pages, page, width, highlight, stage, onPage, onPageSize }: {
  pages: number; page: number; width: number; highlight: Highlight | null; stage: HTMLDivElement | null;
  onPage: (page: number) => void; onPageSize: (size: { width: number; height: number }) => void;
}) {
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const [seen, setSeen] = useState<Set<number>>(new Set());
  const shown = useRef(-1); // the page currently scrolled to; a different `page` came from elsewhere
  // After a jump, keep that page in place while sizes settle (width measured, pages rendered), until the reader scrolls.
  const pinned = useRef<number | null>(null);
  const column = useRef<HTMLDivElement>(null);
  const observable = typeof IntersectionObserver !== 'undefined';
  // Pages in one document are usually the same shape, so any measured page is the best guess for the rest.
  const fallback = ratios[page] ?? Object.values(ratios)[0] ?? LETTER;
  const align = (n: number) => {
    const slot = stage?.querySelector(`[data-page="${n}"]`);
    const mark = slot?.querySelector('[data-highlight]');
    if (mark) mark.scrollIntoView?.({ block: 'center' }); else slot?.scrollIntoView?.({ block: 'start' });
  };

  // Which pages to render: those near the view, or (without IntersectionObserver) a window around the page.
  useEffect(() => {
    if (!stage || !pages || !observable) return;
    const observer = new IntersectionObserver(entries => setSeen(prev => {
      const next = new Set(prev);
      for (const e of entries) { const n = Number((e.target as HTMLElement).dataset.page); if (e.isIntersecting) next.add(n); else next.delete(n); }
      return next;
    }), { root: stage, rootMargin: NEARBY });
    stage.querySelectorAll('[data-page]').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [stage, pages]);
  const near = useMemo(() => observable ? seen : new Set([page - 1, page, page + 1, page + 2]), [observable, seen, page]);

  // Report the page being read as the view scrolls.
  useEffect(() => {
    if (!stage || !pages) return;
    let frame = 0;
    const update = () => {
      if (pinned.current !== null) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const line = stage.scrollTop + stage.clientHeight / 3;
        const slots = stage.querySelectorAll<HTMLElement>('[data-page]');
        let lo = 0, hi = slots.length - 1, found = 0;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (slots[mid].offsetTop <= line) { found = mid; lo = mid + 1; } else hi = mid - 1; }
        const current = found + 1;
        if (current !== shown.current) { shown.current = current; onPage(current); }
      });
    };
    // Only the reader's own scrolling releases a pinned page; programmatic scrolls don't.
    const release = () => { pinned.current = null; };
    const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    stage.addEventListener('scroll', update, { passive: true });
    inputs.forEach(e => stage.addEventListener(e, release, { passive: true }));
    return () => {
      stage.removeEventListener('scroll', update); cancelAnimationFrame(frame);
      inputs.forEach(e => stage.removeEventListener(e, release));
    };
  }, [stage, pages]);

  // Zooming changes every page's height; keep the page being read in place.
  useEffect(() => { if (shown.current > 0) pinned.current = shown.current; }, [width]);

  // While pinned, re-align whenever the column changes size.
  useEffect(() => {
    if (!column.current) return;
    const observer = new ResizeObserver(() => { if (pinned.current !== null) align(pinned.current); });
    observer.observe(column.current);
    return () => observer.disconnect();
  }, [stage, pages]);

  // Go to a page chosen elsewhere (and to the opening page once the document is laid out).
  useEffect(() => {
    if (!stage || !pages || page === shown.current) return;
    shown.current = page; pinned.current = page;
    align(page);
  }, [page, pages, stage]);

  return (
    <div ref={column} className="flex flex-col items-center gap-4">
      {Array.from({ length: pages }, (_, i) => i + 1).map(n => {
        const height = Math.round(width * (ratios[n] ?? fallback));
        return (
          <div key={n} data-page={n} className="scroll-mt-4" style={{ width, minHeight: height }}>
            {near.has(n) ? (
              <Page pageNumber={n} width={width} className={pageClass}
                onLoadSuccess={p => {
                  setRatios(r => r[n] ? r : { ...r, [n]: p.originalHeight / p.originalWidth });
                  if (n === page || n === 1) onPageSize({ width: p.originalWidth, height: p.originalHeight });
                }}
                loading={<div className="bg-white" style={{ width, height }} />} error={failed}>
                {regions(highlight, n)}
              </Page>
            ) : <div aria-hidden="true" className="bg-white/70 ring-1 ring-foreground/5" style={{ width, height }} />}
          </div>
        );
      })}
    </div>
  );
}

/** The PDF in either layout. Arrow keys turn pages while the page area has focus. */
export function PdfView({ documentId, layout, page, pages, width, highlight, stage, stageRef, onLoad, onPageSize, onSelect, onTurn, onPage }: {
  documentId: string; layout: PageLayout; page: number; pages: number; width: number; highlight: Highlight | null;
  stage: HTMLDivElement | null; stageRef: Ref<HTMLDivElement>;
  onLoad: (pdf: PdfDocument) => void; onPageSize: (size: { width: number; height: number }) => void;
  onSelect: () => void; onTurn: (delta: number) => void; onPage: (page: number) => void;
}) {
  function keyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); onTurn(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); onTurn(1); }
  }
  return (
    <div ref={stageRef} tabIndex={0} role="region" aria-label={`Page ${page}`} aria-keyshortcuts="ArrowLeft ArrowRight"
      onMouseUp={onSelect} onKeyUp={onSelect} onKeyDown={keyDown}
      className="relative min-h-0 flex-1 overflow-auto bg-muted/70 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:p-6">
      {/* Links inside the PDF (references, contents) go to their page. */}
      <Document file={`/api/v1/documents/${documentId}/file`} onLoadSuccess={onLoad} onItemClick={({ pageNumber }) => onPage(pageNumber)}
        loading={<p className="py-16 text-center text-sm text-muted-foreground">Opening PDF…</p>}
        error={<p role="alert" className="py-16 text-center text-sm text-destructive">Couldn’t open the PDF. Check that the original file still exists, then reopen the document.</p>}>
        {layout === 'continuous'
          ? <ContinuousPages pages={pages} page={page} width={width} highlight={highlight} stage={stage} onPage={onPage} onPageSize={onPageSize} />
          : (
            <Page pageNumber={page} width={width} className={pageClass}
              onLoadSuccess={p => onPageSize({ width: p.originalWidth, height: p.originalHeight })}
              loading={<div className="bg-white" style={{ width, height: width * LETTER }} />} error={failed}>
              {regions(highlight, page)}
            </Page>
          )}
      </Document>
    </div>
  );
}
