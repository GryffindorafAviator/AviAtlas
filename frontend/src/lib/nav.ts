import { GraduationCap, House, LibraryBig, MessagesSquare, NotebookPen, Telescope, Waypoints, type LucideIcon } from 'lucide-react';
import type { Source } from '@/api';

export type NavItem = { title: string; to: string; icon: LucideIcon };

/** Primary navigation, ui-design.md §4.1. The Reader is a destination, not a nav item. */
export const primaryNav: NavItem[] = [
  { title: 'Home', to: '/', icon: House },
  { title: 'Library', to: '/library', icon: LibraryBig },
  { title: 'Discover', to: '/discover', icon: Telescope },
  { title: 'Assistant', to: '/assistant', icon: MessagesSquare },
];

/** Shown disabled until implemented (§4.1: "clearly marked as unavailable"). */
export const futureNav: NavItem[] = [
  { title: 'Notebook', to: '/notebook', icon: NotebookPen },
  { title: 'Connections', to: '/connections', icon: Waypoints },
  { title: 'Learning', to: '/learning', icon: GraduationCap },
];

export function isActivePath(pathname: string, to: string) {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);
}

/** Reader URL for a document, optionally at a page or a text block. */
export function readerHref(documentId: string, page?: number, block?: string) {
  const params = new URLSearchParams();
  if (page && page > 1) params.set('page', String(page));
  if (block) params.set('block', block);
  const query = params.toString();
  return `/reader/${documentId}${query ? `?${query}` : ''}`;
}

/** Reader URL for a retrieved source, or null when it has no document. */
export function sourceHref(source: Source, page?: number) {
  return source.document_id ? readerHref(source.document_id, page, source.block_ids?.[0]) : null;
}
