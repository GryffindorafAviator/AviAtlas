import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatNames, isSupportedFile, request, UPLOAD_ACCEPT, type Collection, type Doc } from '@/api';
import { CollectionDialog } from '@/CollectionDialog';
import { PageHeader } from '@/components/shared/page-header';
import { PAGE_SIZE, useDocuments } from '@/hooks/use-documents';
import { useCollections } from '@/hooks/use-collections';
import { plural } from '@/lib/format';
import { readerHref } from '@/lib/nav';

// Transitional markup (legacy.css); rebuilt on the design system in phase 3.
const statusNames: Record<string, string> = { uploaded: 'Pending', queued: 'Queued', parsing: 'Parsing', indexing: 'Indexing', indexed: 'Ready', failed: 'Failed', deleting: 'Deleting' };
const busy = (status: string) => ['queued', 'parsing', 'indexing', 'deleting'].includes(status);

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const collectionId = params.get('collection') ?? '';
  const [offset, setOffset] = useState(0);
  const { docs, total, loading, error, setError, refresh, restart } = useDocuments(collectionId, offset, setOffset);
  const { collections, error: collectionError, setError: setCollectionError, reload: reloadCollections } = useCollections();
  const [uploading, setUploading] = useState(false), [working, setWorking] = useState<string | null>(null);
  const [uploadCollection, setUploadCollection] = useState(collectionId);
  const [membershipDoc, setMembershipDoc] = useState<Doc | null>(null);
  const [collectionBusy, setCollectionBusy] = useState(false), [newName, setNewName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const activeCollection: Collection | undefined = collections.find(c => c.collection_id === collectionId);

  // The collection lives in the URL, so back/forward also resets the page and the upload target.
  useEffect(() => { setUploadCollection(collectionId); setOffset(0); }, [collectionId]);
  function selectCollection(id: string) { setParams(id ? { collection: id } : {}); }
  async function createCollection(event: React.FormEvent) {
    event.preventDefault(); if (!newName.trim()) return;
    setCollectionBusy(true); setCollectionError('');
    try {
      const created = await request<Collection>('/collections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName.trim() }) });
      setNewName(''); await reloadCollections(); selectCollection(created.collection_id);
    } catch (e) { setCollectionError((e as Error).message); }
    finally { setCollectionBusy(false); }
  }
  async function modifyCollection(remove = false) {
    if (!activeCollection) return;
    let name: string | null = null;
    if (remove) {
      if (!window.confirm(`Delete the collection “${activeCollection.name}”? Its documents are kept.`)) return;
    } else {
      name = window.prompt('New collection name', activeCollection.name);
      if (name === null) return;
      if (!name.trim()) { setCollectionError('Enter a collection name.'); return; }
    }
    setCollectionBusy(true); setCollectionError('');
    try {
      await request(`/collections/${activeCollection.collection_id}`, { method: remove ? 'DELETE' : 'PATCH', ...(remove ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name!.trim() }) }) });
      if (remove) selectCollection('');
      await reloadCollections(); restart();
    } catch (e) { setCollectionError((e as Error).message); }
    finally { setCollectionBusy(false); }
  }
  async function upload(file?: File) {
    if (!file) return;
    if (!isSupportedFile(file.name)) { setError('Supported formats: PDF, DOCX, Markdown (.md), and plain text (.txt).'); return; }
    setUploading(true); setError('');
    try {
      const body = new FormData(); body.append('file', file);
      await request(`/documents/upload${uploadCollection ? `?collection_id=${uploadCollection}` : ''}`, { method: 'POST', body });
      setOffset(0); restart(); await reloadCollections();
    } catch (e) { setError((e as Error).message); }
    finally { setUploading(false); if (input.current) input.current.value = ''; }
  }
  async function action(doc: Doc, remove = false) {
    if (remove && !window.confirm(`Delete “${doc.filename}” and its index? This can’t be undone.`)) return;
    if (!remove && doc.needs_reprocess && !window.confirm(`Reprocess “${doc.filename}”? It stays searchable with its current version until processing finishes.`)) return;
    setWorking(doc.document_id); setError('');
    try {
      await request(`/documents/${doc.document_id}${remove ? '' : doc.status === 'failed' ? '/retry' : '/process'}`, { method: remove ? 'DELETE' : 'POST' });
      await refresh(); await reloadCollections();
    } catch (e) { setError((e as Error).message); }
    finally { setWorking(null); }
  }

  return <div className="flex flex-col gap-6 p-4 md:p-6">
    <PageHeader title={activeCollection?.name ?? 'Library'} description="Upload PDF, DOCX, Markdown, or TXT files, then open them to read and ask questions."
      actions={<div className="upload-controls">
        <label htmlFor="upload-collection">Upload to</label>
        <select id="upload-collection" value={uploadCollection} onChange={e => setUploadCollection(e.target.value)} disabled={uploading}>
          <option value="">No collection</option>{collections.map(c => <option key={c.collection_id} value={c.collection_id}>{c.name}</option>)}
        </select>
        <button className="btn btn-ok" disabled={uploading} onClick={() => input.current?.click()}>{uploading ? 'Uploading…' : 'Upload document'}</button>
        <input className="sr-only" ref={input} type="file" accept={UPLOAD_ACCEPT} aria-label="Choose a file to upload" onChange={e => void upload(e.target.files?.[0])}/>
      </div>}/>
    <div className="collection-layout">
      <aside className="collection-sidebar" aria-label="Collections">
        <h2 className="mb-2 text-sm text-muted-foreground">Collections</h2>
        <button className={`btn collection-link ${!collectionId ? 'is-active' : ''}`} aria-pressed={!collectionId} onClick={() => selectCollection('')}>All documents</button>
        <div className="collection-links">{collections.map(c => <button key={c.collection_id} className={`btn collection-link ${collectionId === c.collection_id ? 'is-active' : ''}`} aria-pressed={collectionId === c.collection_id} onClick={() => selectCollection(c.collection_id)}><span>{c.name}</span><small>{c.document_count}</small></button>)}</div>
        <form className="collection-create" onSubmit={createCollection}>
          <label htmlFor="collection-name">New collection</label>
          <input id="collection-name" className="input" maxLength={100} value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Machine learning" disabled={collectionBusy}/>
          <button className="btn btn-ok" disabled={collectionBusy || !newName.trim()}>Create collection</button>
        </form>
        {collectionError && <p className="error" role="alert">{collectionError}</p>}
      </aside>
      <section className="library-content" aria-label="Documents">
        {error && <div className="panel-inset error banner" role="alert">{error} <button className="btn" onClick={() => void refresh().then(() => setError('')).catch(e => setError(e.message))}>Reconnect</button></div>}
        <div className="library-toolbar"><span>{activeCollection?.name || 'All documents'} · {plural(total, 'document')}</span>{activeCollection ? <div className="collection-actions"><button className="btn" disabled={collectionBusy} onClick={() => void modifyCollection()}>Rename</button><button className="btn btn-warn" disabled={collectionBusy} onClick={() => void modifyCollection(true)}>Delete collection</button></div> : <span>Newest first</span>}</div>
        {loading && !docs.length ? <div className="panel-inset empty">Loading library…</div>
          : !docs.length && !error ? <div className="panel-inset empty"><h3>{activeCollection ? 'This collection is empty' : 'Upload your first document'}</h3><p>{activeCollection ? 'Upload a document here, or add existing ones from All documents with “Collections”.' : 'Upload a document, open it, and ask it questions.'}</p><button className="btn btn-ok" disabled={uploading} onClick={() => input.current?.click()}>Upload document</button></div>
          : <div className="document-list">{docs.map(doc => <article className="panel-inset document-card" key={doc.document_id}>
            <div className="document-info"><h3>{doc.filename}</h3>
              <div className="document-groups">{collections.filter(c => doc.collection_ids?.includes(c.collection_id)).map(c => <span key={c.collection_id}>{c.name}</span>)}</div>
              <span className="card-meta"><span className="format-tag">{formatNames[doc.source_format ?? 'pdf']}</span>{doc.ocr_page_count ? <span className="format-tag" title="These pages had no text layer; their text was recognised by OCR and may contain errors">OCR · {plural(doc.ocr_page_count, 'page')}</span> : null}{doc.page_count ? `${plural(doc.page_count, 'page')} · ` : ''}{new Date(doc.uploaded_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>
              {doc.needs_reprocess && <span className="card-meta reprocess-hint">Processed with an older chunker. Reprocess for more accurate table and formula chunks.</span>}
              {(!!doc.edited_chunks || !!doc.excluded_chunks) && <span className="card-meta reprocess-hint">{doc.edited_chunks ?? 0} edited · {doc.excluded_chunks ?? 0} excluded chunks</span>}
              {!!doc.pending_corrections && <span className="card-meta reprocess-hint pending">{plural(doc.pending_corrections, 'correction')} to review (open the document, then Chunks)</span>}
            </div>
            <span className={`status status-${doc.status}`}>{busy(doc.status) && doc.status !== 'deleting' && doc.chunks_count > 0 ? 'Reprocessing · still searchable' : statusNames[doc.status] || doc.status}</span>
            <div className="document-actions">
              <button className="btn" onClick={() => setMembershipDoc(doc)}>Collections</button>
              <Link className="btn" to={readerHref(doc.document_id)}>Open</Link>
              {(['failed', 'uploaded'].includes(doc.status) || doc.needs_reprocess) && <button className="btn btn-ok" disabled={working === doc.document_id} onClick={() => void action(doc)}>{doc.status === 'failed' ? 'Retry' : doc.needs_reprocess ? 'Reprocess' : 'Start processing'}</button>}
              <button className="btn btn-warn" disabled={busy(doc.status) || working === doc.document_id} onClick={() => void action(doc, true)}>Delete</button>
            </div>
            {doc.last_error && <p className="card-error">{doc.last_error}</p>}
          </article>)}</div>}
        {total > PAGE_SIZE && <div className="pagination"><button className="btn" disabled={offset === 0} onClick={() => setOffset(offset - PAGE_SIZE)}>Previous</button><span>{Math.floor(offset / PAGE_SIZE) + 1} / {Math.ceil(total / PAGE_SIZE)}</span><button className="btn" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button></div>}
      </section>
    </div>
    {membershipDoc && <CollectionDialog doc={membershipDoc} collections={collections} onClose={() => setMembershipDoc(null)} onSaved={async () => { await reloadCollections(); await refresh(); restart(); }}/>}
  </div>;
}
