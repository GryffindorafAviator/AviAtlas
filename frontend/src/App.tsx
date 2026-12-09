import type React from 'react';
import { Route, Routes } from 'react-router';
import { AppShell } from '@/components/layout/app-shell';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { lazy } from 'react';
import { NotFoundPage } from '@/pages/not-found-page';

// Each page is its own chunk, so the PDF viewer, math, and Markdown load only where they are used.
const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazy(() => load().then(m => ({ default: m[name] })));
const HomePage = page(() => import('@/pages/home-page'), 'HomePage');
const LibraryPage = page(() => import('@/pages/library-page'), 'LibraryPage');
const ReaderPage = page(() => import('@/pages/reader-page'), 'ReaderPage');
const DiscoverPage = page(() => import('@/pages/discover-page'), 'DiscoverPage');
const AssistantPage = page(() => import('@/pages/assistant-page'), 'AssistantPage');
const NotebookPage = page(() => import('@/pages/notebook-page'), 'NotebookPage');
const SettingsPage = page(() => import('@/pages/settings-page'), 'SettingsPage');

/** Routes per ui-design.md §3. The router itself is supplied by the caller (BrowserRouter, or MemoryRouter in tests). */
export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider delayDuration={300}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<HomePage />} />
            <Route path="library" element={<LibraryPage />} />
            <Route path="reader/:documentId" element={<ReaderPage />} />
            <Route path="discover" element={<DiscoverPage />} />
            <Route path="assistant" element={<AssistantPage />} />
            <Route path="notebook" element={<NotebookPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  );
}
