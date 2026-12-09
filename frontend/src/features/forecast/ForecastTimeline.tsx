/**
 * 0–48 h forecast timeline overlaid at the bottom of the map: scrub/play the heatmap and truck
 * marker, pick the heatmap metric, and see the selected route's trip on the same time axis
 * (risk the truck meets hour by hour, rest stops, arrival, storm peak).
 */
import clsx from 'clsx';
import { ChevronDown, CloudSnow, Eye, EyeOff, Flag, Pause, Play, RotateCcw } from 'lucide-react';
import './forecast.css';
import { memo, useEffect, useId, useMemo } from 'react';
import type { KeyboardEvent } from 'react';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import type { SegmentOption } from '../../components/ui/SegmentedControl';
import { riskSwatchStyle } from '../../components/ui/riskStyle';
import { formatDayTime, formatTime } from '../../lib/format';
import { RISK_LABEL } from '../../lib/risk';
import { FORECAST_MAX_HOUR, selectSelectedRoute, useTripStore } from '../../store/useTripStore';
import type { HeatmapMetric } from '../../store/useTripStore';
import type { AnalyzeResponse, Route } from '../../types/api';
import { riskOverTime, truckStateAt } from '../map/truck';
import {
  forecastLabel,
  forecastOriginMs,
  forecastValueText,
  formatHourOffset,
  hourOfTime,
  timeAtHour,
} from './forecastTime';

/** One forecast hour per tick while playing (≈ 20 s for the full 48 h). */
export const PLAY_INTERVAL_MS = 400;
const TICKS = [0, 6, 12, 18, 24, 30, 36, 42, 48];

const METRIC_NAME: Record<HeatmapMetric, string> = { risk: 'Risk', wind: 'Wind', rain: 'Rain', snow: 'Snow' };
const METRIC_OPTIONS: SegmentOption<HeatmapMetric>[] = [
  { value: 'risk', label: 'Risk', ariaLabel: 'Risk score' },
  { value: 'wind', label: 'Wind' },
  { value: 'rain', label: 'Rain' },
  { value: 'snow', label: 'Snow' },
];

const pct = (hour: number) => `${(Math.max(0, Math.min(FORECAST_MAX_HOUR, hour)) / FORECAST_MAX_HOUR) * 100}%`;

export function ForecastTimeline() {
  const result = useTripStore((s) => s.result);
  if (!result) return null;
  return <TimelinePanel result={result} />;
}

