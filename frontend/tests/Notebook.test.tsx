// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Reader } from '../src/Reader';
import type { Doc, Note } from '../src/api';
import { chatServer, json } from './chatServer';
import { MemoryRouter } from 'react-router';
import { renderApp } from './render';

vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({ children, onLoadSuccess }: { children: React.ReactNode; onLoadSuccess?: (pdf: { numPages: number }) => void }) => {
    React.useEffect(() => { onLoadSuccess?.({ numPages: 10 }); }, []);
    return <div>{children}</div>;
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <div>PDF page {pageNumber}</div>,
}));

const doc: Doc = { document_id: 'd1', filename: 'paper.pdf', title: null, status: 'indexed', page_count: 10, chunks_count: 3, last_error: null, uploaded_at: '' };
const note = (fields: Partial<Note>): Note => ({
  id: 'n1', kind: 'highlight', created_at: '2026-12-08T00:00:00Z', updated_at: '2026-12-08T00:00:00Z', document_id: 'd1', document_name: 'paper.pdf',
  source_url: null, text: 'BLEU score of 28.4', comment: null, page_number: 8, position: null, tags: [], conversation_id: null, message_id: null,
  answer: null, source_status: 'current', block_ids: ['b1'], provenance: [{ page_number: 8 }], page_range: [8, 8], section_title: null, ...fields,
});
const PAGE = { id: '1c2f0e3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a', title: 'Reading notes', url: 'https://www.notion.so/x' };
type Call = { url: string; method: string; body?: any };
let calls: Call[];
let notionConfigured: boolean;

