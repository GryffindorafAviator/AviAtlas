import { useSyncExternalStore } from 'react';

/** Small per-browser preferences. Changes notify every subscriber in this tab and others. */
const SCORES_KEY = 'aviatlas-show-scores';
const EVENT = 'aviatlas-preferences';

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(EVENT, onChange); window.removeEventListener('storage', onChange); };
}
const read = () => { try { return localStorage.getItem(SCORES_KEY) === '1'; } catch { return false; } };

/** Retrieval scores are a diagnostic; Discover and answers show them only when this is on. */
export function useShowScores() {
  return useSyncExternalStore(subscribe, read, () => false);
}
export function setShowScores(on: boolean) {
  try { if (on) localStorage.setItem(SCORES_KEY, '1'); else localStorage.removeItem(SCORES_KEY); } catch { /* storage disabled */ }
  window.dispatchEvent(new Event(EVENT));
}
