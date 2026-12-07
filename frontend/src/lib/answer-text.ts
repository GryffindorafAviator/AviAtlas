/** Link target that marks a citation; the answer renderer turns these links into citation buttons. */
export const CITE = '#cite-';

const MATH = /(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/;

/**
 * Normalizes model output before Markdown.
 * - A `\[ … \]` that starts a line becomes a `$$` block on lines of its own (remark-math only closes a block on
 *   its own line), indented like that line so it stays inside list items; text after `\]` moves below it.
 * - Other `\[ … \]` and `\( … \)` become inline `$ … $`.
 * - Citation markers such as [3] outside math become `[\[3\]](#cite-3)` links.
 */
export function prepareAnswer(text: string) {
  const blocks = text.replace(/(^|\n)([ \t]*)\\\[([\s\S]*?)\\\][ \t]*([^\n]*)/g, (_, start: string, indent: string, body: string, rest: string) => {
    const lines = body.trim().split('\n').map(l => `${indent}${l.trim()}`).join('\n');
    return `${start}${indent}$$\n${lines}\n${indent}$$${rest.trim() ? `\n\n${indent}${rest.trim()}` : ''}`;
  });
  const inline = blocks
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, body: string) => `$${body.trim()}$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, body: string) => `$${body.trim()}$`);
  return inline.split(MATH)
    .map((part, i) => i % 2 ? part : part.replace(/\[(\d{1,2})\](?![(:])/g, (_, n: string) => `[\\[${n}\\]](${CITE}${n})`))
    .join('');
}
