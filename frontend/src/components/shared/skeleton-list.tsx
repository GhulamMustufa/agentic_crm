import { cn } from '@/lib/utils';

/** Grey rows that look like the list that is loading. */
export function SkeletonList({
  rows = 5,
  className,
  label = 'Loading…',
}: {
  rows?: number;
  className?: string;
  label?: string;
}) {
  const safeRows = Math.max(1, Math.min(20, rows));
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className={cn('divide-y divide-border', className)}
    >
      {Array.from({ length: safeRows }).map((_, i) => (
        <div key={i} className="flex items-center justify-between gap-3 p-4" aria-hidden="true">
          <div className="flex-1 space-y-2">
            <div className="h-4 w-2/5 animate-pulse rounded bg-muted" />
            <div className="h-3 w-3/5 animate-pulse rounded bg-muted" />
          </div>
          <div className="h-5 w-16 shrink-0 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}
