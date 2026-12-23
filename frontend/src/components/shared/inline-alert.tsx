'use client';

import * as React from 'react';
import { AlertTriangle, Info, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export type InlineAlertVariant = 'error' | 'warning' | 'info';

interface InlineAlertProps {
  variant?: InlineAlertVariant;
  /** Plain words: what happened + what to do next. Stays on screen. */
  message: string;
  className?: string;
}

const VARIANT_STYLES: Record<
  InlineAlertVariant,
  { box: string; icon: React.ComponentType<{ className?: string }> }
> = {
  error: {
    box: 'border-destructive/40 bg-destructive/10 text-destructive',
    icon: XCircle,
  },
  warning: {
    box: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
    icon: AlertTriangle,
  },
  info: {
    box: 'border-primary/30 bg-primary/5 text-foreground',
    icon: Info,
  },
};

/**
 * Error / warning / info box that stays on screen near the form.
 * Toasts disappear; this does not. Use plain words in `message`.
 */
export function InlineAlert({ variant = 'error', message, className }: InlineAlertProps) {
  const { box, icon: Icon } = VARIANT_STYLES[variant];
  return (
    <div
      role={variant === 'info' ? 'status' : 'alert'}
      className={cn(
        'flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm font-medium leading-snug',
        box,
        className,
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}
