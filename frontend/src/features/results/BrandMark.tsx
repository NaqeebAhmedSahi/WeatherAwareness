import { RISK_COLOR } from '../../lib/risk';

/** A road bending through three checkpoints, coloured low → moderate → severe. */
export function BrandMark({ className }: { className?: string }) {
  const road = 'M7 26.5 C 11 20, 19.5 21, 19.5 15.5 S 24 8.5, 25.5 5.5';
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden focusable="false">
      <rect x="0.5" y="0.5" width="31" height="31" rx="8" className="fill-surface-850 stroke-line" />
      <path d={road} fill="none" strokeLinecap="round" strokeWidth="5.5" className="stroke-line-strong" />
      <path d={road} fill="none" strokeLinecap="round" strokeWidth="0.9" strokeDasharray="1.6 2.2" className="stroke-ink-muted" />
      <circle cx="7.4" cy="26" r="2.6" fill={RISK_COLOR.low} className="stroke-surface-800" strokeWidth="1.4" />
      <circle cx="19.5" cy="15.5" r="2.6" fill={RISK_COLOR.moderate} className="stroke-surface-800" strokeWidth="1.4" />
      <circle cx="25.2" cy="6" r="2.6" fill={RISK_COLOR.severe} className="stroke-surface-800" strokeWidth="1.4" />
    </svg>
  );
}
