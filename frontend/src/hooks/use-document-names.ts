import { useEffect, useState } from 'react';
import { request, type Doc } from '@/api';
import { docName } from '@/components/documents/document-actions';

/** Display names by document id, from one list request (the API's limit is 100 per request). */
export function useDocumentNames() {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let active = true;
    request<{ items: Doc[] }>('/documents?limit=100&offset=0')
      .then(data => { if (active) setNames(new Map(data.items.map(d => [d.document_id, docName(d)]))); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  return names;
}
