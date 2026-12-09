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

/** Whole hours and leftover minutes of a fractional hour offset (to the nearest minute). */
const splitHours = (hour: number): [number, number] => {
  const minutes = Math.max(0, Math.round(hour * 60));
  return [Math.floor(minutes / 60), minutes % 60];
};

/** "+6 h", "+0 h", or "+6 h 15 m" during trip playback. */
export const formatHourOffset = (hour: number): string => {
  const [h, m] = splitHours(hour);
  return m ? `+${h} h ${m} m` : `+${h} h`;
};

/** "6 hours", "1 hour", "6 hours 15 minutes", "15 minutes". */
const spokenOffset = (hour: number): string => {
  const [h, m] = splitHours(hour);
  const hours = `${h} ${h === 1 ? 'hour' : 'hours'}`;
  if (!m) return hours;
  return h ? `${hours} ${m} minutes` : `${m} minutes`;
};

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
  return `Departure plus ${spokenOffset(hour)}, ${when}`;
}

/** Short marker label, e.g. "+6 h · 3:00 PM". */
export const truckClockLabel = (originMs: number, hour: number): string =>
  `${formatHourOffset(hour)} · ${formatTime(new Date(timeAtHour(originMs, hour)).toISOString())}`;

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** 70° → "ENE". */
export const compassPoint = (bearingDeg: number): string =>
  COMPASS[Math.round((((bearingDeg % 360) + 360) % 360) / 22.5) % 16];

const KEY_STEP_H = 0.25;
const PAGE_STEP_H = 6;

/**
 * Where an arrow, Page or Home/End key moves the forecast slider from `hour` (0 to `maxHour`),
 * or null for other keys. Arrows move on a 15-minute grid, whatever the current hour.
 */
export function keyTarget(key: string, hour: number, maxHour: number): number | null {
  const q = hour / KEY_STEP_H;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return (Math.floor(q + 1e-6) + 1) * KEY_STEP_H;
    case 'ArrowLeft':
    case 'ArrowDown':
      return (Math.ceil(q - 1e-6) - 1) * KEY_STEP_H;
    case 'PageUp':
      return hour + PAGE_STEP_H;
    case 'PageDown':
      return hour - PAGE_STEP_H;
    case 'Home':
      return 0;
    case 'End':
      return maxHour;
    default:
      return null;
  }
}
