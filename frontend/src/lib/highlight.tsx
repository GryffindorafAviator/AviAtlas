import type { ReactNode } from 'react';

const escape = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Wraps occurrences of the matched terms in <mark>; case-insensitive. */
export function highlightTerms(text: string, terms: string[] = []): ReactNode {
  const words = terms.filter(t => t.trim()).sort((a, b) => b.length - a.length).map(escape);
  if (!words.length) return text;
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) =>
    i % 2 ? <mark key={i} className="rounded-[2px] bg-highlight/25 text-foreground">{part}</mark> : part);
}

/** A window of `length` characters starting a little before the first matched term, so the hit is visible. */
export function excerpt(text: string, terms: string[] = [], length = 220) {
  const flat = text.replace(/\s+/g, ' ').trim(), lower = flat.toLowerCase();
  const at = Math.min(...terms.map(t => lower.indexOf(t.toLowerCase())).filter(i => i >= 0), Infinity);
  const start = at === Infinity || at < 60 ? 0 : flat.lastIndexOf(' ', at - 40) + 1;
  const body = flat.slice(start, start + length);
  return `${start ? '…' : ''}${body}${start + length < flat.length ? '…' : ''}`;
}
