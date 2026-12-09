import clsx from 'clsx';
import type { ComponentPropsWithoutRef } from 'react';

/** Bordered surface. `raised` lifts it one step for the panel's hero content. */
export function Card({
  raised = false,
  className,
  ...rest
}: ComponentPropsWithoutRef<'div'> & { raised?: boolean }) {
  return (
    <div
      className={clsx(
        'rounded-xl border',
        raised ? 'border-line-strong bg-surface-800 shadow-panel' : 'border-line bg-surface-850',
        className,
      )}
      {...rest}
    />
  );
}

/** Small uppercase label above a group of content. */
export function Eyebrow({ className, ...rest }: ComponentPropsWithoutRef<'p'>) {
  return (
    <p
      className={clsx('text-[11px] font-medium uppercase tracking-[0.08em] text-ink-faint', className)}
      {...rest}
    />
  );
}
