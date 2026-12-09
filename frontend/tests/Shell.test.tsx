// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Doc } from '../src/api';
import { renderApp } from './render';

vi.mock('../src/Reader', () => ({ Reader: ({ doc }: { doc: Doc }) => <div>Reader {doc.filename}</div> }));
const doc: Doc = { document_id: 'd1', filename: 'mechanics.pdf', title: null, status: 'indexed', page_count: 3, chunks_count: 3, last_error: null, uploaded_at: '2026-11-26', collection_ids: [] };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

beforeEach(() => {
  localStorage.clear();
  document.cookie = 'sidebar_state=; max-age=0; path=/';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/v1/collections') return json({ items: [] });
    if (url.startsWith('/api/v1/documents?')) return json({ items: [doc], total: 1 });
    if (url === '/api/v1/documents/d1') return json(doc);
    return json({ detail: 'unexpected' }, 500);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.className = ''; });

it('marks the active page in the sidebar', async () => {
  renderApp('/library');
  await screen.findByText('mechanics.pdf');
  const nav = screen.getByRole('link', { name: 'Library' });
  expect(nav.getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('link', { name: 'Discover' }).getAttribute('aria-current')).toBeNull();
});

it('shows future sections as unavailable instead of linking to them', async () => {
  renderApp();
  const connections = await screen.findByRole('button', { name: 'Connections' });
  expect(connections.getAttribute('aria-disabled')).toBe('true');
  expect(screen.queryByRole('link', { name: 'Connections' })).toBeNull();
  expect(within(connections.closest('li')!).getByText('Soon')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Notebook' }).getAttribute('href')).toBe('/notebook');
});

it('switches theme from the header and remembers it', async () => {
  const user = userEvent.setup();
  renderApp();
  await user.click(screen.getByRole('button', { name: 'Theme' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Deep Space' }));
  await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
  expect(localStorage.getItem('aviatlas-theme')).toBe('dark');
});

it('opens the command menu with Ctrl+K and jumps to a recent document', async () => {
  const user = userEvent.setup();
  renderApp('/discover');
  await user.keyboard('{Control>}k{/Control}');
  const dialog = await screen.findByRole('dialog', { name: 'Search AviAtlas' });
  await user.click(await within(dialog).findByRole('option', { name: /mechanics\.pdf/ }));
  expect(await screen.findByText('Reader mechanics.pdf')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('sends a typed query from the command menu to Discover', async () => {
  const user = userEvent.setup();
  renderApp();
  await user.click(screen.getByRole('button', { name: 'Search' }));
  await user.type(await screen.findByRole('combobox'), 'torque');
  await user.click(screen.getByRole('option', { name: /Search document content for “torque”/ }));
  expect(await screen.findByRole('heading', { name: 'Discover' })).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'Search content' }) as HTMLInputElement).value).toBe('torque');
});

it('shows a way back for unknown pages and missing documents', async () => {
  renderApp('/nowhere');
  expect(await screen.findByText('Page not found')).toBeTruthy();
  cleanup();
  vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'Document not found.' }, 404)));
  renderApp('/reader/missing');
  expect(await screen.findByText('Document not found')).toBeTruthy();
  expect(screen.getByText(/may have been deleted/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Back to Library' }).getAttribute('href')).toBe('/library');
});

it('collapses the sidebar and keeps the choice in a cookie', async () => {
  const user = userEvent.setup();
  renderApp();
  await user.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
  expect(document.cookie).toContain('sidebar_state=false');
});

it('names each page in the tab title and offers a skip link to the main content', async () => {
  const user = userEvent.setup();
  renderApp('/library');
  await waitFor(() => expect(document.title).toBe('Library · AviAtlas'));
  expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe('#main');
  expect(document.getElementById('main')!.tagName).toBe('MAIN');
  expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  await waitFor(() => expect(document.title).toBe('Settings · AviAtlas'));
});
