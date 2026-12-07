import { useEffect, useState, type Ref } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { canAsk, request, type ContentBlock, type Doc } from '@/api';
import { cn } from 'cn';

/** Parsed blocks of a non-PDF document; null while loading. */
export function useDocumentContent(doc: Doc, enabled: boolean) {
  const [blocks, setBlocks] = useState<ContentBlock[] | null>(null), [error, setError] = useState('');
  const ready = enabled && canAsk(doc);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    request<{ blocks: ContentBlock[] }>(`/documents/${doc.document_id}/content`)
      .then(data => { if (active) { setBlocks(data.blocks); setError(''); } })
      .catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [doc.document_id, ready]);
  return { blocks, error, ready };
}

export const blockElementId = (blockId: string) => `block-${blockId}`;

function Block({ block, markdown }: { block: ContentBlock; markdown: boolean }) {
  if (block.type === 'heading') return <h3 className="mt-6 mb-2 text-lg font-semibold text-foreground">{block.content}</h3>;
  if (block.type === 'equation' || block.type === 'code') return (
    <pre className="my-2 rounded-md border bg-muted/50 px-3 py-2 font-mono text-[13px] whitespace-pre-wrap break-words">{block.content}</pre>
  );
  if (block.type === 'table' || markdown) return (
    <div className="prose-reader"><Markdown remarkPlugins={[remarkGfm]}>{block.content}</Markdown></div>
  );
  return <p className="my-2 whitespace-pre-wrap">{block.content}</p>;
}

/** Reads DOCX, Markdown, and text documents block by block; `cited` blocks are marked and the first is scrolled into view. */
export function TextView({ doc, blocks, error, ready, cited, stageRef, onSelect }: {
  doc: Doc; blocks: ContentBlock[] | null; error: string; ready: boolean; cited: string[];
  stageRef: Ref<HTMLDivElement>; onSelect: () => void;
}) {
  useEffect(() => {
    if (cited.length && blocks) document.getElementById(blockElementId(cited[0]))?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [cited, blocks]);
  const marked = new Set(cited), markdown = doc.source_format === 'markdown';
  const notice = error || (!ready ? 'You can read this document once processing finishes.'
    : !blocks ? 'Opening document…' : !blocks.length ? 'No text was extracted from this document.' : '');
  return (
    <div ref={stageRef} onMouseUp={onSelect} onKeyUp={onSelect} className="min-h-0 flex-1 overflow-auto bg-background">
      {notice ? <p role={error ? 'alert' : undefined} className={cn('px-6 py-16 text-center text-sm text-muted-foreground', error && 'text-destructive')}>{notice}</p>
        : <article className="mx-auto max-w-[72ch] px-6 py-8 text-[15px] leading-7 text-foreground">
          {blocks!.map(b => (
            <div key={b.block_id} id={blockElementId(b.block_id)}
              className={cn('text-block -ml-3 scroll-mt-6 border-l-2 border-transparent pl-2.5', marked.has(b.block_id) && 'is-cited rounded-r-md border-highlight bg-accent/60')}>
              <Block block={b} markdown={markdown} />
            </div>
          ))}
        </article>}
    </div>
  );
}
