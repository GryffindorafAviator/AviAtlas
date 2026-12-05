import type React from 'react';
import { useState } from 'react';
import { Outlet } from 'react-router';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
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
      <AppHeader onSearch={() => setSearchOpen(true)} />
      <div className="flex min-h-0 flex-1">
        <AppSidebar />
        {/* A size container: pages lay out by the space beside the sidebar, not the window width. */}
        <SidebarInset className="@container min-w-0">
          <Outlet />
        </SidebarInset>
      </div>
      <CommandMenu open={searchOpen} onOpenChange={setSearchOpen} />
    </SidebarProvider>
  );
}
