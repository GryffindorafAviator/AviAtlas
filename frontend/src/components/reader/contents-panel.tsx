import { useEffect, useMemo, useState } from 'react';
import { ListTree } from 'lucide-react';
import type { ContentBlock } from '@/api';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { loadOutline, type OutlineItem, type PdfDocument } from '@/lib/pdf';
import { cn } from 'cn';

type Entry = { key: string; title: string; depth: number; page: number | null; blockId?: string };

function flatten(items: OutlineItem[], depth = 0, prefix = ''): Entry[] {
  return items.flatMap((item, i) => [
    { key: `${prefix}${i}`, title: item.title, depth, page: item.page },
    ...flatten(item.items, depth + 1, `${prefix}${i}.`),
  ]);
}

function NoContents({ text }: { text: string }) {
  return (
    <Empty className="border-0 p-6">
      <EmptyHeader>
        <EmptyMedia variant="icon"><ListTree /></EmptyMedia>
        <EmptyTitle className="text-sm">No table of contents</EmptyTitle>
        <EmptyDescription className="text-xs">{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** PDF bookmarks, or headings of a text document. The section containing the current page is marked. */
export function ContentsPanel({ pdf, blocks, page, onPage, onBlock }: {
  pdf: PdfDocument | null; blocks: ContentBlock[] | null; page: number;
  onPage: (page: number) => void; onBlock: (blockId: string) => void;
}) {
  const [outline, setOutline] = useState<OutlineItem[] | null>(null);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    loadOutline(pdf).then(items => { if (active) setOutline(items); }).catch(() => { if (active) setOutline([]); });
    return () => { active = false; };
  }, [pdf]);

  const entries = useMemo<Entry[] | null>(() => {
    if (blocks) return blocks.filter(b => b.type === 'heading').map(b => ({ key: b.block_id, title: b.content, depth: 0, page: null, blockId: b.block_id }));
    return outline && flatten(outline);
  }, [blocks, outline]);
  // The last bookmark at or before the current page is the section being read.
  const current = useMemo(() => entries?.reduce<string | null>((found, e) => e.page != null && e.page <= page ? e.key : found, null), [entries, page]);

  if (!entries) return <div className="flex flex-col gap-2 p-3" aria-busy="true">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-5" />)}</div>;
  if (!entries.length) return <NoContents text={blocks ? 'This document has no headings.' : 'This PDF has no bookmarks. Use Pages or Search to move around.'} />;
  return (
    <nav aria-label="Table of contents" className="p-2">
      <ul className="flex flex-col">
        {entries.map(e => (
          <li key={e.key}>
            <button type="button" disabled={!e.blockId && e.page == null} aria-current={e.key === current ? 'location' : undefined}
              onClick={() => e.blockId ? onBlock(e.blockId) : e.page && onPage(e.page)}
              style={{ paddingLeft: `${0.5 + e.depth * 0.875}rem` }}
              className={cn('flex w-full items-baseline gap-2 rounded-md py-1.5 pr-2 text-left text-sm text-foreground/85 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50',
                e.depth === 0 && 'font-medium', e.key === current && 'bg-accent text-accent-foreground')}>
              <span className="min-w-0 flex-1 break-words">{e.title}</span>
              {e.page != null && <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{e.page}</span>}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
