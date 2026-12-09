// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CollectionMembershipDialog } from '../src/components/documents/collection-membership-dialog';
import type { Collection, Doc } from '../src/api';
import { renderApp } from './render';
vi.mock('../src/Reader', () => ({ Reader: () => <div>Reader</div> }));
const doc: Doc = { document_id: 'd1', filename: 'book.pdf', title: null, status: 'indexed', page_count: 2, chunks_count: 2, last_error: null, uploaded_at: '2026-11-26', collection_ids: [] };
const group: Collection = { collection_id: 'c1', name: 'Physics', document_count: 0, created_at: '', updated_at: '' };
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

it('creates a collection, manages membership, filters documents, and deletes only the collection', async () => {
  let collections: Collection[] = [], ids: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/api/v1/collections' && options?.method === 'POST') {
      collections = [{ ...group, name: JSON.parse(options.body as string).name }]; return json(collections[0], 201);
    }
    if (url === '/api/v1/collections') return json({ items: collections.map(c => ({ ...c, document_count: ids.length ? 1 : 0 })) });
    if (url === '/api/v1/collections/c1' && options?.method === 'DELETE') { collections = []; ids = []; return new Response(null, { status: 204 }); }
    if (url === '/api/v1/documents/d1/collections') { ids = JSON.parse(options!.body as string).collection_ids; return json({ collection_ids: ids }); }
    if (url.startsWith('/api/v1/documents?')) {
      const items = url.includes('collection_id=c1') && !ids.includes('c1') ? [] : [{ ...doc, collection_ids: ids }];
      return json({ items, total: items.length });
    }
    throw new Error(`Unexpected request ${url}`);
  }));
  const user = userEvent.setup(); renderApp();
  await screen.findByText('book.pdf');
  await user.click(screen.getByRole('button', { name: 'New collection' }));
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Physics');
  await user.click(screen.getByRole('button', { name: 'Create collection' }));
  expect(await screen.findByText('This collection is empty')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Physics' })).toBeTruthy();

  await user.click(screen.getByRole('link', { name: 'All documents' }));
  await user.click(await screen.findByRole('button', { name: 'Actions for book.pdf' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Collections…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Collections' });
  await user.click(within(dialog).getByRole('checkbox', { name: 'Physics' }));
  await user.click(within(dialog).getByRole('button', { name: 'Save collections' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await user.click(await screen.findByRole('link', { name: 'Physics, 1 document' }));
  expect(await screen.findByText('book.pdf')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Delete collection' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete collection' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: /Physics/ })).toBeNull());
  expect(await screen.findByText('book.pdf')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Library' })).toBeTruthy();
});

it('renames the open collection', async () => {
  let name = 'Physics';
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/api/v1/collections/c1' && options?.method === 'PATCH') { name = JSON.parse(options.body as string).name; return json({ ...group, name }); }
    if (url === '/api/v1/collections') return json({ items: [{ ...group, name }] });
    return json({ items: [], total: 0 });
  }));
  const user = userEvent.setup(); renderApp('/library?collection=c1');
  await user.click(await screen.findByRole('button', { name: 'Rename' }));
  const input = screen.getByRole('textbox', { name: 'Name' });
  expect((input as HTMLInputElement).value).toBe('Physics');
  await user.clear(input); await user.type(input, 'Mechanics{Enter}');
  expect(await screen.findByRole('heading', { name: 'Mechanics' })).toBeTruthy();
});

it('uploads into the open collection', async () => {
  let uploadUrl = '';
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/api/v1/collections') return json({ items: [group] });
    if (url.startsWith('/api/v1/documents/upload')) { uploadUrl = url; expect(options?.body).toBeInstanceOf(FormData); return json({ document_id: 'd1', status: 'queued' }); }
    return json({ items: [], total: 0 });
  }));
  const user = userEvent.setup(); const { container } = renderApp();
  await user.click(await screen.findByRole('link', { name: 'Physics, 0 documents' }));
  await screen.findByText('This collection is empty');
  await user.upload(container.querySelector('input[type=file]') as HTMLInputElement, new File(['%PDF'], 'new.pdf', { type: 'application/pdf' }));
  await waitFor(() => expect(uploadUrl).toBe('/api/v1/documents/upload?collection_id=c1'));
  expect(await screen.findByText('Uploaded new.pdf')).toBeTruthy();
});

it('failed membership saves preserve the selection and keep the dialog open', async () => {
  const onClose = vi.fn(), onSaved = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'Collection not found.' }, 404)));
  const user = userEvent.setup();
  render(<CollectionMembershipDialog doc={doc} collections={[group]} onClose={onClose} onSaved={onSaved}/>);
  await user.click(screen.getByRole('checkbox', { name: 'Physics' }));
  await user.click(screen.getByRole('button', { name: 'Save collections' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Collection not found.');
  expect(screen.getByRole('checkbox').getAttribute('aria-checked')).toBe('true');
  expect(onSaved).not.toHaveBeenCalled(); expect(onClose).not.toHaveBeenCalled();
});
