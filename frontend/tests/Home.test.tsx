// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Collection, Conversation, Doc } from '../src/api';
import { readingHistory, recordReading } from '../src/lib/reading';
import { renderApp } from './render';
import { sse, turn, paragraph } from './chatServer';

vi.mock('../src/Reader', () => ({ Reader: ({ doc }: { doc: Doc }) => <div>Reader {doc.filename}</div> }));
const book: Doc = { document_id: 'd1', filename: 'mechanics.pdf', title: null, status: 'indexed', page_count: 408, chunks_count: 9, last_error: null, uploaded_at: '2026-11-26T00:00:00Z', collection_ids: [] };
const fresh: Doc = { ...book, document_id: 'd2', filename: 'notes.md', source_format: 'markdown', status: 'parsing', chunks_count: 0, page_count: null };
const group: Collection = { collection_id: 'c1', name: 'Physics', document_count: 1, created_at: '', updated_at: '' };
const docChat: Conversation = { conversation_id: 'k1', title: 'Why does spin matter?', document_ids: ['d1'], collection_id: null, created_at: '', updated_at: new Date().toISOString(), message_count: 2 };
const groupChat: Conversation = { ...docChat, conversation_id: 'k2', title: 'Compare the derivations', document_ids: null, collection_id: 'c1' };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
let posts: { url: string; body: unknown }[] = [];

function serve(docs: Doc[], conversations: Conversation[] = [docChat, groupChat]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(options.body as string) : undefined;
    if (options?.method === 'POST') posts.push({ url, body });
    if (url === '/api/v1/collections') return json({ items: docs.length ? [group] : [] });
    if (url.startsWith('/api/v1/documents?')) return json({ items: docs, total: docs.length });
    if (url === '/api/v1/documents/gone') return json({ detail: 'Document not found.' }, 404);
    if (url.startsWith('/api/v1/conversations?limit=')) return json({ items: conversations });
    if (url === '/api/v1/conversations' && !options?.method) return json({ items: conversations });
    if (url === '/api/v1/conversations' && options?.method === 'POST') return json({ ...docChat, conversation_id: 'new', document_ids: null, title: null }, 201);
    if (url === '/api/v1/conversations/new/messages') return sse(turn(body, { content: 'Answer [1].' }));
    if (url.startsWith('/api/v1/conversations/')) return json({ ...groupChat, messages: [] });
    return json({ detail: 'unexpected' }, 500);
  }));
}
beforeEach(() => { localStorage.clear(); posts = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows real counts, recent documents with their status, collections, and conversations', async () => {
  serve([book, fresh]);
  renderApp('/');
  expect(await screen.findByText('2 documents · 1 collection')).toBeTruthy();
  const recent = screen.getByText('Recently added').closest('[data-slot=card]') as HTMLElement;
  expect(within(recent).getByRole('link', { name: /mechanics\.pdf.*Ready/ }).getAttribute('href')).toBe('/reader/d1');
  expect(within(recent).getByRole('link', { name: /notes\.md.*Parsing/ })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Physics.*1 doc/ }).getAttribute('href')).toBe('/library?collection=c1');
  expect(screen.getByRole('link', { name: /Why does spin matter\?.*·.*mechanics\.pdf/ }).getAttribute('href')).toBe('/reader/d1?conversation=k1');
  expect(screen.getByRole('link', { name: /Compare the derivations.*Physics/ }).getAttribute('href')).toBe('/assistant?conversation=k2&collection=c1');
  expect(await screen.findByText(/Documents you open appear here/)).toBeTruthy();
  // No notes backend: nothing offers or counts notes.
  expect(within(screen.getByRole('main')).queryByRole('button', { name: /note/i })).toBeNull();
});

it('invites an upload when the library is empty and disables asking', async () => {
  serve([], []);
  renderApp('/');
  expect(await screen.findByText('Start your library')).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'Question' }) as HTMLTextAreaElement).disabled).toBe(true);
  expect(screen.queryByText('Recently added')).toBeNull();
});

it('asks from Home in a new library conversation, not the latest existing one', async () => {
  serve([book], [{ ...groupChat, conversation_id: 'old', collection_id: null }]);
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByText('1 document · 1 collection');
  await user.type(screen.getByRole('textbox', { name: 'Question' }), 'What is spin?{Enter}');
  expect(await screen.findByText(paragraph('Answer [1].'))).toBeTruthy();
  expect(posts.find(p => p.url === '/api/v1/conversations')!.body).toEqual({});
  expect(posts.filter(p => p.url.endsWith('/messages'))).toEqual([{ url: '/api/v1/conversations/new/messages', body: { question: 'What is spin?', mode: 'grounded', top_k: 5 } }]);
});

it('continues reading from this browser’s history and forgets deleted documents', async () => {
  recordReading('gone', { page: 3, pages: 10 });
  recordReading('d1', { page: 12, pages: 408 });
  serve([book]);
  renderApp('/');
  const link = await screen.findByRole('link', { name: /mechanics\.pdf.*Page 12 of 408/ });
  expect(link.getAttribute('href')).toBe('/reader/d1?page=12');
  expect(within(link).getByRole('progressbar', { name: 'Page 12 of 408' })).toBeTruthy();
  await waitFor(() => expect(readingHistory().map(e => e.documentId)).toEqual(['d1']));
});

it('keeps the last known page when a document is reopened without one', () => {
  recordReading('d1', { page: 5, pages: 9 });
  recordReading('d1');
  expect(readingHistory()).toMatchObject([{ documentId: 'd1', page: 5, pages: 9 }]);
});
