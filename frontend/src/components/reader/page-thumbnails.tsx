import { useEffect, useRef, useState } from 'react';
import { Page } from 'react-pdf';
import type { PdfDocument } from '@/lib/pdf';
import { cn } from 'cn';

const WIDTH = 112;

/** Page previews, rendered only once scrolled near so long scans stay light. The current page is kept in view. */
export function PageThumbnails({ pdf, pages, page, ratio, onPage }: {
  pdf: PdfDocument; pages: number; page: number; ratio: number; onPage: (page: number) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [seen, setSeen] = useState<Set<number>>(() => new Set([page]));
  useEffect(() => {
    const root = list.current?.closest('[data-scroll-root]') ?? null;
    if (!list.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(e => e.isIntersecting).map(e => Number((e.target as HTMLElement).dataset.page));
      if (visible.length) setSeen(prev => new Set([...prev, ...visible]));
    }, { root, rootMargin: '400px 0px' });
    list.current.querySelectorAll('[data-page]').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [pages]);
  useEffect(() => {
    list.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [page]);

  return (
    <ol ref={list} aria-label="Pages" className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-x-3 gap-y-4 p-3">
      {Array.from({ length: pages }, (_, i) => i + 1).map(n => (
        <li key={n} data-page={n} className="flex justify-center">
          <button type="button" onClick={() => onPage(n)} aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined}
            className="group flex flex-col items-center gap-1.5 rounded-md p-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            <span style={{ width: WIDTH, height: Math.round(WIDTH * ratio) }}
              className={cn('block overflow-hidden bg-white shadow-sm ring-1 ring-foreground/15 transition-shadow group-hover:ring-foreground/40',
                n === page && 'ring-2 ring-primary group-hover:ring-primary')}>
              {seen.has(n) && <Page pdf={pdf} pageNumber={n} width={WIDTH} renderTextLayer={false} renderAnnotationLayer={false} loading={null} error={null} />}
            </span>
            <span className={cn('font-mono text-xs tabular-nums text-muted-foreground', n === page && 'font-medium text-foreground')}>{n}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
