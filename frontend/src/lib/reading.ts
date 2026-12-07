/**
 * Where you last were in each document, kept in this browser only (the backend has no reading progress).
 * The UI labels this "on this device" so it is never mistaken for synced data.
 */
const KEY = 'aviatlas-reading';
const LIMIT = 30;

export type ReadingEntry = { documentId: string; openedAt: string; page?: number; pages?: number };

export function readingHistory(): ReadingEntry[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter(e => typeof e?.documentId === 'string' && typeof e?.openedAt === 'string') : [];
  } catch { return []; }
}

function save(entries: ReadingEntry[]) {
  try { localStorage.setItem(KEY, JSON.stringify(entries.slice(0, LIMIT))); } catch { /* storage full or disabled */ }
}

/** Record a visit; page and pages are kept from earlier visits when not given. */
export function recordReading(documentId: string, position: { page?: number; pages?: number } = {}) {
  const entries = readingHistory(), previous = entries.find(e => e.documentId === documentId);
  const entry: ReadingEntry = { ...previous, ...Object.fromEntries(Object.entries(position).filter(([, v]) => v)), documentId, openedAt: new Date().toISOString() };
  save([entry, ...entries.filter(e => e.documentId !== documentId)]);
}

export function forgetReading(documentIds: string[]) {
  save(readingHistory().filter(e => !documentIds.includes(e.documentId)));
}

/** Forget every document's last visit and page on this device. */
export function clearReading() {
  try { localStorage.removeItem(KEY); } catch { /* storage disabled */ }
}
