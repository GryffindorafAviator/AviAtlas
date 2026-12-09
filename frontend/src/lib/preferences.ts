import { useSyncExternalStore } from 'react';

/**
 * Per-browser preferences in localStorage. Every change notifies subscribers in this tab (custom event)
 * and in other tabs (`storage`), so settings apply immediately everywhere.
 */
const EVENT = 'aviatlas-preferences';

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(EVENT, onChange); window.removeEventListener('storage', onChange); };
}
function readRaw(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function writeRaw(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage disabled */ }
  window.dispatchEvent(new Event(EVENT));
}
/** The raw stored string is the snapshot, so React compares by value and never loops. */
const useRaw = (key: string) => useSyncExternalStore(subscribe, () => readRaw(key), () => null);

// Retrieval scores are a diagnostic; Discover and answers show them only when this is on.
const SCORES_KEY = 'aviatlas-show-scores';
export const useShowScores = () => useRaw(SCORES_KEY) === '1';
export const setShowScores = (on: boolean) => writeRaw(SCORES_KEY, on ? '1' : null);

// Text size scales the root font size; public/theme-init.js applies it before first paint.
export type TextSize = 'small' | 'default' | 'large';
const TEXT_KEY = 'aviatlas-text-size';
const textSize = (raw: string | null): TextSize => raw === 'small' || raw === 'large' ? raw : 'default';
export const useTextSize = () => textSize(useRaw(TEXT_KEY));
export function setTextSize(size: TextSize) {
  writeRaw(TEXT_KEY, size === 'default' ? null : size);
  applyTextSize(size);
}
export function applyTextSize(size: TextSize = textSize(readRaw(TEXT_KEY))) {
  if (size === 'default') delete document.documentElement.dataset.textSize;
  else document.documentElement.dataset.textSize = size;
}

// PDF zoom in the Reader. The Reader saves changes made there, so this is "the zoom new documents open at".
export type Zoom = { fit: 'width' | 'page' } | { scale: number };
const ZOOM_KEY = 'aviatlas-reader-zoom';
export function parseZoom(raw: string | null): Zoom {
  try {
    const value = JSON.parse(raw ?? 'null');
    if (value?.fit === 'width' || value?.fit === 'page') return { fit: value.fit };
    if (typeof value?.scale === 'number' && value.scale > 0) return { scale: value.scale };
  } catch { /* fall through */ }
  return { fit: 'width' };
}
export const readZoom = () => parseZoom(readRaw(ZOOM_KEY));
export const useZoomPreference = () => parseZoom(useRaw(ZOOM_KEY));
export const setZoomPreference = (zoom: Zoom) => writeRaw(ZOOM_KEY, JSON.stringify(zoom));

// Reopen a document at the last page read on this device (on by default).
const RESUME_KEY = 'aviatlas-resume-reading';
export const resumeReading = () => readRaw(RESUME_KEY) !== 'off';
export const useResumeReading = () => useRaw(RESUME_KEY) !== 'off';
export const setResumeReading = (on: boolean) => writeRaw(RESUME_KEY, on ? null : 'off');

// PDF page layout: every page in one scrolling column (default), or one page at a time.
export type PageLayout = 'continuous' | 'single';
const LAYOUT_KEY = 'aviatlas-page-layout';
const pageLayout = (raw: string | null): PageLayout => raw === 'single' ? 'single' : 'continuous';
export const readPageLayout = () => pageLayout(readRaw(LAYOUT_KEY));
export const usePageLayout = () => pageLayout(useRaw(LAYOUT_KEY));
export const setPageLayout = (layout: PageLayout) => writeRaw(LAYOUT_KEY, layout === 'continuous' ? null : layout);
