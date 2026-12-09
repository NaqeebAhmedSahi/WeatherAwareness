/**
 * Where is the truck at a given time? Piecewise-linear trip clock built from the checkpoint ETAs
 * plus HOS rest windows (the truck holds its mile while resting).
 */
import type { Checkpoint, RestStop, RiskLevel, Route } from '../../types/api';

export interface TripKnot {
  t: number;
  mile: number;
}

type ClockInput = Pick<Route, 'checkpoints' | 'rest_stops'>;

const knotCache = new WeakMap<ClockInput, TripKnot[]>();

/** Time-sorted (t, mile) knots: every checkpoint ETA plus each rest stop's start and end. */
export function tripKnots(route: ClockInput): TripKnot[] {
  const cached = knotCache.get(route);
  if (cached) return cached;
  const knots: TripKnot[] = route.checkpoints.map((cp) => ({ t: Date.parse(cp.eta), mile: cp.mile }));
  for (const rest of route.rest_stops) {
    knots.push({ t: Date.parse(rest.start_time), mile: rest.mile }, { t: Date.parse(rest.end_time), mile: rest.mile });
  }
  knots.sort((a, b) => a.t - b.t || a.mile - b.mile);
  // Guard against rounding noise: the truck never moves backwards.
  for (let i = 1; i < knots.length; i += 1) knots[i].mile = Math.max(knots[i].mile, knots[i - 1].mile);
  knotCache.set(route, knots);
  return knots;
}

export type TruckStatus = 'not_departed' | 'driving' | 'resting' | 'arrived';

export interface TruckState {
  status: TruckStatus;
  mile: number;
  /** The rest stop the truck is at, while `status === 'resting'`. */
  rest: RestStop | null;
}

export function truckStateAt(route: ClockInput, tMs: number): TruckState {
  const knots = tripKnots(route);
  if (knots.length === 0 || tMs < knots[0].t) return { status: 'not_departed', mile: 0, rest: null };
  const last = knots[knots.length - 1];
  if (tMs >= last.t) return { status: 'arrived', mile: last.mile, rest: null };

  const rest = route.rest_stops.find((r) => tMs >= Date.parse(r.start_time) && tMs < Date.parse(r.end_time));
  if (rest) return { status: 'resting', mile: rest.mile, rest };

  let lo = 0;
  let hi = knots.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (knots[mid].t <= tMs) lo = mid;
    else hi = mid;
  }
  const a = knots[lo];
  const b = knots[hi];
  const f = b.t > a.t ? (tMs - a.t) / (b.t - a.t) : 0;
  return { status: 'driving', mile: a.mile + (b.mile - a.mile) * f, rest: null };
}

/** First time the truck reaches `mile` (inverse of the trip clock). */
export function timeAtMile(route: ClockInput, mile: number): number {
  const knots = tripKnots(route);
  if (knots.length === 0) return Number.NaN;
  if (mile <= knots[0].mile) return knots[0].t;
  for (let i = 1; i < knots.length; i += 1) {
    const a = knots[i - 1];
    const b = knots[i];
    if (b.mile >= mile && b.mile > a.mile) return a.t + ((mile - a.mile) / (b.mile - a.mile)) * (b.t - a.t);
  }
  return knots[knots.length - 1].t;
}

export interface RiskSpan {
  from: number;
  to: number;
  level: RiskLevel;
}

/**
 * The selected route's risk as the truck experiences it over time: one span per run of
 * same-level checkpoint segments, from entering the segment to leaving it.
 */
export function riskOverTime(route: ClockInput): RiskSpan[] {
  const spans: RiskSpan[] = [];
  for (const cp of route.checkpoints) {
    const from = timeAtMile(route, cp.segment_start_mi);
    const to = timeAtMile(route, cp.segment_end_mi);
    const prev = spans[spans.length - 1];
    if (prev && prev.level === cp.risk.level) prev.to = to;
    else spans.push({ from, to, level: cp.risk.level });
  }
  return spans;
}

/** The checkpoint whose stretch of road contains `mile` (each mile belongs to its nearest checkpoint). */
export function checkpointAtMile(route: Pick<Route, 'checkpoints'>, mile: number): Checkpoint | null {
  return route.checkpoints.find((c) => mile >= c.segment_start_mi && mile <= c.segment_end_mi) ?? null;
}

export interface TruckHazard {
  level: RiskLevel;
  /** The factor(s) behind the level, e.g. "Snow 3.40 in/hr · Wind 58 mph". */
  text: string;
}

/**
 * What the truck is driving through right now, when it is Moderate or worse: the checkpoint's
 * level and the weather factors that set it. These are the same values, read at the same ETA,
 * that the route was rated on.
 */
export function truckHazard(route: Pick<Route, 'checkpoints'>, state: TruckState): TruckHazard | null {
  if (state.status !== 'driving') return null;
  const cp = checkpointAtMile(route, state.mile);
  if (!cp || cp.risk.level === 'low') return null;
  const { risk, weather } = cp;
  const parts: string[] = [];
  if (risk.snow_level === risk.level) parts.push(`Snow ${weather.snow_in_hr.toFixed(2)} in/hr`);
  if (risk.rain_level === risk.level) parts.push(`Rain ${weather.rain_in_hr.toFixed(2)} in/hr`);
  if (risk.wind_level_with_load === risk.level) {
    const heavy = risk.wind_level_with_load !== risk.wind_level;
    parts.push(`Wind ${Math.round(weather.wind_mph)} mph${heavy ? ' + heavy load' : ''}`);
  }
  return { level: risk.level, text: parts.join(' · ') };
}
