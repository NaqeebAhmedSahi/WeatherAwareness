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
import { Spinner } from '../../components/ui/Spinner';
import { formatDayTime, formatTime } from '../../lib/format';
import { RISK_LABEL } from '../../lib/risk';
import { usePrefsStore } from '../../store/usePrefsStore';
import { FORECAST_MAX_HOUR, selectSelectedRoute, useTripStore } from '../../store/useTripStore';
import type { HeatmapMetric } from '../../store/useTripStore';
import type { AnalyzeResponse, Route } from '../../types/api';
import { checkpointAtMile, riskOverTime, truckStateAt } from '../map/truck';
import {
  forecastLabel,
  forecastOriginMs,
  forecastValueText,
  formatHourOffset,
  hourOfTime,
  keyTarget,
  timeAtHour,
} from './forecastTime';
import { PLAY_STEP_OPTIONS, playbackDelay, playbackFrames, playbackStart, playbackStep } from './playback';
import { stormsOf } from './stormEncounter';
import type { PlayMode } from './playback';

const TICKS = [0, 6, 12, 18, 24, 30, 36, 42, 48];

const METRIC_NAME: Record<HeatmapMetric, string> = { risk: 'Risk', wind: 'Wind', rain: 'Rain', snow: 'Snow' };
const METRIC_OPTIONS: SegmentOption<HeatmapMetric>[] = [
  { value: 'risk', label: 'Risk', ariaLabel: 'Risk score' },
  { value: 'wind', label: 'Wind' },
  { value: 'rain', label: 'Rain' },
  { value: 'snow', label: 'Snow' },
];

