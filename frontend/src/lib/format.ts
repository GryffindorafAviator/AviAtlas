/** "1 document", "3 documents". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "p. 4" or "pp. 4–6". */
export function pageLabel(range: [number, number] | null | undefined) {
  if (!range) return null;
  return range[0] === range[1] ? `p. ${range[0]}` : `pp. ${range[0]}–${range[1]}`;
}
