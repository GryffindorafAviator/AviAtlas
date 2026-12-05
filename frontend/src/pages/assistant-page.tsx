import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { request } from '@/api';
import { Assistant } from '@/Assistant';
import { PageHeader } from '@/components/shared/page-header';
import { ScopeSelect } from '@/components/shared/scope-select';
import { useCollections } from '@/hooks/use-collections';
import { sourceHref } from '@/lib/nav';

/** Number of documents in scope, or null while unknown. */
function useScopeTotal(collectionId: string) {
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    setTotal(null);
    request<{ total: number }>(`/documents?limit=1&offset=0${collectionId ? `&collection_id=${collectionId}` : ''}`)
      .then(data => { if (active) setTotal(data.total); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [collectionId]);
  return total;
}

export function AssistantPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const collectionId = params.get('collection') ?? '';
  // A question from Home or the command menu is read once, then removed so a reload doesn't send it again.
  const [arrival] = useState(() => ({ question: params.get('q') ?? '', send: params.get('send') === '1', conversation: params.get('conversation') ?? undefined }));
  useEffect(() => {
    if (!params.has('q') && !params.has('send') && !params.has('conversation')) return;
    const next = new URLSearchParams(params); next.delete('q'); next.delete('send'); next.delete('conversation');
    setParams(next, { replace: true });
  }, []);
  const { collections } = useCollections();
  const total = useScopeTotal(collectionId);
  const active = collections.find(c => c.collection_id === collectionId);
  const scopeName = active ? `“${active.name}”` : 'your library';
  return (
    <div className="flex h-[calc(100svh-var(--header-height))] min-h-0 flex-col gap-4 p-4 md:p-6">
      <PageHeader title="Assistant" description="Ask across your documents. Every answer lists the passages it used."
        actions={<ScopeSelect collections={collections} value={collectionId} onChange={id => setParams(id ? { collection: id } : {})} />} />
      <div className="library-assistant">
        <Assistant key={collectionId} scope={collectionId ? { collection_id: collectionId } : {}}
          title={active ? `Ask ${scopeName}` : 'Ask your library'} subtitle={`Searches every processed document in ${scopeName}.`}
          disabledNotice={total === 0 ? 'There are no documents in this scope yet. Upload one in the Library.' : undefined}
          placeholder={`What would you like to know from ${scopeName}?`}
          suggestions={['Which themes do these documents share?', 'Which documents mention the same concepts?']}
          initialQuestion={arrival.question} autoAsk={arrival.send} initialConversationId={arrival.conversation}
          onOpenSource={(source, page) => { const href = sourceHref(source, page); if (href) navigate(href); }} />
      </div>
    </div>
  );
}