const MODE_OPTIONS: SegmentOption<PlayMode>[] = [
  { value: 'trip', label: 'Trip', ariaLabel: 'Selected route’s trip' },
  { value: 'forecast', label: '48\u00a0h', ariaLabel: 'Whole 48-hour forecast' },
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
  const onThisTrip = useTripStore((s) => s.hourRouteId === s.selectedRouteId);
  const mode = usePrefsStore((s) => s.playMode);
  const steps = usePrefsStore((s) => s.playSteps);
  const { setForecastHour, setPlaying } = useTripStore.getState();
  const originMs = forecastOriginMs(result.trip.departure_time, heatmapStart);
  const sliderId = useId();
  const descId = useId();

  // Playback walks a list of forecast hours (see playback.ts). In Trip mode, Play on a route other
  // than the one the hour was set on starts at its departure, and picking another route while
  // playing carries on along the new one (see selectRoute).
  const frames = useMemo(() => playbackFrames(mode, route, originMs, steps), [mode, route, originMs, steps]);
  useEffect(() => {
    if (!isPlaying) return;
    const st0 = useTripStore.getState();
    const playing = selectSelectedRoute(st0);
    const resume = mode === 'forecast' || st0.hourRouteId === st0.selectedRouteId;
    st0.setForecastHour(playbackStart(st0.forecastHour, frames, resume));
    const delay = (hour: number) => playbackDelay(mode, playing, originMs, hour, frames);
    let timer = 0;
    const tick = () => {
      const st = useTripStore.getState();
      const { next, done } = playbackStep(st.forecastHour, frames);
      st.setForecastHour(next);
      if (done) st.setPlaying(false);
      else timer = window.setTimeout(tick, delay(next));
    };
    timer = window.setTimeout(tick, delay(useTripStore.getState().forecastHour));
    return () => window.clearTimeout(timer);
  }, [isPlaying, frames, mode, originMs]);
  const finished = (mode === 'forecast' || onThisTrip) && hour >= frames[frames.length - 1];

  // The range input takes any value (trip steps can be minutes apart), so the keys move it on a
  // 15-minute grid here rather than the browser's own step.
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === ' ') {
      e.preventDefault();
      setPlaying(!isPlaying);
      return;
    }
    const target = keyTarget(e.key, hour, FORECAST_MAX_HOUR);
    if (target == null) return;
    e.preventDefault();
    if (isPlaying) setPlaying(false);
    setForecastHour(target);
  };

  const markers = useMemo(() => (route ? routeMarkers(route, originMs, result) : null), [route, originMs, result]);

  return (
    <section
      aria-label="Forecast timeline"
      className="@container pointer-events-auto rounded-panel border border-line bg-surface-900/90 px-3 pb-2 pt-2.5 shadow-panel backdrop-blur-md sm:px-4"
    >
      <div className="flex items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => setPlaying(!isPlaying)}
          aria-label={isPlaying ? 'Pause forecast playback' : finished ? 'Replay forecast' : 'Play forecast'}
          className="grid size-8 flex-none place-items-center rounded-full bg-accent-500 text-on-accent shadow-[0_1px_0_0_rgb(255_255_255/0.25)_inset] transition-colors hover:bg-accent-hover active:bg-accent-600"
        >
          {isPlaying ? (
            <Pause aria-hidden className="size-3.5 fill-current" />
          ) : finished ? (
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

        <PlaybackControls />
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
          step="any"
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
        {markers?.description} Press Space to play or pause{' '}
        {mode === 'trip' ? 'the selected route’s trip.' : 'the 48-hour forecast.'}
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

const selectClass =
  'h-7 appearance-none rounded-lg border border-line bg-surface-950/70 pl-2 pr-6 text-[12px] font-medium text-ink disabled:opacity-50';

/** Play mode (selected route's trip or the whole 48 h forecast) and, for a trip, its step count. */
const PlaybackControls = memo(function PlaybackControls() {
  const mode = usePrefsStore((s) => s.playMode);
  const steps = usePrefsStore((s) => s.playSteps);
  const { setPlayMode, setPlaySteps } = usePrefsStore.getState();
  const stepOptions = PLAY_STEP_OPTIONS.includes(steps as (typeof PLAY_STEP_OPTIONS)[number])
    ? PLAY_STEP_OPTIONS
    : [...PLAY_STEP_OPTIONS, steps].sort((a, b) => a - b);
  return (
    <>
      <SegmentedControl
        size="sm"
        options={MODE_OPTIONS}
        value={mode}
        onChange={setPlayMode}
        aria-label="Play"
        className="flex-none @max-3xl:hidden"
      />
      {mode === 'trip' && (
        <label className="relative flex-none @max-3xl:hidden" title="Equal slices of the route’s distance">
          <span className="sr-only">Trip steps</span>
          <select value={steps} onChange={(e) => setPlaySteps(Number(e.target.value))} className={selectClass}>
            {stepOptions.map((n) => (
              <option key={n} value={n}>
                {n} steps
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-faint" />
        </label>
      )}
      {/* Narrow timeline: one picker for both, so the hour label keeps its row. */}
      <label className="relative flex-none @3xl:hidden">
        <span className="sr-only">Play</span>
        <select
          value={mode === 'trip' ? String(steps) : 'forecast'}
          onChange={(e) => {
            if (e.target.value === 'forecast') setPlayMode('forecast');
            else {
              setPlayMode('trip');
              setPlaySteps(Number(e.target.value));
            }
          }}
          className={selectClass}
        >
          {stepOptions.map((n) => (
            <option key={n} value={n}>
              Trip · {n}
            </option>
          ))}
          <option value="forecast">48 h</option>
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-faint" />
      </label>
    </>
  );
});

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
        className="flex-none @max-3xl:hidden"
      />
      {/* Narrow timeline: a native picker keeps the hour label readable on one row. */}
      <label className="relative flex-none @3xl:hidden">
        <span className="sr-only">Heatmap metric</span>
        <select
          value={metric}
          onChange={(e) => setHeatmapMetric(e.target.value as HeatmapMetric)}
          disabled={heatmapStatus !== 'success'}
          className={selectClass}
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
        {heatmapStatus === 'loading' ? (
          <Spinner className="size-3.5 text-accent-400" />
        ) : heatmapVisible ? (
          <Eye aria-hidden className="size-3.5" />
        ) : (
          <EyeOff aria-hidden className="size-3.5" />
        )}
        <span className="hidden @3xl:inline">Heatmap</span>
        <span className="sr-only @3xl:hidden">Weather heatmap</span>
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
        Loading weather heatmap…
      </p>
    );
  }
  if (!route) return <p className="h-4" />;

  const truck = truckStateAt(route, timeAtHour(originMs, hour));
  const cp = checkpointAtMile(route, truck.mile);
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
  const peaks = stormsOf(result)
    .map((storm) => ({ hour: hourOfTime(originMs, storm.peak_time), routeId: storm.route_id ?? null }))
    .filter((p) => p.hour >= 0 && p.hour <= FORECAST_MAX_HOUR);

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
      {peaks.map((p) => (
        <span
          key={`${p.routeId ?? ''}${p.hour}`}
          className="absolute top-[4px] -translate-x-1/2 text-fuchsia-300 light:text-fuchsia-600"
          style={{ left: pct(p.hour) }}
          title={p.routeId ? `Simulated storm on Route ${p.routeId} peaks` : 'Simulated storm peaks'}
        >
          <CloudSnow className="size-3.5" />
        </span>
      ))}
    </>
  );

  const parts = [`${route.name} trip shown on the track: coloured by the risk the truck meets.`];
  if (arrival <= FORECAST_MAX_HOUR) parts.push(`Arrives at ${formatHourOffset(arrival)}.`);
  for (const r of rests) if (r.from <= FORECAST_MAX_HOUR) parts.push(`Rest stop at ${formatHourOffset(r.from)}.`);
  for (const p of peaks)
    parts.push(`Simulated storm${p.routeId ? ` on Route ${p.routeId}` : ''} peaks at ${formatHourOffset(p.hour)}.`);

  return { spans, icons, description: parts.join(' ') };
}
