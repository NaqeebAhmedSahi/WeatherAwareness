import clsx from 'clsx';
import { RISK_LABEL } from '../../lib/risk';
import type { RiskLevel } from '../../types/api';
import { riskSwatchStyle, riskTintStyle } from './riskStyle';

interface RiskBadgeProps {
  level: RiskLevel;
  size?: 'sm' | 'md';
  /** Optional prefix, e.g. "Max" → "Max · Severe". */
  prefix?: string;
  className?: string;
}

/** Colour dot + label on a tinted background; No Travel also carries a diagonal hatch. */
export function RiskBadge({ level, size = 'sm', prefix, className }: RiskBadgeProps) {
  return (
    <span
      className={clsx(
        'inline-flex flex-none items-center whitespace-nowrap rounded-full border font-medium leading-none',
        size === 'sm' ? 'h-5 gap-1.5 px-2 text-[11px]' : 'h-6 gap-2 px-2.5 text-[12px]',
        className,
      )}
      style={riskTintStyle(level)}
    >
      <span aria-hidden className="size-1.5 flex-none rounded-full" style={riskSwatchStyle(level)} />
      {prefix && <span className="text-ink-muted">{prefix}</span>}
      {RISK_LABEL[level]}
    </span>
  );
}

/** Small square swatch for legends and table headers. */
export function RiskSwatch({ level, className }: { level: RiskLevel; className?: string }) {
  return (
    <span
      aria-hidden
      className={clsx('inline-block size-2.5 flex-none rounded-[3px]', className)}
      style={riskSwatchStyle(level)}
    />
  );
}
