import * as React from 'react';
import { cn } from '@/lib/utils';

/** One title, one short help line, optional main button on the right. */
export function PageHeader({
  title,
  help,
  action,
  className,
}: {
  title: string;
  help?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-4 md:flex-row md:items-center md:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
        {help ? <p className="mt-1 text-sm text-muted-foreground">{help}</p> : null}
      </div>
      {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}