function TimelinePanel({ result }: { result: AnalyzeResponse }) {
  // Only this component, the label and the status line re-render per forecast hour; the controls
  // and the track decorations are memoised so a slider step stays a handful of DOM updates.
  const hour = useTripStore((s) => s.forecastHour);
  const isPlaying = useTripStore((s) => s.isPlaying);
  const heatmapStatus = useTripStore((s) => s.heatmapStatus);
  const heatmapStart = useTripStore((s) => s.heatmap?.start_time ?? null);
  const route = useTripStore(selectSelectedRoute);
  const { setForecastHour, setPlaying } = useTripStore.getState();
  const originMs = forecastOriginMs(result.trip.departure_time, heatmapStart);
  const sliderId = useId();
  const descId = useId();

  // Playback: advance one hour per tick, stop at +48 h.
  useEffect(() => {
    if (!isPlaying) return;
    const s = useTripStore.getState();
    if (s.forecastHour >= FORECAST_MAX_HOUR) s.setForecastHour(0);
    const id = window.setInterval(() => {
      const st = useTripStore.getState();
      const next = st.forecastHour + 1;
      st.setForecastHour(next);
      if (next >= FORECAST_MAX_HOUR) st.setPlaying(false);
    }, PLAY_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [isPlaying]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === ' ') {
      e.preventDefault();
      setPlaying(!isPlaying);
    }
  };

  const markers = useMemo(() => (route ? routeMarkers(route, originMs, result) : null), [route, originMs, result]);

  return (
    <section
      aria-label="Forecast timeline"
      className="pointer-events-auto rounded-panel border border-line bg-surface-900/90 px-3 pb-2 pt-2.5 shadow-panel backdrop-blur-md sm:px-4"
    >
      <div className="flex items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => setPlaying(!isPlaying)}
          aria-label={isPlaying ? 'Pause forecast playback' : hour >= FORECAST_MAX_HOUR ? 'Replay forecast' : 'Play forecast'}
          className="grid size-8 flex-none place-items-center rounded-full bg-accent-500 text-on-accent shadow-[0_1px_0_0_rgb(255_255_255/0.25)_inset] transition-colors hover:bg-accent-hover active:bg-accent-600"
        >
          {isPlaying ? (
            <Pause aria-hidden className="size-3.5 fill-current" />
          ) : hour >= FORECAST_MAX_HOUR ? (
            <RotateCcw aria-hidden className="size-3.5" strokeWidth={2.5} />
          ) : (
            <Play aria-hidden className="ml-0.5 size-3.5 fill-current" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <label htmlFor={sliderId} className="tabular block truncate text-[13px] font-semibold text-ink">
            <span className="hidden sm:inline">{forecastLabel(originMs, hour)}</span>
            <span className="sm:hidden">
              {formatHourOffset(hour)} · {formatDayTime(new Date(timeAtHour(originMs, hour)).toISOString())}
            </span>
          </label>
          <StatusLine route={route} originMs={originMs} hour={hour} />
        </div>

        <HeatmapControls />
      </div>

      {/* Slider: custom track underneath a native range input (keyboard + a11y for free). */}
      <div className="relative mt-1.5 h-10">
        <div aria-hidden className="absolute inset-x-[9px] inset-y-0">
          {markers?.icons}
          <div className="absolute inset-x-0 top-[21px] h-1.5 overflow-hidden rounded-full bg-surface-700">
            <div className="absolute inset-y-0 left-0 bg-ink/15" style={{ width: pct(hour) }} />
            {markers?.spans}
            {heatmapStatus === 'loading' && <div className="wx-shimmer absolute inset-0" />}
          </div>
          {TICK_MARKS}
        </div>
        <input
          id={sliderId}
          type="range"
          min={0}
          max={FORECAST_MAX_HOUR}
          step={1}
          value={hour}
          onChange={(e) => {
            if (isPlaying) setPlaying(false);
            setForecastHour(Number(e.target.value));
          }}
          onKeyDown={onKeyDown}
          aria-valuetext={forecastValueText(originMs, hour)}
          aria-describedby={descId}
          className="wx-range absolute inset-0 h-full w-full"
        />
      </div>
      {TICK_LABELS}
      <p id={descId} className="sr-only">
        {markers?.description} Press Space to play or pause.
      </p>
    </section>
  );
}

/** Static tick marks and labels (hoisted elements: React skips them on every re-render). */
const TICK_MARKS = TICKS.map((t) => (
  <span key={t} className="absolute top-[30px] h-1.5 w-px -translate-x-1/2 bg-line-strong" style={{ left: pct(t) }} />
));

const TICK_LABELS = (
  <div aria-hidden className="tabular relative mx-[9px] h-3.5 text-[10px] text-ink-faint">
    {TICKS.map((t) => (
      <span
        key={t}
        className={clsx(
          'absolute top-0 -translate-x-1/2 whitespace-nowrap',
          t === 0 && 'translate-x-0',
          t === FORECAST_MAX_HOUR && '-translate-x-full',
          t % 12 !== 0 && 'max-sm:hidden',
        )}
        style={{ left: pct(t) }}
      >
        {t === 0 ? 'Depart' : `+${t}h`}
      </span>
    ))}
  </div>
);

/** Metric picker + heatmap on/off. Own subscriptions, so it doesn't re-render per forecast hour. */
const HeatmapControls = memo(function HeatmapControls() {
  const metric = useTripStore((s) => s.heatmapMetric);
  const heatmapVisible = useTripStore((s) => s.heatmapVisible);
  const heatmapStatus = useTripStore((s) => s.heatmapStatus);
  const { setHeatmapMetric, setHeatmapVisible } = useTripStore.getState();
  return (
    <>
      <SegmentedControl
        size="sm"
        options={METRIC_OPTIONS}
        value={metric}
        onChange={setHeatmapMetric}
        aria-label="Heatmap metric"
        disabled={heatmapStatus !== 'success'}
        className="flex-none max-sm:hidden"
      />
      {/* Phones: a native picker keeps the hour label readable on one row. */}
      <label className="relative flex-none sm:hidden">
        <span className="sr-only">Heatmap metric</span>
        <select
          value={metric}
          onChange={(e) => setHeatmapMetric(e.target.value as HeatmapMetric)}
          disabled={heatmapStatus !== 'success'}
          className="h-7 appearance-none rounded-lg border border-line bg-surface-950/70 pl-2 pr-6 text-[12px] font-medium text-ink disabled:opacity-50"
        >
          {METRIC_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {METRIC_NAME[o.value]}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-faint" />
      </label>
      <button
        type="button"
        onClick={() => setHeatmapVisible(!heatmapVisible)}
        aria-pressed={heatmapVisible}
        disabled={heatmapStatus !== 'success'}
        className={clsx(
          'inline-flex h-7 flex-none items-center gap-1.5 rounded-lg border px-2 text-[12px] font-medium transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-50',
          heatmapVisible ? 'border-line-strong bg-surface-700 text-ink' : 'border-line text-ink-muted hover:text-ink',
        )}
      >
        {heatmapVisible ? <Eye aria-hidden className="size-3.5" /> : <EyeOff aria-hidden className="size-3.5" />}
        <span className="hidden sm:inline">Heatmap</span>
        <span className="sr-only sm:hidden">Weather heatmap</span>
      </button>
    </>
  );
});

function StatusLine({ route, originMs, hour }: { route: Route | null; originMs: number; hour: number }) {
  const status = useTripStore((s) => s.heatmapStatus);
  const error = useTripStore((s) => s.heatmapError);
  const loadHeatmap = useTripStore((s) => s.loadHeatmap);

  if (status === 'error') {
    return (
      <p className="flex items-center gap-2 truncate text-[11.5px] text-risk-high" role="status">
        <span className="truncate">{error?.message ?? 'Forecast grid unavailable.'}</span>
        <button
          type="button"
          onClick={() => void loadHeatmap()}
          className="flex-none rounded px-1 font-medium text-accent-400 underline-offset-2 hover:underline"
        >
          Retry
        </button>
      </p>
    );
  }
  if (status === 'loading') {
    return (
      <p className="truncate text-[11.5px] text-ink-muted" role="status">
        Loading forecast grid…
      </p>
    );
  }
  if (!route) return <p className="h-4" />;

  const truck = truckStateAt(route, timeAtHour(originMs, hour));
  const cp = route.checkpoints.find((c) => truck.mile >= c.segment_start_mi && truck.mile <= c.segment_end_mi);
  const mile = Math.round(truck.mile);
  // [full text, phone text]
  let text: [string, string];
  if (truck.status === 'not_departed') text = [`${route.name} departs ${formatTime(route.departure_time)}`, ''];
  else if (truck.status === 'arrived') text = [`${route.name} arrived ${formatDayTime(route.arrival_time)}`, ''];
  else if (truck.status === 'resting') {
    const rest = truck.rest?.kind === 'rest_10h' ? '10-h rest' : '30-min break';
    text = [`${route.name} · ${rest} at mile ${mile}`, `${route.name} · ${rest}`];
  } else text = [`${route.name} · truck at mile ${mile} of ${Math.round(route.distance_mi)}`, `${route.name} · mile ${mile}/${Math.round(route.distance_mi)}`];

  return (
    <p className="flex items-center gap-1.5 truncate text-[11.5px] text-ink-muted">
      <span className={clsx('truncate', text[1] && 'max-sm:hidden')}>{text[0]}</span>
      {text[1] && <span className="truncate sm:hidden">{text[1]}</span>}
      {cp && truck.status !== 'not_departed' && truck.status !== 'arrived' && (
        <span className="inline-flex flex-none items-center gap-1">
          · <span aria-hidden className="size-2 rounded-full" style={riskSwatchStyle(cp.risk.level)} />
          {RISK_LABEL[cp.risk.level]}
          <span className="max-sm:hidden">here</span>
        </span>
      )}
    </p>
  );
}

/** Trip annotations on the time axis for the selected route. */
function routeMarkers(route: Route, originMs: number, result: AnalyzeResponse) {
  const arrival = hourOfTime(originMs, route.arrival_time);
  const spans = riskOverTime(route).map((s, i) => {
    const from = hourOfTime(originMs, s.from);
    const to = hourOfTime(originMs, s.to);
    if (to <= 0 || from >= FORECAST_MAX_HOUR) return null;
    return (
      <span
        key={i}
        className="absolute inset-y-0"
        title={RISK_LABEL[s.level]}
        style={{ left: pct(from), width: `calc(${pct(to)} - ${pct(from)})`, ...riskSwatchStyle(s.level) }}
      />
    );
  });
  const rests = route.rest_stops.map((r) => ({
    from: hourOfTime(originMs, r.start_time),
    to: hourOfTime(originMs, r.end_time),
    kind: r.kind,
  }));
  const peak = result.scenario ? hourOfTime(originMs, result.scenario.peak_time) : null;

  const icons = (
    <>
      {rests.map((r) =>
        r.from <= FORECAST_MAX_HOUR ? (
          <span
            key={r.from}
            className="absolute top-[8px] h-3 w-1 -translate-x-1/2 rounded-sm bg-sky-300/80 light:bg-sky-600/80"
            style={{ left: pct((r.from + r.to) / 2) }}
          />
        ) : null,
      )}
      {arrival <= FORECAST_MAX_HOUR && (
        <span className="absolute top-[3px] -translate-x-[2px] text-ink" style={{ left: pct(arrival) }}>
          <Flag className="size-3.5 fill-current" />
        </span>
      )}
      {peak != null && peak >= 0 && peak <= FORECAST_MAX_HOUR && (
        <span className="absolute top-[4px] -translate-x-1/2 text-fuchsia-300 light:text-fuchsia-600" style={{ left: pct(peak) }}>
          <CloudSnow className="size-3.5" />
        </span>
      )}
    </>
  );

  const parts = [`${route.name} trip shown on the track: coloured by the risk the truck meets.`];
  if (arrival <= FORECAST_MAX_HOUR) parts.push(`Arrives at ${formatHourOffset(arrival)}.`);
  for (const r of rests) if (r.from <= FORECAST_MAX_HOUR) parts.push(`Rest stop at ${formatHourOffset(r.from)}.`);
  if (peak != null && peak >= 0 && peak <= FORECAST_MAX_HOUR) parts.push(`Simulated storm peaks at ${formatHourOffset(peak)}.`);

  return { spans, icons, description: parts.join(' ') };
}
