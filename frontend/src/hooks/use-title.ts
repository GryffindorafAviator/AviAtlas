import { useEffect } from 'react';

/** Sets the browser tab title for the current page ("Library · AviAtlas"); screen readers announce it on navigation. */
export function useTitle(title: string | null | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · AviAtlas` : 'AviAtlas';
  }, [title]);
}
