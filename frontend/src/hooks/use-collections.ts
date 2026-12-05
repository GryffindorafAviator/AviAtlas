import { useCallback, useEffect, useState } from 'react';
import { request, type Collection } from '@/api';

/** Collections with document counts. `reload` refetches; errors are reported, not thrown. */
export function useCollections() {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      const data = await request<{ items: Collection[] }>('/collections');
      setCollections(data.items); setError('');
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { collections, error, setError, reload };
}
