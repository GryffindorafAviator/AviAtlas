import Markdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import { CITE, prepareAnswer } from '@/lib/answer-text';

/** Answer Markdown with tables, code, KaTeX math, and clickable [n] citations. */
export function AnswerMarkdown({ text, onCite }: { text: string; onCite?: (citation: number) => void }) {
  return (
    <div className="prose-answer">
      <Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={{
          img: ({ alt }) => <span>{alt || 'image'}</span>,
          a: ({ href, children }) => {
            if (href?.startsWith(CITE)) {
              const n = Number(href.slice(CITE.length));
              return onCite
                ? <button type="button" className="citation" aria-label={`Source ${n}`} onClick={() => onCite(n)}>{children}</button>
                : <span className="citation">{children}</span>;
            }
            return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
          },
        }}>
        {prepareAnswer(text)}
      </Markdown>
    </div>
  );
}
