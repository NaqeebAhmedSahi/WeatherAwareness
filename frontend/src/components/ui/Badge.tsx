import clsx from 'clsx';
import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'outline';

const TONE: Record<BadgeTone, string> = {
  neutral: 'border-line bg-surface-800 text-ink-muted',
  accent: 'border-accent-500/40 bg-accent-500/12 text-accent-300',
  outline: 'border-line-strong text-ink-muted',
};

/** Small non-risk label (e.g. "Recommended", "Fastest", "Demo"). Risk levels use RiskBadge. */
export function Badge({
  tone = 'neutral',
  icon,
  children,
  className,
}: {
  tone?: BadgeTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={clsx(
        'inline-flex h-5 flex-none items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium leading-none',
        TONE[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}
