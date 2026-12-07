// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Doc } from '../src/api';
import { chatServer, conversation, json, message, paragraph, sse, turn } from './chatServer';
import { renderApp } from './render';

vi.mock('../src/Reader', () => ({ Reader: () => <div>Reader</div> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const doc = (id: string, filename: string): Doc => ({ document_id: id, filename, title: null, status: 'indexed', page_count: 4, chunks_count: 2, last_error: null, uploaded_at: '' });
const docs = [doc('d1', 'mechanics.pdf'), doc('d2', 'optics.pdf')];
const library = conversation({ title: 'Light and motion', updated_at: new Date().toISOString() });
const pair = conversation({ title: 'Compare', document_ids: ['d1', 'd2'] });
const evidence = { chunk_id: 'k1', content: 'Light bends in glass.', page_range: [3, 3] as [number, number], provenance: [{ page_number: 3 }], document_id: 'd2', document_name: 'optics.pdf', citation: 1 };

function serve() {
  return chatServer({
    conversations: [library, pair],
    details: { [library.conversation_id]: [
      message({ role: 'user', content: 'Why does light bend?' }),
      message({ role: 'assistant', content: 'It refracts [1].', segments: [{ source_type: 'library', text: 'It refracts [1].' }], sources: [evidence] })] },
    reply: b => sse(turn(b, { content: 'Both cover waves [1].' })),
    other: url => url.startsWith('/api/v1/documents?') ? json({ items: docs, total: docs.length }) : url === '/api/v1/collections' ? json({ items: [] }) : undefined,
  });
}

it('lists every conversation with its scope, opens one from the URL, and previews a cited source', async () => {
  vi.stubGlobal('fetch', serve().fetcher);
  const user = userEvent.setup();
  renderApp(`/assistant?conversation=${library.conversation_id}`);
  expect(await screen.findByText(paragraph('It refracts [1].'))).toBeTruthy();
  const history = screen.getAllByRole('navigation', { name: 'Conversations' })[0];
  expect(within(history).getByRole('button', { name: /Light and motion.*Entire library/ }).getAttribute('aria-current')).toBe('page');
  expect(await within(history).findByRole('button', { name: /Compare.*2 documents/ })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Light and motion' })).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Source 1' }));
  const sheet = await screen.findByRole('dialog', { name: 'optics.pdf' });
  expect(within(sheet).getByText('Light bends in glass.')).toBeTruthy();
  expect(within(sheet).getByRole('link', { name: 'Open page 3' }).getAttribute('href')).toBe('/reader/d2?page=3');
});

it('starts a new conversation in the chosen documents and follows it in the URL', async () => {
  const server = serve();
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  renderApp('/assistant?documents=d1,d2');
  expect(await screen.findByText('Ask “2 documents”')).toBeTruthy();
  expect((screen.getByRole('radio', { name: /Research/ }) as HTMLButtonElement).disabled).toBe(true);
  await user.type(screen.getByRole('textbox', { name: 'Question' }), 'What do they share?{Enter}');
  expect(await screen.findByText(paragraph('Both cover waves [1].'))).toBeTruthy();
  expect(server.calls.find(c => c.url === '/api/v1/conversations' && c.method === 'POST')!.body).toEqual({ document_ids: ['d1', 'd2'] });
  await waitFor(() => expect(screen.getAllByRole('navigation', { name: 'Conversations' })[0].querySelector('[aria-current=page]')).toBeTruthy());

  await user.click(within(screen.getAllByRole('navigation', { name: 'Conversations' })[0]).getByRole('button', { name: /^Light and motion/ }));
  expect(await screen.findByText(paragraph('It refracts [1].'))).toBeTruthy();
});
