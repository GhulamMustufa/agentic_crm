import * as React from 'react';
import { cn } from '@/lib/utils';

/** One list line: name, small line under it, money/status on the right. */
export function ListRow({
  title,
  subtitle,
  right,
  footer,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('space-y-2 p-4', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">{title}</div>
          {subtitle ? <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div> : null}
        </div>
        {right ? <div className="shrink-0 text-right">{right}</div> : null}
      </div>
      {footer}
    </div>
  );
}
