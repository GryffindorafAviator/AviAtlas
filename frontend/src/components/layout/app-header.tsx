import { MessagesSquare, Search } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { BrandMark } from './brand-mark';
import { ThemeMenu } from './theme-menu';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function AppHeader({ onSearch }: { onSearch: () => void }) {
  return (
    <header className="sticky top-0 z-20 flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-backdrop-filter:bg-background/80">
      <SidebarTrigger aria-label="Toggle sidebar" />
      <Separator orientation="vertical" className="mr-1 h-4! data-vertical:self-center" />
      <Link to="/" className="flex items-center gap-2 rounded-md px-1 py-0.5 font-semibold tracking-tight focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <BrandMark />
        <span>AviAtlas</span>
      </Link>
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="outline" onClick={onSearch} className="w-9 justify-start gap-2 px-2 text-muted-foreground sm:w-64 sm:px-2.5" aria-label="Search">
          <Search data-icon="inline-start" />
          <span className="hidden flex-1 text-left font-normal sm:inline">Search…</span>
          <KbdGroup className="hidden sm:inline-flex"><Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd><Kbd>K</Kbd></KbdGroup>
        </Button>
        <Button variant="ghost" size="sm" asChild>
          <Link to="/assistant" aria-label="Ask the assistant"><MessagesSquare data-icon="inline-start" /><span className="hidden md:inline">Ask</span></Link>
        </Button>
        <ThemeMenu />
      </div>
    </header>
  );
}
