/**
 * Checkpoint details. Desktop/tablet: one MapLibre popup, re-pointed at whichever checkpoint is
 * active. Phones: a card docked at the bottom of the visible map, just above the trip sheet (a
 * 300 px popup can't fit beside a point on a 390 px map), with the checkpoint eased into the
 * strip above it.
 * Opened by a map click or by the side panel (`source: 'list'`, then we also ease it into view
 * if it is hidden). Below lg, a map click also drops the trip sheet to peek height so the map
 * has room for the card and the point, and closing the details puts the sheet back.
 */
import clsx from 'clsx';
import { CalendarClock, CloudRain, Gauge, Snowflake, Thermometer, Wind, X } from 'lucide-react';
import { Popup } from 'maplibre-gl';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { RiskBadge } from '../../components/ui/RiskBadge';
import { riskText } from '../../components/ui/riskStyle';
import { formatDayTime, formatInHr, formatMph, formatTempF, localZoneAbbr } from '../../lib/format';
import { LOAD_RULE_SHORT, RISK_SCORE } from '../../lib/risk';
import { selectSheetCover, useSheetStore } from '../../store/useSheetStore';
import { FORECAST_MAX_HOUR, useTripStore } from '../../store/useTripStore';
import type { Checkpoint, RiskLevel, Route } from '../../types/api';
import { forecastOriginMs, formatHourOffset, hourOfTime } from '../forecast/forecastTime';
import { prefersReducedMotion, useCompactLayout, useMapApi } from './MapContext';
import { useSheetRoom } from './useSheetRoom';

const closeActive = () => {
  const s = useTripStore.getState();
  if (s.activeCheckpoint) s.setActiveCheckpoint(null);
};

export function CheckpointPopup() {
  const { map, getInsets } = useMapApi();
  const compact = useCompactLayout();
  const result = useTripStore((s) => s.result);
  const active = useTripStore((s) => s.activeCheckpoint);
  const heatmapStart = useTripStore((s) => s.heatmap?.start_time ?? null);
  const sheetCover = useSheetStore(selectSheetCover);
  const sheetRef = useRef<HTMLElement>(null);
  const silentClose = useRef(false);
  const [content] = useState(() => document.createElement('div'));
  const [popup] = useState(
    () =>
      new Popup({
        className: 'wx-popup',
        closeButton: true,
        closeOnClick: false,
        focusAfterOpen: false,
        maxWidth: '320px',
        offset: 14,
      }),
  );

  const target = useMemo(() => {
    if (!result || !active) return null;
    const route = result.routes.find((r) => r.id === active.routeId);
    const cp = route?.checkpoints.find((c) => c.index === active.index);
    return route && cp ? { route, cp } : null;
  }, [result, active]);

  // Wire the popup once; closing it (✕ or Esc) clears the store — unless we removed it ourselves.
  useEffect(() => {
    popup.setDOMContent(content);
    const onClose = () => {
      if (!silentClose.current) closeActive();
    };
    popup.on('close', onClose);
    return () => {
      popup.off('close', onClose);
      silentClose.current = true;
      popup.remove();
      silentClose.current = false;
    };
  }, [popup, content]);

  // Esc closes whichever presentation is showing.
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeActive();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);

  // Trip sheet (below lg): a map pick lowers it to peek. Called before the easing effects so
  // they already see the sheet's new height.
  useSheetRoom(active, target != null);

  // Desktop: point the popup at the checkpoint.
  useEffect(() => {
    if (!target || compact) {
      silentClose.current = true;
      if (popup.isOpen()) popup.remove();
      silentClose.current = false;
      return;
    }
    const lngLat: [number, number] = [target.cp.lng, target.cp.lat];
    popup.setLngLat(lngLat);
    if (!popup.isOpen()) popup.addTo(map);
    if (active?.source !== 'list') return;
    // Ease only if the checkpoint is hidden behind an overlay or off-screen.
    const pad = getInsets();
    const p = map.project(lngLat);
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const visible = p.x > pad.left && p.x < w - pad.right && p.y > pad.top + 140 && p.y < h - pad.bottom;
    if (!visible) {
      map.easeTo({
        center: lngLat,
        // Centre it in the unobstructed area, a bit low so the popup above fits.
        offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2 + 90],
        duration: prefersReducedMotion() ? 0 : 650,
      });
    }
    // `active` identity changes per click, so this re-runs even for the same checkpoint.
  }, [map, popup, target, active, getInsets, compact]);

  // Phones: keep the checkpoint visible in the strip between the top controls and the card
  // (which sits on top of the trip sheet, counted at the height it is heading to).
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!compact || !target || !sheet) return;
    const lngLat: [number, number] = [target.cp.lng, target.cp.lat];
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const cover = selectSheetCover(useSheetStore.getState());
    const top = 52;
    const bottom = Math.max(top, h - cover - sheet.offsetHeight - 16);
    const p = map.project(lngLat);
    if (p.x > 24 && p.x < w - 24 && p.y > top + 8 && p.y < bottom - 8) return;
    map.easeTo({ center: lngLat, offset: [0, (top + bottom) / 2 - h / 2], duration: prefersReducedMotion() ? 0 : 500 });
  }, [map, target, active, compact, sheetCover]);

  if (!result || !target) return null;
  const originMs = forecastOriginMs(result.trip.departure_time, heatmapStart);
  if (compact) {
    return (
      <section
        ref={sheetRef}
        aria-label={`${target.route.name} checkpoint details`}
        className="pointer-events-auto absolute inset-x-2 bottom-[calc(var(--wx-sheet-cover,0px)+0.5rem)] z-20 max-h-[calc(100%-64px-var(--wx-sheet-cover,0px))] overflow-y-auto overscroll-contain rounded-panel border border-line-strong bg-surface-900/97 shadow-panel backdrop-blur-md"
      >
        <button
          type="button"
          onClick={closeActive}
          aria-label="Close checkpoint details"
          className="absolute right-2 top-2 grid size-8 place-items-center rounded-md text-ink-muted hover:bg-surface-800 hover:text-ink"
        >
          <X aria-hidden className="size-4" />
        </button>
        <CheckpointCard route={target.route} cp={target.cp} originMs={originMs} layout="sheet" />
      </section>
    );
  }
  return createPortal(<CheckpointCard route={target.route} cp={target.cp} originMs={originMs} layout="popup" />, content);
}

