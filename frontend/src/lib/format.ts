/** Display formatting. Timestamps arrive as UTC ISO strings and are shown in the viewer's zone. */

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayTimeFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const tzFmt = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' });
const numFmt = new Intl.NumberFormat(undefined);

export const formatTime = (iso: string) => timeFmt.format(new Date(iso));
export const formatDayTime = (iso: string) => dayTimeFmt.format(new Date(iso));
export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));

/** e.g. "MST" — appended to times so the zone is explicit. */
export function localZoneAbbr(at: string | number | Date = new Date()): string {
  // The abbreviation of the moment being shown (a trip a week out may cross a DST change).
  const d = new Date(at);
  return tzFmt.formatToParts(Number.isNaN(d.getTime()) ? new Date() : d).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

/** 330.4 → "5h 30m"; 45 → "45m"; 1500 → "1d 1h". */
export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** Signed delta, e.g. "+38m", "−1h 5m", "±0m". */
export function formatDurationDelta(minutes: number): string {
  if (Math.round(minutes) === 0) return '±0m';
  return `${minutes > 0 ? '+' : '−'}${formatDuration(Math.abs(minutes))}`;
}

export const formatMiles = (mi: number, digits = 0) =>
  `${mi.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })} mi`;

export const formatLb = (lb: number) => `${numFmt.format(Math.round(lb))} lb`;
const WIND_THRESHOLDS_MPH = [25, 35, 45, 55];
/**
 * Whole mph, except when rounding would carry a value across a risk threshold
 * (54.9 → "54.9 mph", not "55 mph", which would read as the ≥ 55 mph No Travel rule).
 */
export const formatMph = (mph: number | null) => {
  if (mph == null) return '—';
  const rounded = Math.round(mph);
  const crosses = WIND_THRESHOLDS_MPH.some((t) => mph < t && rounded >= t);
  return `${crosses ? mph.toFixed(1) : rounded} mph`;
};
export const formatInHr = (v: number | null) => (v == null ? '—' : `${v.toFixed(2)} in/hr`);
export const formatTempF = (f: number | null) => (f == null ? '—' : `${Math.round(f)}°F`);

/** Value for <input type="datetime-local"> in local time, rounded up to the next 15 minutes. */
export function defaultDepartureLocal(now = new Date()): string {
  const d = new Date(now);
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15);
  return toDateTimeLocal(d);
}

export function toDateTimeLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * datetime-local value (local wall time) → UTC ISO string. Uses the same `Date` the form
 * validated, so a wall time inside a spring-forward DST gap can't shift the request by an hour.
 */
export function localInputToIso(value: string): string {
  return new Date(value).toISOString();
}

const weekdayDateTimeFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** e.g. "Wed, Dec 9, 3:40 PM" — for departure / arrival headlines. */
export const formatWeekdayDateTime = (iso: string) => weekdayDateTimeFmt.format(new Date(iso));

const US_STATE_ABBR: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY',
  louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND',
  ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI',
  'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};

/**
 * Compact place label for summaries:
 * "Denver, Colorado, United States" → "Denver, CO"; "Toronto, Ontario, Canada" → "Toronto, Ontario".
 */
export function shortPlaceLabel(label: string): string {
  const parts = label.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return label.trim();
  const stateIdx = parts.findIndex((p, i) => i > 0 && US_STATE_ABBR[p.toLowerCase()] != null);
  if (stateIdx > 0) return `${parts[0]}, ${US_STATE_ABBR[parts[stateIdx].toLowerCase()]}`;
  return parts.slice(0, 2).join(', ');
}
