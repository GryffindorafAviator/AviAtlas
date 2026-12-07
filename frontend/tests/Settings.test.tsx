// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Doc } from '../src/api';
import { recordReading } from '../src/lib/reading';
import { renderApp } from './render';

vi.mock('../src/Reader', () => ({ Reader: ({ initialPage }: { initialPage: number }) => <div>Reader page {initialPage}</div> }));
const doc: Doc = { document_id: 'd1', filename: 'book.pdf', title: null, status: 'indexed', page_count: 40, chunks_count: 3, last_error: null, uploaded_at: '' };
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/v1/documents/d1') return json(doc);
    if (url === '/api/v1/collections') return json({ items: [] });
    return json({ items: [], total: 0 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); delete document.documentElement.dataset.textSize; });

it('changes text size immediately and remembers it', async () => {
  const user = userEvent.setup();
  renderApp('/settings');
  await user.click(await screen.findByRole('radio', { name: 'Large' }));
  expect(document.documentElement.dataset.textSize).toBe('large');
  expect(localStorage.getItem('aviatlas-text-size')).toBe('large');
  await user.click(screen.getByRole('radio', { name: 'Default' }));
  expect(document.documentElement.dataset.textSize).toBeUndefined();
});

it('sets the PDF zoom the Reader opens with', async () => {
  const user = userEvent.setup();
  renderApp('/settings?section=reading');
  await user.click(await screen.findByRole('combobox', { name: 'PDF zoom' }));
  await user.click(await screen.findByRole('option', { name: 'Fit page' }));
  expect(JSON.parse(localStorage.getItem('aviatlas-reader-zoom')!)).toEqual({ fit: 'page' });
});

it('turning off resume opens documents at page 1, and history can be cleared', async () => {
  recordReading('d1', { page: 12, pages: 40 });
  const user = userEvent.setup();
  renderApp('/settings?section=reading');
  expect(await screen.findByText('1 document remembered on this device for Continue reading.')).toBeTruthy();
  await user.click(screen.getByRole('switch', { name: 'Reopen where I left off' }));
  await user.click(screen.getByRole('button', { name: 'Clear history' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Clear history' }));
  expect(await screen.findByText('Nothing remembered on this device yet.')).toBeTruthy();
  expect(localStorage.getItem('aviatlas-reading')).toBeNull();

  cleanup();
  recordReading('d1', { page: 12, pages: 40 });
  renderApp('/reader/d1');
  expect(await screen.findByText('Reader page 1')).toBeTruthy();
  cleanup();
  localStorage.removeItem('aviatlas-resume-reading');
  renderApp('/reader/d1');
  expect(await screen.findByText('Reader page 12')).toBeTruthy();
});
