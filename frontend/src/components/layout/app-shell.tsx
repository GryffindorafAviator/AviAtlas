import type React from 'react';
import { Suspense, useState } from 'react';
import { Outlet } from 'react-router';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { Spinner } from '@/components/ui/spinner';
import { AppHeader } from './app-header';
import { AppSidebar } from './app-sidebar';
import { CommandMenu } from './command-menu';

/** The sidebar component writes `sidebar_state` as a cookie; read it back so the choice survives reloads. */
function savedSidebarOpen() {
  const match = typeof document !== 'undefined' && document.cookie.match(/(?:^|; )sidebar_state=(true|false)/);
  return match ? match[1] === 'true' : true;
}

export function AppShell() {
  const [searchOpen, setSearchOpen] = useState(false);
  return (
    <SidebarProvider defaultOpen={savedSidebarOpen()} className="flex-col" style={{ '--header-height': '3rem' } as React.CSSProperties}>
      <a href="#main" className="sr-only z-50 rounded-md bg-primary text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-3 focus:py-2">Skip to content</a>
      <AppHeader onSearch={() => setSearchOpen(true)} />
      <div className="flex min-h-0 flex-1">
        <AppSidebar />
        {/* A size container: pages lay out by the space beside the sidebar, not the window width. */}
        <SidebarInset id="main" tabIndex={-1} className="@container min-w-0 outline-none">
          <Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center gap-2 p-10 text-sm text-muted-foreground"><Spinner />Loading…</div>}>
            <Outlet />
          </Suspense>
        </SidebarInset>
      </div>
      <CommandMenu open={searchOpen} onOpenChange={setSearchOpen} />
    </SidebarProvider>
  );
}
