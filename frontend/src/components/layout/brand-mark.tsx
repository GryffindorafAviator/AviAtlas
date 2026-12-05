import { cn } from '@/lib/utils';

/** AviAtlas mark: a globe with one meridian and a marked point — a place you can trace back to. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-5 text-primary', className)}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
      <ellipse cx="12" cy="12" rx="4" ry="9" stroke="currentColor" strokeWidth="1.2" opacity=".55" />
      <path d="M3 12h18" stroke="currentColor" strokeWidth="1.2" opacity=".55" />
      <circle cx="15.6" cy="7.6" r="2.1" fill="currentColor" />
    </svg>
  );
}
