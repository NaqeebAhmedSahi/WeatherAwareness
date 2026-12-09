import clsx from 'clsx';
import { BedDouble, Coffee } from 'lucide-react';
import { memo, useMemo } from 'react';
import { riskSwatchStyle } from '../../components/ui/riskStyle';
import { RISK_LABEL } from '../../lib/risk';
import type { Checkpoint, RestStop } from '../../types/api';
import { REST_LABEL, buildRibbonSegments, formatMileMarker } from './routeModel';

/** Interior tick positions (miles) for the large ribbon's axis. */
function mileTicks(distanceMi: number): number[] {
  const step = distanceMi > 300 ? 100 : 50;
  const ticks: number[] = [];
  for (let mi = step; mi < distanceMi - step / 3; mi += step) ticks.push(mi);
  return ticks;
}

interface RiskRibbonProps {
  checkpoints: readonly Checkpoint[];
  distanceMi: number;
  /** Accessible summary, e.g. "Risk along Route A: 370 mi Low, 75 mi No Travel". */
  label: string;
  size?: 'sm' | 'lg';
  /** Large ribbons can mark HOS stops and show a mile axis. */
  restStops?: readonly RestStop[];
  className?: string;
}

/**
 * The route as a strip of road: each run of same-risk checkpoints is a segment whose width is
 * proportional to the miles it covers. Rendered with spans so it can live inside a button.
 */
export const RiskRibbon = memo(function RiskRibbon({
  checkpoints,
  distanceMi,
  label,
  size = 'sm',
  restStops = [],
  className,
}: RiskRibbonProps) {
  const segments = useMemo(() => buildRibbonSegments(checkpoints, distanceMi), [checkpoints, distanceMi]);
  const large = size === 'lg';

  return (
    <span className={clsx('block', className)}>
      <span
        role="img"
        aria-label={label}
        className={clsx(
          'flex w-full gap-px overflow-hidden rounded-full bg-surface-950',
          large ? 'h-2.5' : 'h-2',
        )}
      >
        {segments.map((s) => (
          <span
            key={`${s.fromIndex}-${s.level}`}
            data-level={s.level}
            data-pct={s.pct.toFixed(2)}
            title={`Mile ${formatMileMarker(s.startMi)}–${formatMileMarker(s.endMi)} · ${RISK_LABEL[s.level]}`}
            className="h-full min-w-[3px]"
            style={{ flex: `${Math.max(s.endMi - s.startMi, 0.0001)} 1 0px`, ...riskSwatchStyle(s.level) }}
          />
        ))}
      </span>

      {large && (
        <span className="relative mt-1 flex h-5 items-end justify-between font-mono text-[10.5px] text-ink-faint tabular">
          {/* odometer ticks every 100 mi (50 mi on short trips) */}
          <span aria-hidden className="absolute inset-x-0 top-0 h-1">
            {mileTicks(distanceMi).map((mi) => (
              <span
                key={mi}
                className="absolute top-0 h-1 w-px bg-line-strong"
                style={{ left: `${(mi / distanceMi) * 100}%` }}
              />
            ))}
          </span>
          <span>0 mi</span>
          {restStops.map((stop) => {
            const Icon = stop.kind === 'rest_10h' ? BedDouble : Coffee;
            return (
              <span
                key={`${stop.kind}-${stop.mile}`}
                title={`${REST_LABEL[stop.kind]} at mile ${formatMileMarker(stop.mile)}`}
                className="absolute bottom-0 flex -translate-x-1/2 flex-col items-center"
                style={{ left: `${Math.min(100, (stop.mile / distanceMi) * 100)}%` }}
              >
                <Icon aria-hidden className="size-3.5 text-ink-muted" />
                <span className="sr-only">
                  {REST_LABEL[stop.kind]} at mile {formatMileMarker(stop.mile)}
                </span>
              </span>
            );
          })}
          <span>{Math.round(distanceMi).toLocaleString()} mi</span>
        </span>
      )}
    </span>
  );
});
