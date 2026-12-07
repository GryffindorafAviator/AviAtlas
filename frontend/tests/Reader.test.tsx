// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Reader } from '../src/Reader';
import type { Doc } from '../src/api';
import { chatServer, conversation, hangingStream, json, message, paragraph, sse, turn } from './chatServer';

vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({ children, onLoadSuccess }: { children: React.ReactNode; onLoadSuccess?: (pdf: { numPages: number }) => void }) => {
    React.useEffect(() => { onLoadSuccess?.({ numPages: 10 }); }, []);
    return <div>{children}</div>;
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <div>PDF page {pageNumber}</div>,
}));
const doc: Doc = { document_id: 'test-document', filename: 'book.pdf', title: null, status: 'indexed', page_count: 2, chunks_count: 5, last_error: null, uploaded_at: '2026-11-26' };
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const answering = (reply: Parameters<typeof turn>[1]) => chatServer({ reply: b => sse(turn(b, reply)) });
const lastPost = (server: ReturnType<typeof chatServer>) => server.posts().at(-1)!.body;

it('clicking Send starts a document conversation and streams the answer', async () => {
  const server = answering({ content: 'A grounded answer [1].' });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<React.StrictMode><Reader doc={doc}/></React.StrictMode>);
  await user.type(screen.getByRole('textbox'), 'What does this document explain?');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(paragraph('A grounded answer [1].'));
  expect(server.calls.filter(c => c.method === 'POST').map(c => c.url)).toEqual(['/api/v1/conversations', expect.stringMatching(/\/conversations\/c\d+\/messages$/)]);
  expect(server.calls.find(c => c.method === 'POST')!.body).toEqual({ document_ids: [doc.document_id] });
  expect(lastPost(server)).toEqual({ question: 'What does this document explain?', mode: 'grounded', top_k: 5 });
  expect(screen.getByText('What does this document explain?')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
});
it('shows pending state and recovers from an API error without losing the question', async () => {
  let resolve!: (response: Response) => void;
  const server = chatServer({ reply: () => new Promise<Response>(r => { resolve = r; }) });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await user.type(screen.getByRole('textbox'), 'Explain attention');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText(/Searching documents and writing the answer/)).toBeTruthy();
  resolve(json({ detail: 'An answer is still being generated in this conversation.' }, 409));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('still being generated');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Explain attention');
  await waitFor(() => expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false));
});
it('Enter sends, Shift+Enter adds a newline, and empty questions do not send', async () => {
  const server = answering({ content: 'Keyboard answer' });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await user.click(screen.getByRole('textbox'));
  await user.keyboard('{Enter}');
  await user.type(screen.getByRole('textbox'), 'First line');
  await user.keyboard('{Shift>}{Enter}{/Shift}Second line');
  expect(server.posts()).toHaveLength(0);
  await user.keyboard('{Enter}');
  await screen.findByText('Keyboard answer');
  expect(lastPost(server).question).toBe('First line\nSecond line');
});
it('preserves input and submission when a status poll refreshes the document', async () => {
  const server = answering({ content: 'After refresh' });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  const { rerender } = render(<Reader doc={doc}/>);
  await user.type(screen.getByRole('textbox'), 'My question');
  rerender(<Reader doc={{ ...doc }}/>);
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('After refresh');
  expect(server.posts()).toHaveLength(1);
});
it('disables submission until the document finishes indexing', async () => {
  const server = chatServer(); vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  const { rerender } = render(<Reader doc={{ ...doc, status: 'indexing', chunks_count: 0 }}/>);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  rerender(<Reader doc={doc}/>);
  await user.type(screen.getByRole('textbox'), 'Ready');
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
  expect(server.posts()).toHaveLength(0);
});
it('open mode labels model-supplied content and warns about unknown citations', async () => {
  const server = answering({ content: '[LIBRARY]\nFrom the book [1].\n[MODEL]\nBackground knowledge.', mode: 'open', invalid_citations: [7],
    segments: [{ source_type: 'library', text: 'From the book [1].' }, { source_type: 'model', text: 'Background knowledge.' }] });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await user.click(screen.getByRole('radio', { name: 'Allow model knowledge' }));
  await user.type(screen.getByRole('textbox'), 'Why?{Enter}');
  await screen.findByText(/cites sources that do not exist/);
  expect(lastPost(server).mode).toBe('open');
  expect(screen.getByText(paragraph('From the book [1].'))).toBeTruthy();
  const model = screen.getByText('Background knowledge.').closest('section')!;
  expect(model.className).toContain('segment-model');
  expect(model.textContent).toContain('From the model');
  expect(screen.getByText(/cites sources that do not exist/).textContent).toContain('[7]');
});
it('asks about selected text and clears the selection after sending', async () => {
  const server = answering({ content: 'Explained.' });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc} initialPage={3}/>);
  const page = await screen.findByText('PDF page 3');
  vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '  angular velocity\n is a vector ', anchorNode: page } as unknown as globalThis.Selection);
  fireEvent.mouseUp(page);
  expect(screen.getByText('angular velocity is a vector')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Explain this' }));
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Explained.');
  expect(lastPost(server).selection).toEqual({ text: 'angular velocity is a vector', document_id: doc.document_id, page_number: 3 });
  expect(screen.queryByRole('button', { name: 'Remove selected text' })).toBeNull();
  expect(screen.getAllByText('angular velocity is a vector')[0].closest('blockquote')).toBeTruthy();
});
it('ignores selections outside the page and lets the user discard a selection', async () => {
  vi.stubGlobal('fetch', chatServer().fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  const page = await screen.findByText('PDF page 1');
  const spy = vi.spyOn(window, 'getSelection');
  spy.mockReturnValue({ toString: () => 'outside', anchorNode: document.body } as unknown as globalThis.Selection);
  fireEvent.mouseUp(page);
  expect(screen.queryByText('outside')).toBeNull();
  spy.mockReturnValue({ toString: () => 'inside', anchorNode: page } as unknown as globalThis.Selection);
  fireEvent.mouseUp(page);
  await user.click(screen.getByRole('button', { name: 'Remove selected text' }));
  expect(screen.queryByText('inside')).toBeNull();
});
it('citation buttons jump the reader to the cited page', async () => {
  vi.stubGlobal('fetch', answering({ content: 'See [1].', sources: [
    { chunk_id: 'c1', content: 'Evidence', page_range: [4, 4], provenance: [{ page_number: 4 }], document_name: 'book.pdf' }] }).fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await screen.findByText('PDF page 1');
  await user.type(screen.getByRole('textbox'), 'Where?{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Open page 4' }));
  expect(screen.getByText('PDF page 4')).toBeTruthy();
});
it('reopens the latest conversation for this document and follows up in it', async () => {
  const mine = conversation({ title: 'Rotation', document_ids: [doc.document_id] });
  const other = conversation({ title: 'Elsewhere', document_ids: ['another-doc'] });
  const library = conversation({ title: 'Library chat' });
  const server = chatServer({ conversations: [mine, other, library], details: { [mine.conversation_id]: [
    message({ role: 'user', content: 'What is rotation?' }),
    message({ role: 'assistant', content: 'Turning about an axis [1].', segments: [{ source_type: 'library', text: 'Turning about an axis [1].' }], removed_source_count: 1 })] },
    reply: b => sse(turn(b, { content: 'It is a vector.', search_query: 'angular velocity of rotation' })) });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  expect(await screen.findByText(paragraph('Turning about an axis [1].'))).toBeTruthy();
  expect(screen.getByText('1 source came from deleted documents.')).toBeTruthy();
  await user.click(screen.getByRole('combobox', { name: 'Conversation' }));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Rotation']);
  await user.keyboard('{Escape}');
  await user.type(screen.getByRole('textbox'), 'And its velocity?{Enter}');
  await screen.findByText('It is a vector.');
  expect(server.calls.filter(c => c.url === '/api/v1/conversations' && c.method === 'POST')).toHaveLength(0);
  expect(server.posts()[0].url).toBe(`/api/v1/conversations/${mine.conversation_id}/messages`);
  expect(screen.getByText('Searched: angular velocity of rotation')).toBeTruthy();
});
it('stop aborts the stream and keeps the partial answer', async () => {
  const server = chatServer({ reply: (b, init) => {
    const events = turn(b, { content: 'Partial answer' }).slice(0, 3);
    return hangingStream(events, init.signal);
  } });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await user.type(screen.getByRole('textbox'), 'Long question{Enter}');
  expect(await screen.findByText('Partial')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Stop' }));
  expect(await screen.findByText('Stopped.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
});
it('starts a new conversation, renames, and deletes the current one after confirming', async () => {
  const first = conversation({ title: 'First', document_ids: [doc.document_id] });
  const second = conversation({ title: 'Second', document_ids: [doc.document_id] });
  const server = chatServer({ conversations: [first, second], details: {
    [first.conversation_id]: [message({ role: 'user', content: 'first question' })],
    [second.conversation_id]: [message({ role: 'user', content: 'second question' })] }});
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await screen.findByText('first question');
  await user.click(screen.getByRole('button', { name: 'New conversation' }));
  expect(screen.queryByText('first question')).toBeNull();
  expect(screen.getByText('Ask about what you’re reading')).toBeTruthy();
  await user.click(screen.getByRole('combobox', { name: 'Conversation' }));
  await user.click(screen.getByRole('option', { name: 'First' }));
  await screen.findByText('first question');
  await user.click(screen.getByRole('button', { name: 'Conversation actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
  const title = await screen.findByRole('textbox', { name: 'Title' });
  await user.clear(title); await user.type(title, 'Spin{Enter}');
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Conversation' }).textContent).toBe('Spin'));
  expect(server.calls.find(c => c.method === 'PATCH')!.body).toEqual({ title: 'Spin' });
  await user.click(screen.getByRole('button', { name: 'Conversation actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Delete conversation…' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await screen.findByText('second question');
  expect(server.calls.some(c => c.method === 'DELETE' && c.url.endsWith(first.conversation_id))).toBe(true);
  await user.click(screen.getByRole('combobox', { name: 'Conversation' }));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Second']);
});
it('reads a Markdown document by blocks and locates cited paragraphs', async () => {
  const md: Doc = { ...doc, document_id: 'md-doc', filename: 'notes.md', source_format: 'markdown', page_count: null };
  const blocks = [
    { block_id: 'b1', type: 'heading', content: '角速度', page_number: null },
    { block_id: 'b2', type: 'paragraph', content: '角速度描述**转动**快慢。', page_number: null },
    { block_id: 'b3', type: 'equation', content: '$$\n\\omega = d\\theta / dt\n$$', page_number: null },
    { block_id: 'b4', type: 'table', content: '| 量 | 单位 |\n|---|---|\n| 角速度 | rad/s |', page_number: null }];
  const server = chatServer({
    reply: b => sse(turn(b, { content: 'See [1].', sources: [{ chunk_id: 'k', content: '| 角速度 | rad/s |', page_range: null, provenance: [], document_name: 'notes.md', block_ids: ['b4'], section_title: '角速度' }] })),
    other: url => url === '/api/v1/documents/md-doc/content' ? json({ document_id: 'md-doc', source_format: 'markdown', blocks }) : undefined });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={md}/>);
  expect(await screen.findByRole('heading', { name: '角速度' })).toBeTruthy();
  expect(screen.getByText('转动').tagName).toBe('STRONG');
  expect(screen.getByText(/omega = d/).tagName).toBe('PRE');
  expect(screen.getByRole('cell', { name: 'rad/s' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Download original' }).getAttribute('href')).toBe('/api/v1/documents/md-doc/file');
  await user.type(screen.getByRole('textbox'), 'Unit?{Enter}');
  expect(await screen.findByText('§ 角速度')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Open page/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show in document' }));
  expect(document.getElementById('block-b4')!.className).toContain('is-cited');
  expect(document.getElementById('block-b2')!.className).not.toContain('is-cited');
});
it('opens a text document at the block a library source pointed to', async () => {
  const txt: Doc = { ...doc, document_id: 'txt-doc', filename: 'a.txt', source_format: 'text', page_count: null };
  vi.stubGlobal('fetch', chatServer({ other: url => url.endsWith('/content') ? json({ document_id: 'txt-doc', source_format: 'text', blocks: [
    { block_id: 'p1', type: 'paragraph', content: 'One', page_number: null }, { block_id: 'p2', type: 'paragraph', content: 'Two', page_number: null }] }) : undefined }).fetcher);
  render(<Reader doc={txt} initialBlock="p2"/>);
  await screen.findByText('Two');
  expect(document.getElementById('block-p2')!.className).toContain('is-cited');
  expect(screen.getByText('One').tagName).toBe('P');
});
it('a document being reprocessed keeps answering from its previous index', async () => {
  vi.stubGlobal('fetch', chatServer().fetcher);
  render(<Reader doc={{ ...doc, status: 'parsing' }}/>);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
  expect(screen.getByText('Reprocessing · still answerable')).toBeTruthy();
});

it('reports the PDF position as pages change', async () => {
  vi.stubGlobal('fetch', chatServer({}).fetcher);
  const onPosition = vi.fn();
  const user = userEvent.setup();
  render(<Reader doc={doc} initialPage={4} onPosition={onPosition}/>);
  await waitFor(() => expect(onPosition).toHaveBeenLastCalledWith(4, 10));
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(onPosition).toHaveBeenLastCalledWith(5, 10);
});

it('searches within the document and opens a hit at its page with the region highlighted', async () => {
  const server = chatServer({ other: (url, init) => url === '/api/v1/search' ? json({ query: 'torque', document_ids: [doc.document_id], skipped_document_ids: [], results: [
    { chunk_id: 'h1', content: 'Torque is the rotational analogue of force.', page_range: [6, 6], matched_terms: ['torque'], section_title: 'Rotation',
      provenance: [{ page_number: 6, bbox: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.3 } }] }] }) : undefined });
  vi.stubGlobal('fetch', server.fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc}/>);
  await screen.findByText('PDF page 1');
  await user.click(screen.getByRole('tab', { name: 'Search' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search this document' }), 'torque{Enter}');
  const hit = await screen.findByRole('button', { name: /rotational analogue/ });
  expect(server.calls.find(c => c.url === '/api/v1/search')!.body).toMatchObject({ query: 'torque', document_ids: [doc.document_id] });
  expect(hit.querySelector('mark')!.textContent).toBe('Torque');
  await user.click(hit);
  expect(screen.getByText('PDF page 6')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Clear highlight' })).toBeTruthy();
});

it('arrives from a search hit: opens its page, outlines it, and quotes it in Ask', async () => {
  vi.stubGlobal('fetch', chatServer().fetcher);
  const hit = { chunk_id: 'h', content: 'Torque', page_range: [6, 6] as [number, number], provenance: [{ page_number: 6, bbox: { x0: .1, y0: .1, x1: .5, y1: .2 } }] };
  render(<Reader doc={doc} initialSource={hit} initialSelection={{ text: 'Torque is a twist', document_id: doc.document_id, page_number: 6 }}/>);
  expect(await screen.findByText('PDF page 6')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Clear highlight' })).toBeTruthy();
  expect(screen.getByText('Torque is a twist')).toBeTruthy();
});

it('scrolls through pages by default, switches to one page at a time, and quotes the page a selection is on', async () => {
  vi.stubGlobal('fetch', chatServer().fetcher);
  const user = userEvent.setup();
  render(<Reader doc={doc} initialPage={3}/>);
  expect(await screen.findByText('PDF page 4')).toBeTruthy();
  expect(screen.getByText('PDF page 2')).toBeTruthy();
  const next = screen.getByText('PDF page 4');
  vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'on the next page', anchorNode: next } as unknown as globalThis.Selection);
  fireEvent.mouseUp(next);
  expect(screen.getByText('Selected text · p. 4')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Show one page at a time' }));
  expect(screen.queryByText('PDF page 4')).toBeNull();
  expect(screen.getByText('PDF page 3')).toBeTruthy();
  expect(localStorage.getItem('aviatlas-page-layout')).toBe('single');
  await user.click(screen.getByRole('button', { name: 'Scroll through all pages' }));
  expect(await screen.findByText('PDF page 4')).toBeTruthy();
  expect(localStorage.getItem('aviatlas-page-layout')).toBeNull();
});
