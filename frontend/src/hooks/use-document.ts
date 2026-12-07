import { useCallback, useEffect, useState } from 'react';
import { ApiError, request, type Doc } from '@/api';

const BUSY = ['uploaded', 'queued', 'parsing', 'indexing', 'deleting'];

/** One document by id. Polls every 3 s while it is processing so the Reader sees status changes. */
export function useDocument(id: string | undefined) {
  const [doc, setDoc] = useState<Doc | null>(null), [error, setError] = useState(''), [missing, setMissing] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) return;
    let active = true;
    request<Doc>(`/documents/${id}`)
      .then(d => { if (active) { setDoc(d); setError(''); setMissing(false); } })
      .catch(e => { if (active) { setError((e as Error).message); setMissing(e instanceof ApiError && [404, 422].includes(e.status)); } });
    return () => { active = false; };
  }, [id, tick]);
  const busy = !!doc && BUSY.includes(doc.status);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setTick(n => n + 1), 3000);
    return () => clearTimeout(timer);
  }, [busy, doc]);
  const reload = useCallback(() => setTick(n => n + 1), []);
  // `missing`: the id is malformed or the document no longer exists, so retrying won't help.
  return { doc: doc?.document_id === id ? doc : null, error, missing, reload };
}
