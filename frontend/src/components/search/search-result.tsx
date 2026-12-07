import { BookOpen, FileText, MessageSquareQuote } from 'lucide-react';
import { Link } from 'react-router';
import { sourcePage, type Source } from '@/api';
import { ScoreBadges } from '@/ScoreBadges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { excerpt, highlightTerms } from '@/lib/highlight';
import { sourceHref, type ReaderArrival } from '@/lib/nav';

const SELECTION_LIMIT = 2000; // the API's limit for a quoted passage

/** Router state for opening a hit in the Reader: outline it, and optionally quote it in Ask. */
export function arrival(hit: Source, ask = false): ReaderArrival {
  const page = sourcePage(hit);
  return ask
    ? { source: hit, selection: { text: hit.content.replace(/\s+/g, ' ').trim().slice(0, SELECTION_LIMIT), document_id: hit.document_id ?? undefined, ...(page ? { page_number: page } : {}) } }
    : { source: hit };
}

function Location({ hit }: { hit: Source }) {
  const page = sourcePage(hit);
  return <>{[hit.section_title, page ? `p. ${page}` : null].filter(Boolean).join(' · ')}</>;
}

function Actions({ hit, size = 'sm' }: { hit: Source; size?: 'sm' | 'default' }) {
  const page = sourcePage(hit), href = sourceHref(hit, page);
  if (!href) return <span className="text-xs text-muted-foreground">The document was deleted.</span>;
  return <>
    <Button asChild size={size} variant="outline">
      <Link to={href} state={arrival(hit)}><BookOpen data-icon="inline-start" />{page ? `Open page ${page}` : 'Open document'}</Link>
    </Button>
    <Button asChild size={size} variant="ghost">
      <Link to={href} state={arrival(hit, true)}><MessageSquareQuote data-icon="inline-start" />Ask about this</Link>
    </Button>
  </>;
}

/** One search hit: where it is, the passage around the matched terms, and ways to use it. */
export function SearchResult({ hit, showScores, onPreview }: { hit: Source; showScores: boolean; onPreview: () => void }) {
  return (
    <article className="flex flex-col gap-2 rounded-xl bg-muted p-4 ring-1 ring-foreground/10">
      <header className="flex flex-col gap-0.5 text-sm @xl:flex-row @xl:items-baseline @xl:gap-2">
        <h3 className="flex min-w-0 flex-1 items-baseline gap-2 font-medium">
          <FileText aria-hidden="true" className="size-4 shrink-0 translate-y-0.5 text-muted-foreground" />
          <span className="truncate">{hit.document_name || 'Deleted document'}</span>
        </h3>
        <span className="truncate pl-6 text-xs text-muted-foreground @xl:max-w-[50%] @xl:shrink-0 @xl:pl-0"><Location hit={hit} /></span>
      </header>
      <button type="button" onClick={onPreview} aria-label={`Preview passage from ${hit.document_name || 'document'}`}
        className="rounded-md text-left text-sm leading-6 text-foreground/90 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        {highlightTerms(excerpt(hit.content, hit.matched_terms, 320), hit.matched_terms)}
      </button>
      {showScores && <ScoreBadges source={hit} />}
      <div className="-ml-2.5 flex flex-wrap gap-1"><Actions hit={hit} /></div>
    </article>
  );
}

/** The full passage, with its matched terms, in a side sheet. */
export function SearchPreview({ hit, showScores, onClose }: { hit: Source | null; showScores: boolean; onClose: () => void }) {
  return (
    <Sheet open={!!hit} onOpenChange={open => { if (!open) onClose(); }}>
      <SheetContent className="w-full gap-0 sm:max-w-lg">
        {hit && <>
          <SheetHeader className="border-b">
            <SheetTitle className="pr-6">{hit.document_name || 'Deleted document'}</SheetTitle>
            <SheetDescription><Location hit={hit} /></SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <p className="text-sm leading-7 whitespace-pre-wrap break-words">{highlightTerms(hit.content, hit.matched_terms)}</p>
            {!!hit.matched_terms?.length && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                Matched terms {hit.matched_terms.map(t => <Badge key={t} variant="secondary" className="font-normal">{t}</Badge>)}
              </div>
            )}
            {showScores && <ScoreBadges source={hit} />}
          </div>
          <SheetFooter className="flex-row flex-wrap border-t"><Actions hit={hit} size="default" /></SheetFooter>
        </>}
      </SheetContent>
    </Sheet>
  );
}
