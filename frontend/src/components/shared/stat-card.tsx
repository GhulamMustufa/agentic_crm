import * as React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/** Big number first, small easy label. Loading shows a soft grey bar. */
export function StatCard({
  label,
  value,
  help,
  icon,
  loading = false,
  valueClassName,
}: {
  label: string;
  value: React.ReactNode;
  help?: string;
  icon?: React.ReactNode;
  loading?: boolean;
  valueClassName?: string;
}) {
  return (
    <Card className="border-border/70">
      <CardContent className="p-3.5 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium sm:text-sm">{label}</p>
          {icon}
        </div>
        {loading ? (
          <div className="my-1 h-7 w-24 animate-pulse rounded bg-muted" aria-hidden="true" />
        ) : (
          <div className={cn('mt-1 text-lg font-bold tabular-nums sm:text-2xl', valueClassName)}>
            {value}
          </div>
        )}
        {help ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{help}</p> : null}
      </CardContent>
    </Card>
  );
}
