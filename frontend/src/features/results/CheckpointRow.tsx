import clsx from 'clsx';
import { BedDouble, ChevronDown, Coffee, Droplets, Snowflake, Wind } from 'lucide-react';
import { memo } from 'react';
import type { ReactNode } from 'react';
import { RiskBadge } from '../../components/ui/RiskBadge';
import { riskSwatchStyle, riskText } from '../../components/ui/riskStyle';
import { formatDayTime, formatTempF, formatTime, localZoneAbbr } from '../../lib/format';
import { LOAD_RULE_SHORT, RISK_LABEL } from '../../lib/risk';
import type { Checkpoint, RestStop, RiskLevel } from '../../types/api';
import { REST_LABEL, formatMileMarker } from './routeModel';

/** Shared grid: mile marker · timeline rail · content · badge. */
const ROW_GRID = 'grid grid-cols-[46px_14px_minmax(0,1fr)_auto] items-start gap-x-2.5';

interface CheckpointRowProps {
  checkpoint: Checkpoint;
  routeId: string;
  active: boolean;
  expanded: boolean;
  onActivate: (index: number) => void;
  onToggle: (index: number) => void;
}

export const CheckpointRow = memo(function CheckpointRow({
  checkpoint: cp,
  routeId,
  active,
  expanded,
  onActivate,
  onToggle,
}: CheckpointRowProps) {
  const detailsId = `cp-${routeId}-${cp.index}-details`;
  const w = cp.weather;
  const r = cp.risk;

  return (
    <li data-cp-index={cp.index} className="relative">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => {
          onActivate(cp.index);
          onToggle(cp.index);
        }}
        onMouseEnter={() => onActivate(cp.index)}
        onFocus={() => onActivate(cp.index)}
        className={clsx(
          ROW_GRID,
          'relative w-full rounded-lg py-2 pl-1 pr-2 text-left transition-colors duration-200',
          active ? 'bg-surface-700/80' : 'hover:bg-surface-800',
        )}
      >
        {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent-500" />}
        <span className="tabular row-span-2 pt-px text-right font-mono text-[12px] text-ink-muted">
          <span className="sr-only">Mile </span>
          {formatMileMarker(cp.mile)}
        </span>
        <span aria-hidden className="relative z-10 row-span-2 flex h-[18px] items-center justify-center">
          <span className="size-2.5 rounded-full ring-[3px] ring-surface-900" style={riskSwatchStyle(r.level)} />
        </span>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="tabular flex-none text-[13px] font-medium text-ink">{formatDayTime(cp.eta)}</span>
          <span className="truncate text-[12.5px] text-ink-muted">{w.summary}</span>
          {w.temperature_f != null && (
            <span className="-ml-1 flex-none text-[12.5px] text-ink-faint">· {formatTempF(w.temperature_f)}</span>
          )}
        </span>
        <span className="flex items-center gap-1 pt-px">
          <RiskBadge level={r.level} />
          <ChevronDown
            aria-hidden
            className={clsx('size-3.5 text-ink-faint transition-transform duration-150', expanded && 'rotate-180')}
          />
        </span>
        <span className="tabular col-span-2 col-start-3 mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-ink-faint">
          <Metric icon={<Wind />} label="Wind" level={r.wind_level_with_load}>
            {Math.round(w.wind_mph)} mph
            {w.gust_mph != null && <span className="text-ink-faint"> · gust {Math.round(w.gust_mph)}</span>}
          </Metric>
          <Metric icon={<Droplets />} label="Rain" level={r.rain_level}>
            {w.rain_in_hr.toFixed(2)} in/hr
          </Metric>
          <Metric icon={<Snowflake />} label="Snow" level={r.snow_level}>
            {w.snow_in_hr.toFixed(2)} in/hr
          </Metric>
        </span>
      </button>

      <div id={detailsId} hidden={!expanded} className="pb-2 pl-[84px] pr-2">
        {expanded && <CheckpointDetails checkpoint={cp} />}
      </div>
    </li>
  );
});

