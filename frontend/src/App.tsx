import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from '@/components/layout/app-shell';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AssistantPage } from '@/pages/assistant-page';
import { DiscoverPage } from '@/pages/discover-page';
import { LibraryPage } from '@/pages/library-page';
import { NotFoundPage } from '@/pages/not-found-page';
import { ReaderPage } from '@/pages/reader-page';
import { SettingsPage } from '@/pages/settings-page';

/** Routes per ui-design.md §3. The router itself is supplied by the caller (BrowserRouter, or MemoryRouter in tests). */
export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider delayDuration={300}>
        <Routes>
          <Route element={<AppShell />}>
            {/* Home arrives in phase 2. */}
            <Route index element={<Navigate to="/library" replace />} />
            <Route path="library" element={<LibraryPage />} />
            <Route path="reader/:documentId" element={<ReaderPage />} />
            <Route path="discover" element={<DiscoverPage />} />
            <Route path="assistant" element={<AssistantPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  );
}
