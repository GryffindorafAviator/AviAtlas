import type { Source } from './api';

/** Per-strategy ranks and scores for one result. Scores of different strategies are not comparable. */
export function ScoreBadges({ source }: { source: Source }) {
  const scores = source.scores ?? {}, ranks = source.ranks ?? {};
  const badges: [string, string, string][] = [];
  if ('dense' in scores) badges.push(['dense', `Semantic #${ranks.dense ?? '—'}`, scores.dense.toFixed(3)]);
  if ('bm25' in scores) badges.push(['bm25', `Keyword #${ranks.bm25 ?? '—'}`, scores.bm25.toFixed(2)]);
  if ('rrf' in scores) badges.push(['rrf', 'Fused', scores.rrf.toFixed(4)]);
  if (!badges.length) return null;
  return (
    <div className="score-badges flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {badges.map(([key, label, value]) => (
        <span key={key} className={`score-badge score-${key} rounded-md border border-border px-1.5 py-0.5 font-mono tabular-nums whitespace-nowrap`}>{label} · {value}</span>
      ))}
      {!!source.matched_terms?.length && <span className="matched-terms break-words">Matched: {source.matched_terms.join(', ')}</span>}
    </div>
  );
}