/** A weather value; tinted with its risk colour when that condition is above Low. */
function Metric({
  icon,
  label,
  level,
  children,
}: {
  icon: ReactNode;
  label: string;
  level?: RiskLevel;
  children: ReactNode;
}) {
  const elevated = level != null && level !== 'low';
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap [&>svg]:size-3 [&>svg]:flex-none"
      style={elevated ? { color: riskText(level) } : undefined}
    >
      {icon}
      <span className="sr-only">{label} </span>
      <span className={elevated ? undefined : 'text-ink-muted'}>{children}</span>
    </span>
  );
}

function CheckpointDetails({ checkpoint: cp }: { checkpoint: Checkpoint }) {
  const r = cp.risk;
  const zone = localZoneAbbr(cp.eta);
  return (
    <div className="rounded-lg border border-line bg-surface-850 px-3 py-2.5 text-[12px]">
      <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-faint">
        Why {RISK_LABEL[r.level]}
      </p>
      <ul className="mt-1.5 space-y-1">
        {r.drivers.map((d) => (
          <li key={d} className="flex gap-2 leading-snug text-ink">
            <span aria-hidden className="mt-[7px] size-1 flex-none rounded-full bg-ink-faint" />
            {d}
          </li>
        ))}
      </ul>
      <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-line pt-2.5">
        {(
          [
            ['Wind', r.wind_level_with_load],
            ['Rain', r.rain_level],
            ['Snow', r.snow_level],
          ] as const
        ).map(([label, level]) => (
          <div key={label} className="min-w-0">
            <p className="mb-1 text-[11px] text-ink-faint">{label === 'Wind' && r.load_rule ? 'Wind (load)' : label}</p>
            <RiskBadge level={level} />
          </div>
        ))}
      </div>
      <dl className="mt-2.5 grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-1.5 border-t border-line pt-2.5 text-ink-muted">
        {r.load_rule && (
          <>
            <dt className="text-ink-faint">Load rule</dt>
            <dd className="text-ink">{LOAD_RULE_SHORT[r.load_rule]}</dd>
          </>
        )}
        <dt className="text-ink-faint">Forecast hour</dt>
        <dd className="tabular">
          {formatDayTime(cp.forecast_time)} {zone}
          <span className="text-ink-faint"> (ETA {formatTime(cp.eta)})</span>
        </dd>
        <dt className="text-ink-faint">Position</dt>
        <dd className="tabular font-mono text-[11px]">
          {cp.lat.toFixed(4)}, {cp.lng.toFixed(4)}
        </dd>
      </dl>
    </div>
  );
}

/** HOS rest stop, interleaved by mile between checkpoints. */
export const RestStopRow = memo(function RestStopRow({ stop }: { stop: RestStop }) {
  const Icon = stop.kind === 'rest_10h' ? BedDouble : Coffee;
  const window =
    stop.kind === 'rest_10h'
      ? `${formatDayTime(stop.start_time)} – ${formatDayTime(stop.end_time)}`
      : `${formatDayTime(stop.start_time)} – ${formatTime(stop.end_time)}`;
  return (
    <li className={clsx(ROW_GRID, 'py-1.5 pl-1 pr-2')}>
      <span className="tabular pt-0.5 text-right font-mono text-[12px] text-ink-faint">
        <span className="sr-only">Mile </span>
        {formatMileMarker(stop.mile)}
      </span>
      <span aria-hidden className="relative z-10 flex h-[22px] items-center justify-center">
        <span className="grid size-[18px] place-items-center rounded-md border border-line-strong bg-surface-800 ring-[3px] ring-surface-900">
          <Icon className="size-3 text-ink-muted" />
        </span>
      </span>
      <span className="col-span-2 flex min-h-[22px] items-center justify-between gap-2 rounded-md border border-dashed border-line-strong px-2.5 py-1">
        <span className="text-[12.5px] font-medium text-ink">{REST_LABEL[stop.kind]}</span>
        <span className="tabular text-[11.5px] text-ink-muted">{window}</span>
      </span>
    </li>
  );
});