function server(routes: (c: Call) => Response | undefined) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined };
    calls.push(call);
    return routes(call) ?? json({ detail: 'unexpected' }, 500);
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  calls = [];
  notionConfigured = true;
  vi.stubGlobal('fetch', server(c => {
    if (c.url === '/api/v1/collections') return json({ items: [] });
    if (c.url.startsWith('/api/v1/documents?')) return json({ items: [], total: 0 });
    if (c.url.startsWith('/api/v1/notes?')) return json({ items: [
      note({}), note({ id: 'n2', kind: 'note', text: null, comment: 'Read the appendix', document_id: null, document_name: null, page_range: null, page_number: null, source_status: null }),
      note({ id: 'n3', source_status: 'outdated', text: 'Old passage' }),
    ], total: 3, limit: 50, offset: 0 });
    if (c.url === '/api/v1/integrations') return json([{ name: 'notion', label: 'Notion', configured: notionConfigured, state: notionConfigured ? 'disconnected' : 'not_configured', error: null, missing: notionConfigured ? [] : ['NOTION_TOKEN'], tool_count: 0 }]);
    if (c.url === '/api/v1/integrations/notion/check') return json({ name: 'notion', label: 'Notion', configured: true, state: 'connected', error: null, missing: [], tool_count: 4, account: 'My workspace' });
    if (c.url.startsWith('/api/v1/exports/notion/destinations')) return json({ items: [PAGE] });
    if (c.url === '/api/v1/exports/notion/preview') return json({ title: 'Notes on paper.pdf', markdown: '# Notes on paper.pdf\n\n> BLEU score of 28.4\n', content_hash: 'a'.repeat(64), item_count: 1, block_count: 3, warnings: [], duplicate: null });
    if (c.url === '/api/v1/exports/notion') return json({ written: true, export: { id: 'e1', destination_id: PAGE.id, title: 'Notes on paper.pdf', status: 'completed', total_blocks: 3, written_blocks: 3, item_ids: ['n1'], created_at: '', updated_at: '', page_id: 'p1', page_url: 'https://www.notion.so/p1', error: null } });
    return undefined;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('lists notebook items with where they came from', async () => {
  renderApp('/notebook');
  await screen.findByText('Read the appendix');
  expect(screen.getByText('3 items')).toBeTruthy();
  expect(screen.getByText('The document changed; this passage was not found in the current version.')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Open p. 8' }).length).toBe(2);
  const user = userEvent.setup();
  await user.click(screen.getByRole('radio', { name: 'Bookmarks' }));
  await waitFor(() => expect(calls.some(c => c.url.includes('kind=bookmark'))).toBe(true));
});

it('previews and exports the selected items to a chosen Notion page', async () => {
  const user = userEvent.setup();
  renderApp('/notebook');
  await screen.findByText('Read the appendix');
  expect((screen.getByRole('button', { name: /Export .*to Notion/ }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(screen.getAllByRole('checkbox', { name: 'Select highlight from paper.pdf' })[0]);
  await user.click(screen.getByRole('button', { name: 'Export 1 item to Notion' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Connected as My workspace.')).toBeTruthy();
  await user.click(await within(dialog).findByRole('radio', { name: 'Reading notes' }));
  const exportButton = within(dialog).getByRole('button', { name: 'Export to Reading notes' }) as HTMLButtonElement;
  expect(exportButton.disabled).toBe(true);  // nothing is written before a preview
  await user.click(within(dialog).getByRole('button', { name: 'Preview' }));
  expect((await within(dialog).findByText(/# Notes on paper\.pdf/)).tagName).toBe('PRE');
  expect(calls.find(c => c.url === '/api/v1/exports/notion/preview')!.body).toEqual({ note_ids: ['n1'], destination_id: PAGE.id });
  await user.click(exportButton);
  expect(await within(dialog).findByText('Exported')).toBeTruthy();
  expect(calls.find(c => c.url === '/api/v1/exports/notion')!.body).toEqual({ note_ids: ['n1'], destination_id: PAGE.id, content_hash: 'a'.repeat(64), allow_duplicate: false });
  expect(within(dialog).getByRole('link', { name: /Open in Notion/ }).getAttribute('href')).toBe('https://www.notion.so/p1');
});

it('explains how to connect Notion when no token is set', async () => {
  notionConfigured = false;
  const user = userEvent.setup();
  renderApp('/notebook');
  await screen.findByText('Read the appendix');
  await user.click(screen.getByRole('checkbox', { name: 'Select note' }));
  await user.click(screen.getByRole('button', { name: 'Export 1 item to Notion' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Connect Notion first')).toBeTruthy();
  expect(within(dialog).getByText('NOTION_TOKEN')).toBeTruthy();
  expect(calls.some(c => c.url.includes('/check'))).toBe(false);
});

it('highlights a selection, adds a note to it, and bookmarks the page from the Reader', async () => {
  const notes: Note[] = [];
  const reader = chatServer({ other: (url, init) => {
    if (url.startsWith('/api/v1/notes?')) return json({ items: notes, total: notes.length, limit: 200, offset: 0 });
    if (url === '/api/v1/notes' && init?.method === 'POST') {
      const body = JSON.parse(init.body as string);
      const saved = note({ id: `n${notes.length + 1}`, ...body, comment: body.comment ?? null, text: body.text ?? null });
      notes.unshift(saved);
      return json(saved, 201);
    }
    return undefined;
  } });
  vi.stubGlobal('fetch', reader.fetcher);
  const user = userEvent.setup();
  render(<MemoryRouter><Reader doc={doc} initialPage={3}/></MemoryRouter>);
  const page = await screen.findByText('PDF page 3');
  const select = (text: string) => {
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => text, anchorNode: page, removeAllRanges: () => {} } as unknown as globalThis.Selection);
    fireEvent.mouseUp(page);
  };
  select('angular velocity');
  await user.click(screen.getByRole('button', { name: 'Highlight' }));
  await waitFor(() => expect(notes[0]).toMatchObject({ kind: 'highlight', text: 'angular velocity', page_number: 3, document_id: 'd1' }));
  select('torque');
  await user.click(screen.getByRole('button', { name: 'Add note' }));
  await user.type(await screen.findByRole('textbox', { name: 'Your note' }), 'Compare with chapter 2');
  await user.click(screen.getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(notes[0]).toMatchObject({ kind: 'note', text: 'torque', comment: 'Compare with chapter 2' }));
  expect(await screen.findByText('Compare with chapter 2')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Bookmark page 3' }));
  await waitFor(() => expect(notes[0]).toMatchObject({ kind: 'bookmark', page_number: 3 }));
  expect(await screen.findByRole('button', { name: 'Page 3 bookmarked' })).toBeTruthy();
});
