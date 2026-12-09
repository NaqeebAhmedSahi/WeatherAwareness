import clsx from 'clsx';
import { LoaderCircle } from 'lucide-react';

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <LoaderCircle
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      className={clsx('size-4 animate-spin text-ink-muted', className)}
    />
  );
}

/** Placeholder block for loading layouts. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx('animate-pulse rounded-md bg-surface-700/70', className)} />;
}
