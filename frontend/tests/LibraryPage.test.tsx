// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Doc } from '../src/api';
import { recordReading } from '../src/lib/reading';
import { renderApp } from './render';

vi.mock('../src/Reader', () => ({ Reader: ({ doc }: { doc: Doc }) => <div>Reader {doc.filename}</div> }));
const base: Doc = { document_id: 'd1', filename: 'alpha.pdf', title: null, status: 'indexed', page_count: 9, chunks_count: 3, last_error: null, uploaded_at: '2026-11-26T10:00:00Z', collection_ids: [], blocks_count: 40 };
const scanned: Doc = { ...base, document_id: 'd9', filename: 'scan.pdf', ocr_page_count: 12, needs_reprocess: true, text_layer: 'scanned' };
const notes: Doc = { ...base, document_id: 'd8', filename: 'notes.md', source_format: 'markdown', page_count: null, uploaded_at: '2026-11-20T10:00:00Z' };
const broken: Doc = { ...base, document_id: 'd7', filename: 'broken.docx', source_format: 'docx', status: 'failed', chunks_count: 0, last_error: 'Parsing failed: corrupt file.', uploaded_at: '2026-11-10T10:00:00Z' };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
let calls: { url: string; method: string }[] = [];

function serve(docs: Doc[], total = docs.length) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const method = options?.method ?? 'GET';
    calls.push({ url, method });
    if (url === '/api/v1/collections') return json({ items: [] });
    if (url.startsWith('/api/v1/documents?')) return json({ items: docs, total });
    if (method === 'POST' && /\/documents\/d\d\/(process|retry)$/.test(url)) return json({ status: 'queued' }, 202);
    if (method === 'DELETE' && url.startsWith('/api/v1/documents/')) return new Response(null, { status: 204 });
    return json({ detail: 'unexpected' }, 500);
  }));
}
const row = (name: string) => screen.getByRole('link', { name }).closest('tr')!;
beforeEach(() => { calls = []; localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows type, OCR, status, and notes, and confirms before reprocessing', async () => {
  serve([scanned, notes, broken]);
  const user = userEvent.setup();
  renderApp();
  await screen.findByRole('link', { name: 'scan.pdf' });
  expect(within(row('scan.pdf')).getByText(/OCR · 12 pages/)).toBeTruthy();
  expect(within(row('scan.pdf')).getByText(/older chunker/)).toBeTruthy();
  expect(within(row('notes.md')).getByText('MD')).toBeTruthy();
  expect(within(row('notes.md')).queryByRole('button', { name: 'Reprocess' })).toBeNull();
  expect(within(row('broken.docx')).getByText('Failed')).toBeTruthy();
  expect(within(row('broken.docx')).getByText('Parsing failed: corrupt file.')).toBeTruthy();

  await user.click(within(row('scan.pdf')).getByRole('button', { name: 'Reprocess' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'Reprocess scan.pdf?' });
  expect(calls.some(c => c.url.endsWith('/d9/process'))).toBe(false);
  await user.click(within(confirm).getByRole('button', { name: 'Reprocess' }));
  await waitFor(() => expect(calls.some(c => c.url === '/api/v1/documents/d9/process' && c.method === 'POST')).toBe(true));

  await user.click(within(row('broken.docx')).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(calls.some(c => c.url === '/api/v1/documents/d7/retry')).toBe(true));
});

it('deletes a document only after confirmation', async () => {
  serve([base]);
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole('button', { name: 'Actions for alpha.pdf' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'Delete alpha.pdf?' });
  await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
  expect(calls.some(c => c.method === 'DELETE')).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Actions for alpha.pdf' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(calls.some(c => c.url === '/api/v1/documents/d1' && c.method === 'DELETE')).toBe(true));
  expect(await screen.findByText('Deleted alpha.pdf')).toBeTruthy();
});

it('searches names, filters by status, sorts, and clears filters', async () => {
  serve([scanned, notes, broken, base]);
  const user = userEvent.setup();
  renderApp();
  await screen.findByRole('link', { name: 'alpha.pdf' });
  await user.type(screen.getByRole('textbox', { name: 'Search by name' }), 'NOTES');
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.getByText('1 match of 4')).toBeTruthy();
  await user.clear(screen.getByRole('textbox', { name: 'Search by name' }));

  await user.click(screen.getByRole('combobox', { name: 'Status' }));
  await user.click(await screen.findByRole('option', { name: 'Failed' }));
  expect(screen.getAllByRole('link', { name: /\.(pdf|md|docx)$/ }).map(a => a.textContent)).toEqual(['broken.docx']);

  await user.click(screen.getByRole('combobox', { name: 'Status' }));
  await user.click(await screen.findByRole('option', { name: 'Any status' }));
  await user.click(screen.getByRole('combobox', { name: 'Sort' }));
  await user.click(await screen.findByRole('option', { name: 'Name A–Z' }));
  expect(screen.getAllByRole('link', { name: /\.(pdf|md|docx)$/ }).map(a => a.textContent)).toEqual(['alpha.pdf', 'broken.docx', 'notes.md', 'scan.pdf']);

  await user.type(screen.getByRole('textbox', { name: 'Search by name' }), 'zzz');
  expect(screen.getByText('No documents match')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(screen.getAllByRole('row')).toHaveLength(5);
});

it('disables filtering instead of filtering one page when the library exceeds one request', async () => {
  serve([base], 140);
  renderApp();
  await screen.findByRole('link', { name: 'alpha.pdf' });
  expect((screen.getByRole('textbox', { name: 'Search by name' }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/work for up to 100 documents/)).toBeTruthy();
  expect(screen.getByRole('navigation', { name: 'Pages' })).toBeTruthy();
});

it('shows details with last-read position and switches to a remembered grid', async () => {
  recordReading('d1', { page: 4, pages: 9 });
  serve([base]);
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole('button', { name: 'Actions for alpha.pdf' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Details' }));
  const sheet = await screen.findByRole('dialog', { name: 'alpha.pdf' });
  expect(within(sheet).getByText('40')).toBeTruthy();
  expect(within(sheet).getByText('p. 4 of 9')).toBeTruthy();
  expect(within(sheet).getByRole('link', { name: 'Continue at page 4' }).getAttribute('href')).toBe('/reader/d1?page=4');
  await user.keyboard('{Escape}');

  await user.click(screen.getByRole('radio', { name: 'Grid' }));
  expect(screen.queryByRole('table')).toBeNull();
  expect(localStorage.getItem('aviatlas-library-view')).toBe('grid');
});

it('rejects unsupported files before uploading', async () => {
  serve([base]);
  const user = userEvent.setup({ applyAccept: false });
  renderApp();
  await screen.findByRole('link', { name: 'alpha.pdf' });
  await user.upload(document.querySelector('input[type=file]') as HTMLInputElement, new File(['x'], 'slides.pptx'));
  expect(await screen.findByText('This file type isn’t supported')).toBeTruthy();
  expect(calls.some(c => c.url.startsWith('/api/v1/documents/upload'))).toBe(false);
  expect(document.querySelector('input[type=file]')!.getAttribute('accept')).toBe('.pdf,.docx,.md,.markdown,.txt');
});
