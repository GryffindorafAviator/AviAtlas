// jsdom lacks these browser APIs; Radix and the sidebar's mobile check need them.
import React from 'react';
import { configure } from '@testing-library/react';
import { vi } from 'vitest';

configure({ asyncUtilTimeout: 3000 });

if (typeof window !== 'undefined') {
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= vi.fn();
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
}

// Resizable panels hit-test pointer events against element geometry, which is all zeros in jsdom,
// so every click lands on a separator. Plain containers keep the layout's content testable.
vi.mock('react-resizable-panels', () => {
  type Props = { children?: React.ReactNode; className?: string; id?: string };
  const box = ({ children, className, id }: Props) => React.createElement('div', { className, id }, children);
  return {
    Group: box, Panel: box,
    Separator: ({ className }: Props) => React.createElement('div', { role: 'separator', className }),
    usePanelRef: () => React.useRef(null),
    useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: () => undefined }),
  };
});
