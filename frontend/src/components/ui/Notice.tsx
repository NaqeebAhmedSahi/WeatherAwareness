import clsx from 'clsx';
import type { ReactNode } from 'react';

export type NoticeTone = 'info' | 'warning' | 'danger' | 'demo';

const TONE: Record<NoticeTone, { box: string; icon: string }> = {
  info: { box: 'border-line-strong bg-surface-850', icon: 'text-ink-muted' },
  warning: { box: 'border-accent-500/30 bg-accent-500/[0.07]', icon: 'text-accent-400' },
  danger: { box: 'border-risk-severe/40 bg-risk-severe/[0.08]', icon: 'text-risk-severe' },
  // Dashed outline = "synthetic": the storm demo must never be mistaken for a real forecast.
  demo: { box: 'border-dashed border-ink-faint/70 bg-surface-850', icon: 'text-ink' },
};

interface NoticeProps {
  tone?: NoticeTone;
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  role?: 'status' | 'alert';
  className?: string;
}

/** Inline banner for warnings, errors and the storm-demo disclosure. */
export function Notice({ tone = 'info', icon, title, children, action, role, className }: NoticeProps) {
  const t = TONE[tone];
  return (
    <div role={role} className={clsx('flex gap-3 rounded-xl border px-3.5 py-3', t.box, className)}>
      {icon && <span className={clsx('mt-px flex-none [&>svg]:size-4', t.icon)}>{icon}</span>}
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-snug text-ink">{title}</p>
        {children && <div className="mt-1 text-[12px] leading-relaxed text-ink-muted">{children}</div>}
        {action && <div className="mt-2.5">{action}</div>}
      </div>
    </div>
  );
}
