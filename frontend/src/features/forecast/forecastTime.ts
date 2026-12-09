/**
 * Forecast-hour clock shared by the slider, heatmap, truck marker and storm overlay.
 * Hour 0 = departure floored to the hour (the heatmap's `start_time`); hour k = hour 0 + k h.
 */
import { formatDayTime, formatTime, localZoneAbbr } from '../../lib/format';

export const HOUR_MS = 3_600_000;

/** Epoch ms of forecast hour 0. Prefers the heatmap's own start so all layers agree. */
export function forecastOriginMs(departureIso: string, heatmapStartIso?: string | null): number {
  if (heatmapStartIso) return Date.parse(heatmapStartIso);
  const t = Date.parse(departureIso);
  return Math.floor(t / HOUR_MS) * HOUR_MS;
}

export const timeAtHour = (originMs: number, hour: number): number => originMs + hour * HOUR_MS;

/** Fractional forecast hour of a timestamp (may be < 0 or > 48). */
export const hourOfTime = (originMs: number, iso: string | number): number =>
  ((typeof iso === 'number' ? iso : Date.parse(iso)) - originMs) / HOUR_MS;

/** "+6 h" (or "+0 h"). */
export const formatHourOffset = (hour: number): string => `+${Math.round(hour)} h`;

const spokenFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' });

/** Visible slider label, e.g. "Departure +6 h · Wed 3:00 PM MST". */
export function forecastLabel(originMs: number, hour: number): string {
  const iso = new Date(timeAtHour(originMs, hour)).toISOString();
  const zone = localZoneAbbr(iso);
  const when = `${formatDayTime(iso)}${zone ? ` ${zone}` : ''}`;
  return hour === 0 ? `Departure · ${when}` : `Departure ${formatHourOffset(hour)} · ${when}`;
}

/** Screen-reader value, e.g. "Departure plus 6 hours, Wednesday 3:00 PM". */
export function forecastValueText(originMs: number, hour: number): string {
  const when = spokenFmt.format(new Date(timeAtHour(originMs, hour)));
  if (hour === 0) return `Departure, ${when}`;
  return `Departure plus ${hour} ${hour === 1 ? 'hour' : 'hours'}, ${when}`;
}

/** Short marker label, e.g. "+6 h · 3:00 PM". */
export const truckClockLabel = (originMs: number, hour: number): string =>
  `${formatHourOffset(hour)} · ${formatTime(new Date(timeAtHour(originMs, hour)).toISOString())}`;

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** 70° → "ENE". */
export const compassPoint = (bearingDeg: number): string =>
  COMPASS[Math.round((((bearingDeg % 360) + 360) % 360) / 22.5) % 16];
