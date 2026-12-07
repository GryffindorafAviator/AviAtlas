import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Download, File, GalleryVertical, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import type { PageLayout, Zoom } from '@/lib/preferences';
export type { Zoom };
export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** Icon button with a tooltip; the label is also its accessible name. */
export function ToolButton({ label, shortcut, children, ...props }: ComponentProps<typeof Button> & { label: string; shortcut?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} {...props}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}{shortcut && <span className="ml-1.5 text-background/70">{shortcut}</span>}</TooltipContent>
    </Tooltip>
  );
}

function PageInput({ page, pages, onJump }: { page: number; pages: number; onJump: (page: number) => void }) {
  const [draft, setDraft] = useState(String(page));
  useEffect(() => setDraft(String(page)), [page]);
  const commit = () => { const n = Number(draft); if (n) onJump(n); else setDraft(String(page)); };
  return (
    <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <input aria-label="Page number" type="number" inputMode="numeric" min={1} max={pages || 1} value={draft}
        onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); }}
        className="h-7 w-12 rounded-md border border-input bg-card px-1 text-center font-mono text-sm text-foreground tabular-nums [appearance:textfield] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-inner-spin-button]:appearance-none" />
      <span className="font-mono tabular-nums">/ {pages || '—'}</span>
    </label>
  );
}

/** Page navigation and zoom for PDFs. */
export function PdfControls({ page, pages, onJump, zoom, percent, onZoom, layout, onLayout, compact = false }: {
  page: number; pages: number; onJump: (page: number) => void; zoom: Zoom; percent: number | null; onZoom: (zoom: Zoom) => void;
  layout: PageLayout; onLayout: (layout: PageLayout) => void; compact?: boolean;
}) {
  const step = (direction: 1 | -1) => {
    const current = (percent ?? 100) / 100;
    const next = direction > 0 ? ZOOM_STEPS.find(s => s > current + 0.01) : [...ZOOM_STEPS].reverse().find(s => s < current - 0.01);
    if (next) onZoom({ scale: next });
  };
  const fitLabel = 'fit' in zoom ? (zoom.fit === 'width' ? 'Fit width' : 'Fit page') : null;
  return (
    <div className="flex items-center gap-1">
      <ToolButton label="Previous page" shortcut="←" disabled={page <= 1} onClick={() => onJump(page - 1)}><ChevronLeft /></ToolButton>
      <PageInput page={page} pages={pages} onJump={onJump} />
      <ToolButton label="Next page" shortcut="→" disabled={!pages || page >= pages} onClick={() => onJump(page + 1)}><ChevronRight /></ToolButton>
      <Separator orientation="vertical" className="mx-1 h-4! data-vertical:self-center" />
      {!compact && <ToolButton label="Zoom out" disabled={percent != null && percent <= ZOOM_STEPS[0] * 100} onClick={() => step(-1)}><ZoomOut /></ToolButton>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={`Zoom: ${fitLabel ?? `${percent ?? 100}%`}`} className="min-w-16 gap-0.5 px-1.5 font-mono tabular-nums">
            {percent != null ? `${percent}%` : '—'}<ChevronDown data-icon="inline-end" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="w-40">
          <DropdownMenuGroup>
            {(['width', 'page'] as const).map(fit => (
              <DropdownMenuItem key={fit} onSelect={() => onZoom({ fit })}>
                {fit === 'width' ? 'Fit width' : 'Fit page'}
                {'fit' in zoom && zoom.fit === fit && <Check className="ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {ZOOM_STEPS.map(s => (
              <DropdownMenuItem key={s} onSelect={() => onZoom({ scale: s })} className="font-mono tabular-nums">
                {s * 100}%{'scale' in zoom && zoom.scale === s && <Check className="ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {!compact && <ToolButton label="Zoom in" disabled={percent != null && percent >= ZOOM_STEPS.at(-1)! * 100} onClick={() => step(1)}><ZoomIn /></ToolButton>}
      <Separator orientation="vertical" className="mx-1 h-4! data-vertical:self-center" />
      <ToolButton label={layout === 'continuous' ? 'Show one page at a time' : 'Scroll through all pages'} aria-pressed={layout === 'continuous'}
        onClick={() => onLayout(layout === 'continuous' ? 'single' : 'continuous')}>
        {layout === 'continuous' ? <GalleryVertical /> : <File />}
      </ToolButton>
    </div>
  );
}

export function DownloadButton({ documentId, filename }: { documentId: string; filename: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" asChild>
          <a href={`/api/v1/documents/${documentId}/file`} download={filename} aria-label="Download original"><Download /></a>
        </Button>
      </TooltipTrigger>
      <TooltipContent>Download original</TooltipContent>
    </Tooltip>
  );
}

/** Title on the left, panel and mode toggles at the ends; document controls inline, or on a second row when `stacked`. */
export function ReaderToolbar({ title, meta, start, controls, end, stacked = false }: {
  title: string; meta?: string; start?: ReactNode; controls?: ReactNode; end?: ReactNode; stacked?: boolean;
}) {
  return (
    <div className="shrink-0 border-b bg-card">
      <div className="flex h-11 items-center gap-2 px-2">
        {start}
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h1 className="truncate text-sm font-semibold" title={title}>{title}</h1>
          {meta && <span className="hidden shrink-0 text-xs text-muted-foreground @2xl:inline">{meta}</span>}
        </div>
        {!stacked && controls}
        <div className="flex items-center gap-0.5">{end}</div>
      </div>
      {stacked && controls && <div className="flex h-10 items-center justify-center border-t px-2">{controls}</div>}
    </div>
  );
}
