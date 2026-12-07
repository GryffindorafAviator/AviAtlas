import { pdfjs } from 'react-pdf';
import type { BBox, Source } from '@/api';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

/** The loaded document as react-pdf hands it to `onLoadSuccess`. */
export type PdfDocument = Parameters<NonNullable<import('react-pdf').DocumentProps['onLoadSuccess']>>[0];
export type OutlineItem = { title: string; page: number | null; items: OutlineItem[] };

type RawOutline = { title: string; dest: string | unknown[] | null; items: RawOutline[] };

async function destinationPage(pdf: PdfDocument, dest: RawOutline['dest']) {
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    const ref = explicit?.[0];
    if (ref == null) return null;
    // A destination points at a page either by reference or (rarely) by zero-based index.
    return (typeof ref === 'number' ? ref : await pdf.getPageIndex(ref as Parameters<PdfDocument['getPageIndex']>[0])) + 1;
  } catch { return null; }
}

/** The PDF's bookmarks with resolved page numbers; empty when the file has none. */
export async function loadOutline(pdf: PdfDocument): Promise<OutlineItem[]> {
  const resolve = (items: RawOutline[]): Promise<OutlineItem[]> => Promise.all(items.map(async item => ({
    title: item.title.trim() || 'Untitled', page: await destinationPage(pdf, item.dest), items: await resolve(item.items ?? []),
  })));
  return resolve(((await pdf.getOutline()) ?? []) as RawOutline[]);
}

/** Regions a source covers on one page, for highlighting. */
export function sourceBoxes(source: Pick<Source, 'provenance'>, page: number): BBox[] {
  return source.provenance.filter(p => p.page_number === page && p.bbox).map(p => p.bbox!);
}
