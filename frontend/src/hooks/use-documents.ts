import { useCallback, useEffect, useState } from 'react';
import { request, type Doc } from '@/api';

export const PAGE_SIZE = 20;
const POLL_MS = 3000;

/**
 * One page of documents, newest first, optionally filtered by collection.
 * Polls every 3 s so processing status stays current. If a page empties (after deletion), steps back one page.
 */
export function useDocuments(collectionId: string, offset: number, setOffset: (n: number) => void, limit = PAGE_SIZE) {
  const [docs, setDocs] = useState<Doc[]>([]), [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const url = `/documents?limit=${limit}&offset=${offset}${collectionId ? `&collection_id=${collectionId}` : ''}`;

  const apply = useCallback((data: { items: Doc[]; total: number }) => {
    setDocs(data.items); setTotal(data.total);
    if (!data.items.length && offset > 0) setOffset(Math.max(0, offset - limit));
  }, [offset, setOffset, limit]);

  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { const data = await request<{ items: Doc[]; total: number }>(url); if (active) { apply(data); setError(''); } }
      catch (e) { if (active) setError((e as Error).message); }
      finally { if (active) { setLoading(false); timer = setTimeout(poll, POLL_MS); } }
    }
    setLoading(true); void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [url, refreshKey, apply]);

  /** Fetch now; throws so callers can surface the error. */
  const refresh = useCallback(async () => { apply(await request<{ items: Doc[]; total: number }>(url)); }, [url, apply]);
  const restart = useCallback(() => setRefreshKey(n => n + 1), []);
  return { docs, total, loading, error, setError, refresh, restart };
}
