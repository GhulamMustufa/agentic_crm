'use client';
import { Button } from '@/components/ui/button';

/** Show-more button for lists. Hidden when nothing is left. */
export function SeeMore({
  remaining,
  onClick,
  label = 'See more',
}: {
  remaining: number;
  onClick: () => void;
  label?: string;
}) {
  if (remaining <= 0) return null;
  return (
    <div className="flex justify-center border-t border-border/60 p-3">
      <Button
        type="button"
        variant="outline"
        onClick={onClick}
        className="min-h-11 w-full sm:w-auto"
      >
        {label} ({remaining} more)
      </Button>
    </div>
  );
}
