import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, Focus, Highlighter, ListTree, MessagesSquare, Minimize2, NotebookPen, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { useDefaultLayout, usePanelRef } from 'react-resizable-panels';
import { Assistant } from './Assistant';
import { ChunkEditor } from './ChunkEditor';
import { canAsk, createNote, formatNames, noteSource, sourcePage, type Chunk, type Doc, type Note, type Selection, type Source } from './api';
import { toast } from 'sonner';
import { ContentsPanel } from '@/components/reader/contents-panel';
import { DocumentSearch } from '@/components/reader/document-search';
import { NotesPanel } from '@/components/reader/notes-panel';
import { PageThumbnails } from '@/components/reader/page-thumbnails';
import { PdfView, type Highlight } from '@/components/reader/pdf-view';
import { DownloadButton, PdfControls, ReaderToolbar, ToolButton, type Zoom } from '@/components/reader/reader-toolbar';
import { TextView, blockElementId, useDocumentContent } from '@/components/reader/text-view';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useElementSize } from '@/hooks/use-element-size';
import { plural } from '@/lib/format';
import { sourceBoxes, type PdfDocument } from '@/lib/pdf';
import { readPageLayout, readZoom, setPageLayout, setZoomPreference, type PageLayout } from '@/lib/preferences';
import { cn } from 'cn';

const MAX_SELECTION = 2000;
const statusNames: Record<string, string> = { uploaded: 'Pending', queued: 'Queued', parsing: 'Parsing', indexing: 'Indexing', indexed: 'Ready', failed: 'Failed', deleting: 'Deleting' };
const NARROW = 768;

/** Selected text inside `box`, normalized and capped, or null. */
function selectedText(box: HTMLElement | null) {
  const selected = window.getSelection(), text = selected?.toString().replace(/\s+/g, ' ').trim();
  if (!text || !selected?.anchorNode || !box?.contains(selected.anchorNode)) return null;
  return text.slice(0, MAX_SELECTION);
}

/** Rendered page width for a zoom mode, given the free space in the page area. */
function pageWidth(zoom: Zoom, stage: { width: number; height: number }, page: { width: number; height: number } | null) {
  if ('scale' in zoom) return (page?.width ?? 612) * zoom.scale;
  if (!stage.width) return 600;
  if (zoom.fit === 'page' && page && stage.height) return Math.min(stage.width, stage.height * page.width / page.height);
  return stage.width;
}

/** Left panel: contents, page thumbnails (PDF), and search within the document. */
function Navigator({ tab, onTab, isPdf, pdf, pages, page, ratio, content, ready, documentId, onPage, onBlock, onHit }: {
  tab: string; onTab: (tab: string) => void; isPdf: boolean; pdf: PdfDocument | null; pages: number; page: number; ratio: number;
  content: ReturnType<typeof useDocumentContent>; ready: boolean; documentId: string;
  onPage: (page: number) => void; onBlock: (blockId: string) => void; onHit: (hit: Source) => void;
}) {
  const pane = 'min-h-0 flex-1 overflow-y-auto data-[state=inactive]:hidden';
  return (
    <Tabs value={tab} onValueChange={onTab} className="h-full min-h-0 min-w-0 gap-0 overflow-x-hidden bg-sidebar">
      <div className="flex h-11 shrink-0 items-center border-b px-2">
        <TabsList variant="line" aria-label="Navigate document" className="h-full">
          <TabsTrigger value="contents">Contents</TabsTrigger>
          {isPdf && <TabsTrigger value="pages">Pages</TabsTrigger>}
          <TabsTrigger value="search">Search</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="contents" forceMount data-scroll-root className={pane}>
        <ContentsPanel pdf={isPdf ? pdf : null} blocks={isPdf ? null : content.blocks ?? (content.error || !content.ready ? [] : null)} page={page} onPage={onPage} onBlock={onBlock} />
      </TabsContent>
      {isPdf && (
        <TabsContent value="pages" data-scroll-root className={pane}>
          {pdf && <PageThumbnails pdf={pdf} pages={pages} page={page} ratio={ratio} onPage={onPage} />}
        </TabsContent>
      )}
      <TabsContent value="search" forceMount className={pane}>
        <DocumentSearch documentId={documentId} ready={ready} onOpen={onHit} />
      </TabsContent>
    </Tabs>
  );
}

