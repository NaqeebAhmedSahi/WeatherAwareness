import clsx from 'clsx';
import { memo, useId } from 'react';
import { Badge } from '../../components/ui/Badge';
import { RiskBadge } from '../../components/ui/RiskBadge';
import { riskTintStyle } from '../../components/ui/riskStyle';
import { formatDayTime, formatDuration, formatDurationDelta, formatMiles } from '../../lib/format';
import { RISK_LABEL } from '../../lib/risk';
import type { RiskLevel, Route } from '../../types/api';
import { RiskRibbon } from './RiskRibbon';
import { describeMilesByLevel, restMinutes } from './routeModel';
import { ViaRefs } from './ViaRefs';

const CHIP_LEVELS: readonly RiskLevel[] = ['no_travel', 'severe', 'high'];

interface RouteCardProps {
  route: Route;
  position: number;
  selected: boolean;
  /** Hovered on the map (or here). */
  hovered: boolean;
  isFastest: boolean;
  /** Total-time difference vs the recommended route (minutes); null for the recommended one. */
  deltaVsRecommended: number | null;
  recommendedName: string;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}

export const RouteCard = memo(function RouteCard({
  route,
  position,
  selected,
  hovered,
  isFastest,
  deltaVsRecommended,
  recommendedName,
  onSelect,
  onHover,
}: RouteCardProps) {
  const rest = restMinutes(route);
  const miles = route.risk_summary.miles_by_level;
  const chips = CHIP_LEVELS.filter((l) => miles[l] > 0);
  const detailsId = useId();
  const name = [
    route.name,
    route.via && `via ${route.via}`,
    `rank ${position}`,
    route.is_recommended && 'recommended',
    isFastest && 'fastest',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={name}
      aria-describedby={detailsId}
      onClick={() => onSelect(route.id)}
      onMouseEnter={() => onHover(route.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(route.id)}
      onBlur={() => onHover(null)}
      className={clsx(
        'block w-full rounded-xl border px-3.5 py-3 text-left transition-[background-color,border-color,box-shadow] duration-200 ease-out',
        selected
          ? 'border-accent-500/70 bg-surface-800 shadow-[0_0_0_3px_rgb(245_165_36/0.12)]'
          : hovered
            ? 'border-line-strong bg-surface-800/70'
            : 'border-line bg-surface-850 hover:border-line-strong hover:bg-surface-800/70',
      )}
    >
      <span className="flex items-center gap-2">
        <span
          className={clsx(
            'tabular grid size-5 flex-none place-items-center rounded-md font-mono text-[11px] font-medium',
            selected ? 'bg-accent-500 text-on-accent' : 'bg-surface-700 text-ink-muted',
          )}
        >
          {position}
        </span>
        <span className="text-[14px] font-semibold text-ink">{route.name}</span>
        <ViaRefs via={route.via} className="overflow-hidden" />
        <span className="ml-auto flex flex-none items-center gap-1">
          {route.is_recommended && <Badge tone="accent">Recommended</Badge>}
          {isFastest && <Badge>Fastest</Badge>}
          {deltaVsRecommended != null && (
            <Badge tone="outline" className="tabular">
              <span title={`Total time compared with ${recommendedName}`}>
                {formatDurationDelta(deltaVsRecommended)}
                <span className="text-ink-faint"> vs {recommendedName.replace(/^Route /, '')}</span>
              </span>
            </Badge>
          )}
        </span>
      </span>

      <span id={detailsId} className="block">
        <span className="tabular mt-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[12.5px] text-ink-muted">
          <span className="text-ink">{formatMiles(route.distance_mi)}</span>
          <span>
            <span className="text-ink">{formatDuration(route.total_duration_min)}</span>
            {rest > 0 && (
              <span className="text-ink-faint">
                {' '}
                ({formatDuration(route.drive_duration_min)} + {formatDuration(rest)} rest)
              </span>
            )}
          </span>
          <span>arr. {formatDayTime(route.arrival_time)}</span>
        </span>

        <RiskRibbon
          className="mt-2.5"
          checkpoints={route.checkpoints}
          distanceMi={route.distance_mi}
          label={`Risk along ${route.name}: ${describeMilesByLevel(miles)}`}
        />

        <span className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {chips.length > 0 ? (
            chips.map((level) => (
              <span
                key={level}
                className="tabular inline-flex h-5 items-center rounded-md border px-1.5 text-[11px] font-medium"
                style={riskTintStyle(level)}
              >
                {formatMiles(miles[level], miles[level] < 10 ? 1 : 0)} {RISK_LABEL[level]}
              </span>
            ))
          ) : (
            <span className="text-[11.5px] text-ink-faint">No High, Severe or No Travel miles</span>
          )}
          <span className="ml-auto flex items-center gap-2">
            <span className="tabular text-[11.5px] text-ink-faint">
              avg <span className="font-mono text-ink-muted">{route.risk_summary.average_risk.toFixed(2)}</span>
            </span>
            <RiskBadge level={route.risk_summary.max_level} prefix="Max" />
          </span>
        </span>
      </span>
    </button>
  );
});