function Metric({
  icon,
  label,
  value,
  level,
  detail,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  level?: RiskLevel;
  detail?: string;
}) {
  const elevated = level && RISK_SCORE[level] > 0;
  return (
    <div className="flex items-center gap-2 py-1">
      <span aria-hidden className="text-ink-faint">
        {icon}
      </span>
      <span className="w-10 text-ink-muted">{label}</span>
      <span className="tabular font-medium text-ink" style={elevated ? { color: riskText(level) } : undefined}>
        {value}
      </span>
      {detail && <span className="tabular text-ink-faint">{detail}</span>}
    </div>
  );
}

function CheckpointCard({
  route,
  cp,
  originMs,
  layout,
}: {
  route: Route;
  cp: Checkpoint;
  originMs: number;
  layout: 'popup' | 'sheet';
}) {
  const { weather: w, risk } = cp;
  const zone = localZoneAbbr(cp.eta);
  const forecastHour = Math.round(hourOfTime(originMs, cp.forecast_time));
  const canJump = forecastHour >= 0 && forecastHour <= FORECAST_MAX_HOUR;
  const isLast = cp.index === route.checkpoints.length - 1;

  return (
    <div className={clsx('text-[12px] leading-snug text-ink', layout === 'popup' ? 'w-[min(300px,calc(100vw-48px))]' : 'w-full')}>
      <header className="flex items-start gap-2 border-b border-line px-3.5 pb-2.5 pt-3 pr-9">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">
            {route.name} · {cp.index === 0 ? 'Origin' : isLast ? 'Destination' : `Checkpoint ${cp.index}`}
          </p>
          <p className="tabular mt-0.5 text-[14px] font-semibold">Mile {cp.mile.toFixed(0)}</p>
          <p className="tabular text-[12px] text-ink-muted">
            ETA {formatDayTime(cp.eta)}
            {zone && ` ${zone}`}
          </p>
        </div>
        <RiskBadge level={risk.level} size="md" />
      </header>

      <div className={clsx('px-3.5 py-2', layout === 'sheet' && 'grid grid-cols-2 gap-x-3 [&>*:first-child]:col-span-2 [&>*:nth-child(2)]:col-span-2 [&>*:last-child]:col-span-2')}>
        <p className="mb-1 flex items-center gap-1.5 text-[11px] text-ink-faint">
          <CalendarClock aria-hidden className="size-3.5" />
          Forecast for {formatDayTime(cp.forecast_time)} ({canJump ? formatHourOffset(forecastHour) : 'nearest hour'})
        </p>
        <Metric
          icon={<Wind className="size-3.5" />}
          label="Wind"
          value={formatMph(w.wind_mph)}
          level={risk.wind_level_with_load}
          detail={w.gust_mph != null ? `gusts ${formatMph(w.gust_mph)}` : undefined}
        />
        <Metric icon={<CloudRain className="size-3.5" />} label="Rain" value={formatInHr(w.rain_in_hr)} level={risk.rain_level} />
        <Metric icon={<Snowflake className="size-3.5" />} label="Snow" value={formatInHr(w.snow_in_hr)} level={risk.snow_level} />
        <Metric icon={<Thermometer className="size-3.5" />} label="Temp" value={formatTempF(w.temperature_f)} detail={w.summary} />
      </div>

      <div className="border-t border-line px-3.5 py-2.5">
        <ul className="space-y-1">
          {risk.drivers.map((d) => (
            <li key={d} className="flex gap-1.5 text-ink-muted">
              <span aria-hidden className="mt-[5px] size-1 flex-none rounded-full bg-ink-faint" />
              <span>{d}</span>
            </li>
          ))}
        </ul>
        {risk.load_rule && (
          <p className="mt-2 flex items-center gap-1.5 rounded-md border border-line bg-surface-800 px-2 py-1 text-[11px] text-ink-muted">
            <Gauge aria-hidden className="size-3.5 flex-none text-accent-400" />
            Load rule: {LOAD_RULE_SHORT[risk.load_rule]}
          </p>
        )}
        {canJump && (
          <button
            type="button"
            onClick={() => useTripStore.getState().setForecastHour(forecastHour)}
            className={clsx(
              'mt-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium text-accent-400',
              'hover:text-accent-300',
            )}
          >
            Show forecast map at {formatHourOffset(forecastHour)} →
          </button>
        )}
      </div>
    </div>
  );
}