export function Reader({ doc, initialPage = 1, initialBlock, initialConversationId, initialSource, initialSelection, onPosition, onFocusModeChange }: {
  doc: Doc; initialPage?: number; initialBlock?: string; initialConversationId?: string;
  /** Outlined once the document opens (a search hit or citation from elsewhere). */
  initialSource?: Source;
  /** Attached to the Ask composer on arrival ("Ask about this"). */
  initialSelection?: Selection;
  /** Called with the current PDF page and page count whenever either changes. */
  onPosition?: (page: number, pages: number) => void;
  /** Focus mode hides the reader's side panels; the page can also hide app chrome. */
  onFocusModeChange?: (on: boolean) => void;
}) {
  const isPdf = (doc.source_format ?? 'pdf') === 'pdf', ready = canAsk(doc);
  const [page, setPage] = useState(initialPage), [pages, setPages] = useState(0);
  const [pdf, setPdf] = useState<PdfDocument | null>(null), [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoomState] = useState<Zoom>(readZoom);
  const [layout, setLayoutState] = useState<PageLayout>(readPageLayout);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [cited, setCited] = useState<string[]>(initialBlock ? [initialBlock] : []);
  const [selection, setSelection] = useState<Selection | null>(initialSelection ?? null);
  const [noteDraft, setNoteDraft] = useState<Selection | null>(null), [notesVersion, setNotesVersion] = useState(0);
  const [sideTab, setSideTab] = useState('ask'), [navTab, setNavTab] = useState('contents');
  const [leftOpen, setLeftOpen] = useState(true), [rightOpen, setRightOpen] = useState(true);
  const [focusMode, setFocusMode] = useState(false), [narrowPane, setNarrowPane] = useState<'document' | 'side'>('document');
  const [navSheet, setNavSheet] = useState(false);
  const [rootRef, rootSize] = useElementSize<HTMLDivElement>();
  const [stageRef, stageSize, stage] = useElementSize<HTMLDivElement>();
  const left = usePanelRef(), right = usePanelRef();
  const beforeFocus = useRef({ left: true, right: true });
  const content = useDocumentContent(doc, !isPdf);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: 'aviatlas-reader', storage: localStorage, onlySaveAfterUserInteractions: true });
  const narrow = rootSize.width > 0 && rootSize.width < NARROW;

  useEffect(() => { if (pages && page > pages) setPage(pages); }, [pages, page]);
  // Outline an arriving source once the PDF knows its page count (text documents use `initialBlock`).
  const arrived = useRef(false);
  useEffect(() => {
    if (!initialSource || arrived.current || !isPdf || !pages) return;
    arrived.current = true;
    openSource(initialSource);
  }, [pages]);
  useEffect(() => { if (isPdf && pages && page <= pages) onPosition?.(page, pages); }, [isPdf, page, pages]);
  // A new page starts at its top; a highlight on it scrolls itself into view once rendered.
  useEffect(() => { if (isPdf && layout === 'single') stage?.scrollTo?.({ top: 0 }); }, [page]);
  useEffect(() => { onFocusModeChange?.(focusMode); }, [focusMode]);
  useEffect(() => {
    if (!focusMode) return;
    const exit = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) toggleFocus(); };
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  });

  const jump = (p: number) => { if (pages) setPage(Math.max(1, Math.min(pages, p))); };
  function setZoom(next: Zoom) { setZoomState(next); setZoomPreference(next); }
  function setLayout(next: PageLayout) { setLayoutState(next); setPageLayout(next); }
  const width = Math.max(120, Math.floor(pageWidth(zoom, stageSize, pageSize)));
  const percent = pageSize && (stageSize.width || 'scale' in zoom) ? Math.round(width / pageSize.width * 100) : null;

  const askVisible = narrow ? narrowPane === 'side' && sideTab === 'ask' : rightOpen && sideTab === 'ask';
  function showAsk() {
    setSideTab('ask');
    if (narrow) setNarrowPane('side'); else open(right);
  }
  function showSide(tab: string) {
    setSideTab(tab);
    if (narrow) setNarrowPane('side'); else open(right);
  }
  async function highlightSelection() {
    if (!selection) return;
    try {
      const note = await createNote({ kind: 'highlight', document_id: doc.document_id, text: selection.text, page_number: selection.page_number });
      setNotesVersion(v => v + 1);
      window.getSelection()?.removeAllRanges(); setSelection(null);
      toast.success(note.source_status === 'unanchored' ? 'Highlight saved (linked to the page only)' : 'Highlight saved to Notebook');
    } catch (e) { toast.error((e as Error).message); }
  }
  function noteOnSelection() {
    if (!selection) return;
    setNoteDraft(selection); setSelection(null);
    showSide('notes');
  }
  function openNote(note: Note) {
    const source = noteSource(note);
    if (isPdf && !source.provenance.length && source.page_range) { if (narrow) setNarrowPane('document'); jump(source.page_range[0]); }
    else openSource(source);
  }
  function captureSelection() {
    const text = selectedText(stage);
    if (!text) return;
    // In the continuous layout the selection may be on a page other than the one being reported.
    const anchor = window.getSelection()?.anchorNode, slot = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest<HTMLElement>('[data-page]');
    const onPage = Number(slot?.dataset.page) || page;
    setSelection({ text, document_id: doc.document_id, ...(isPdf ? { page_number: onPage } : {}) });
    if (!narrow && rightOpen && sideTab !== 'notes') setSideTab('ask');
  }
  /** Go to where a source or search hit came from and mark it there. */
  function openSource(source: Source, p = sourcePage(source)) {
    if (narrow) { setNarrowPane('document'); setNavSheet(false); }
    if (isPdf) {
      if (!p) return;
      jump(p);
      setHighlight({ page: p, boxes: sourceBoxes(source, p), key: Date.now() });
    } else if (source.block_ids?.length) setCited([...source.block_ids]);
  }
  function locate(chunk: Chunk) {
    if (narrow) setNarrowPane('document');
    if (isPdf) { if (chunk.page_range) jump(chunk.page_range[0]); }
    else setCited([...chunk.block_ids]);
  }
  function goToPage(p: number) { jump(p); setNavSheet(false); }
  function goToBlock(id: string) {
    setNavSheet(false);
    requestAnimationFrame(() => document.getElementById(blockElementId(id))?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
  }
  /** Open a side panel; when there is no room for both, the other side panel folds away. */
  function open(panel: typeof left) {
    panel.current?.expand();
    if (panel.current?.isCollapsed()) { (panel === left ? right : left).current?.collapse(); panel.current?.expand(); }
  }
  function toggle(panel: typeof left, isOpen: boolean) {
    if (isOpen) panel.current?.collapse(); else open(panel);
  }
  function toggleFocus() {
    if (!focusMode) {
      beforeFocus.current = { left: leftOpen, right: rightOpen };
      left.current?.collapse(); right.current?.collapse();
    } else {
      if (beforeFocus.current.left) open(left);
      if (beforeFocus.current.right) open(right);
    }
    setFocusMode(on => !on);
  }

  const reviews = doc.pending_corrections ?? 0;
  const meta = [formatNames[doc.source_format ?? 'pdf'], doc.page_count ? plural(doc.page_count, 'page') : null].filter(Boolean).join(' · ');
  const ratio = pageSize ? pageSize.height / pageSize.width : 1.3;

  const viewer = (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {isPdf
        ? <PdfView documentId={doc.document_id} layout={layout} page={page} pages={pages} width={width} highlight={highlight} stage={stage} stageRef={stageRef}
          onLoad={loaded => { setPdf(loaded); setPages(loaded.numPages); }} onPageSize={setPageSize}
          onSelect={captureSelection} onTurn={d => jump(page + d)} onPage={jump} />
        : <TextView doc={doc} {...content} cited={cited} stageRef={stageRef} onSelect={captureSelection} />}
      <div className="flex min-h-9 shrink-0 items-center gap-2 border-t bg-card px-3 py-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">Select text{isPdf ? ' on the page' : ''} to ask about it, highlight it, or add a note.</span>
        {isPdf && highlight?.page === page && !!highlight.boxes.length && (
          <Button variant="ghost" size="xs" onClick={() => setHighlight(null)}><X data-icon="inline-start" />Clear highlight</Button>
        )}
        {selection && <>
          <Button variant="ghost" size="xs" onClick={() => void highlightSelection()}><Highlighter data-icon="inline-start" />Highlight</Button>
          <Button variant="ghost" size="xs" onClick={noteOnSelection}><NotebookPen data-icon="inline-start" />Add note</Button>
        </>}
        {selection && !askVisible && (
          <Button variant="secondary" size="xs" onClick={showAsk}><MessagesSquare data-icon="inline-start" />Ask about selection</Button>
        )}
      </div>
    </div>
  );

  const side = (
    <Tabs value={sideTab} onValueChange={setSideTab} className="h-full min-h-0 min-w-0 gap-0 overflow-x-hidden bg-card">
      <div className="flex h-11 shrink-0 items-center border-b px-2">
        <TabsList variant="line" aria-label="Reader tools" className="h-full">
          <TabsTrigger value="ask">Ask</TabsTrigger>
          <TabsTrigger value="chunks" aria-label={reviews ? `Chunks · ${reviews} to review` : 'Chunks'}>
            Chunks{!!reviews && <Badge variant="secondary" className="h-4.5 min-w-4.5 px-1 text-[11px] tabular-nums">{reviews}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="ask" forceMount className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden ">
        <Assistant
          scope={{ document_ids: [doc.document_id] }}
          disabledNotice={ready ? undefined : doc.status === 'failed' ? 'Processing failed. Retry it from the Library.' : 'You can ask questions once the document is ready.'}
          status={doc.status !== 'indexed' && <Badge variant="outline" className="shrink-0 font-normal">{ready ? 'Reprocessing · still answerable' : statusNames[doc.status] ?? doc.status}</Badge>}
          placeholder="What would you like to know about this document?"
          suggestions={['What are the main questions this document discusses?', 'What method does it propose?']}
          fallbackName={doc.filename}
          initialConversationId={initialConversationId}
          selection={selection} onClearSelection={() => setSelection(null)}
          onOpenSource={openSource} canOpen={isPdf ? !!pages : true}
        />
      </TabsContent>
      <TabsContent value="chunks" className="flex min-h-0 flex-1 flex-col">
        <ChunkEditor doc={doc} onLocate={locate} />
      </TabsContent>
      <TabsContent value="notes" className="flex min-h-0 flex-1 flex-col">
        <NotesPanel documentId={doc.document_id} page={isPdf && pages ? page : null} draft={noteDraft} refresh={notesVersion}
          onDraftDone={() => setNoteDraft(null)} onOpen={openNote} />
      </TabsContent>
    </Tabs>
  );

  const navigator = (
    <Navigator tab={navTab} onTab={setNavTab} isPdf={isPdf} pdf={pdf} pages={pages} page={page} ratio={ratio} content={content}
      ready={ready} documentId={doc.document_id} onPage={goToPage} onBlock={goToBlock} onHit={openSource} />
  );

  const controls = isPdf && (!narrow || narrowPane === 'document')
    ? <PdfControls page={page} pages={pages} onJump={jump} zoom={zoom} percent={percent} onZoom={setZoom} layout={layout} onLayout={setLayout} compact={narrow} /> : null;
  let start: ReactNode, end: ReactNode;
  if (narrow) {
    start = <ToolButton label="Contents" onClick={() => setNavSheet(true)}><ListTree /></ToolButton>;
    end = <>
      <DownloadButton documentId={doc.document_id} filename={doc.filename} />
      <ToggleGroup type="single" variant="outline" size="sm" value={narrowPane} onValueChange={v => v && setNarrowPane(v as typeof narrowPane)} aria-label="Show">
        <ToggleGroupItem value="document" aria-label="Document"><BookOpen /></ToggleGroupItem>
        <ToggleGroupItem value="side" aria-label="Ask and chunks"><MessagesSquare /></ToggleGroupItem>
      </ToggleGroup>
    </>;
  } else {
    start = !focusMode && (
      <ToolButton label={leftOpen ? 'Hide contents' : 'Show contents'} aria-pressed={leftOpen} onClick={() => toggle(left, leftOpen)}>
        {leftOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
      </ToolButton>
    );
    end = <>
      <DownloadButton documentId={doc.document_id} filename={doc.filename} />
      <ToolButton label={focusMode ? 'Exit focus mode' : 'Focus mode'} shortcut={focusMode ? 'Esc' : undefined} aria-pressed={focusMode} onClick={toggleFocus}>
        {focusMode ? <Minimize2 /> : <Focus />}
      </ToolButton>
      {!focusMode && (
        <ToolButton label={rightOpen ? 'Hide assistant' : 'Show assistant'} aria-pressed={rightOpen} onClick={() => toggle(right, rightOpen)}>
          {rightOpen ? <PanelRightClose /> : <PanelRightOpen />}
        </ToolButton>
      )}
    </>;
  }

  return (
    <TooltipProvider>
      <div ref={rootRef} className="flex h-full min-h-0 flex-col">
        <ReaderToolbar title={doc.title || doc.filename} meta={meta} start={start} controls={controls} end={end} stacked={narrow} />
        {narrow ? <>
          <div className={cn('flex min-h-0 flex-1 flex-col', narrowPane !== 'document' && 'hidden')}>{viewer}</div>
          <div className={cn('flex min-h-0 flex-1 flex-col', narrowPane !== 'side' && 'hidden')}>{side}</div>
          <Sheet open={navSheet} onOpenChange={setNavSheet}>
            <SheetContent side="left" className="w-[85vw] max-w-sm gap-0 p-0">
              <SheetHeader className="sr-only"><SheetTitle>Navigate document</SheetTitle><SheetDescription>Contents, pages, and search</SheetDescription></SheetHeader>
              {navigator}
            </SheetContent>
          </Sheet>
        </> : (
          <ResizablePanelGroup orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="min-h-0 flex-1">
            <ResizablePanel id="navigator" panelRef={left} defaultSize="20%" minSize={208} maxSize="35%" collapsible
              onResize={size => setLeftOpen(size.asPercentage > 0)}>
              {navigator}
            </ResizablePanel>
            <ResizableHandle withHandle className={cn(focusMode && 'invisible')} />
            <ResizablePanel id="document" minSize={360}>{viewer}</ResizablePanel>
            <ResizableHandle withHandle className={cn(focusMode && 'invisible')} />
            <ResizablePanel id="side" panelRef={right} defaultSize="34%" minSize={320} maxSize="55%" collapsible
              onResize={size => setRightOpen(size.asPercentage > 0)}>
              {side}
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </div>
    </TooltipProvider>
  );
}
