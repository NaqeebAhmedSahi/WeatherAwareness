/**
 * Pure geometry for the map: distances along a route, mile → position, MapLibre line-progress
 * for risk gradients, label placement and the simulated storm's motion.
 */
import type { ExpressionSpecification } from 'maplibre-gl';
import { RISK_COLOR } from '../../lib/risk';
import type { Checkpoint, LngLat, RiskLevel, StormScenario } from '../../types/api';

export const EARTH_RADIUS_MI = 3958.7613;
const DEG = Math.PI / 180;
const MI_PER_DEG_LAT = (EARTH_RADIUS_MI * Math.PI) / 180;

export function haversineMi(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG;
  const dLng = (b[0] - a[0]) * DEG;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Web-Mercator world coordinates in [0, 1] (same space MapLibre/geojson-vt measure lines in). */
export function mercatorXY([lng, lat]: LngLat): [number, number] {
  const x = lng / 360 + 0.5;
  const y = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2)) / (2 * Math.PI);
  return [x, y];
}

export interface LineMeasure {
  coords: LngLat[];
  /** Cumulative miles at each vertex, scaled so the last equals the route's `distance_mi`. */
  miles: Float64Array;
  /** Cumulative planar mercator length at each vertex — what `line-progress` is based on. */
  merc: Float64Array;
  totalMiles: number;
}

/**
 * Measure a polyline. The display geometry is simplified, so its haversine length differs a bit
 * from the routed `distance_mi`; miles are rescaled so checkpoint miles land where they should.
 */
export function measureLine(coords: LngLat[], distanceMi?: number): LineMeasure {
  const n = coords.length;
  const miles = new Float64Array(n);
  const merc = new Float64Array(n);
  let prevXY = n ? mercatorXY(coords[0]) : [0, 0];
  for (let i = 1; i < n; i += 1) {
    miles[i] = miles[i - 1] + haversineMi(coords[i - 1], coords[i]);
    const xy = mercatorXY(coords[i]);
    merc[i] = merc[i - 1] + Math.hypot(xy[0] - prevXY[0], xy[1] - prevXY[1]);
    prevXY = xy;
  }
  const raw = n ? miles[n - 1] : 0;
  const total = distanceMi && distanceMi > 0 ? distanceMi : raw;
  if (raw > 0 && total !== raw) {
    const k = total / raw;
    for (let i = 0; i < n; i += 1) miles[i] *= k;
  }
  return { coords, miles, merc, totalMiles: total };
}

/** Index i such that miles[i] <= mile <= miles[i + 1] (clamped), plus the fraction within. */
function locate(m: LineMeasure, mile: number): { i: number; f: number } {
  const { miles } = m;
  const n = miles.length;
  if (n < 2 || mile <= 0) return { i: 0, f: 0 };
  if (mile >= miles[n - 1]) return { i: n - 2, f: 1 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (miles[mid] <= mile) lo = mid;
    else hi = mid;
  }
  const span = miles[hi] - miles[lo];
  return { i: lo, f: span > 0 ? (mile - miles[lo]) / span : 0 };
}

/** Position `mile` miles along the route. */
export function pointAtMile(m: LineMeasure, mile: number): LngLat {
  if (m.coords.length === 0) return [0, 0];
  if (m.coords.length === 1) return m.coords[0];
  const { i, f } = locate(m, mile);
  const a = m.coords[i];
  const b = m.coords[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/** MapLibre `line-progress` (0–1) at `mile`. */
export function progressAtMile(m: LineMeasure, mile: number): number {
  const n = m.merc.length;
  const total = n ? m.merc[n - 1] : 0;
  if (total <= 0) return 0;
  const { i, f } = locate(m, mile);
  return Math.min(1, Math.max(0, (m.merc[i] + (m.merc[i + 1] - m.merc[i]) * f) / total));
}

export type GradientStop = [progress: number, color: string];

/**
 * Colour stops along the selected route: each checkpoint paints the miles it is responsible for
 * (its `segment_start_mi`–`segment_end_mi`, the contract's midpoint rule). Neighbouring segments
 * with the same level are merged; level changes get a short `blendMi` cross-fade so the line is
 * crisp but anti-aliased.
 */
export function riskGradientStops(
  checkpoints: readonly Pick<Checkpoint, 'segment_start_mi' | 'segment_end_mi' | 'risk'>[],
  m: LineMeasure,
  blendMi = 1.5,
): GradientStop[] {
  if (checkpoints.length === 0) return [];
  const runs: { end: number; level: RiskLevel }[] = [];
  for (const cp of checkpoints) {
    const last = runs[runs.length - 1];
    if (last && last.level === cp.risk.level) last.end = cp.segment_end_mi;
    else runs.push({ end: cp.segment_end_mi, level: cp.risk.level });
  }
  const stops: GradientStop[] = [[0, RISK_COLOR[runs[0].level]]];
  const push = (p: number, color: string) => {
    const prev = stops[stops.length - 1][0];
    // Interpolate stops must be strictly ascending.
    stops.push([Math.min(1, Math.max(p, prev + 1e-6)), color]);
  };
  for (let k = 0; k < runs.length - 1; k += 1) {
    const boundary = runs[k].end;
    push(progressAtMile(m, boundary - blendMi), RISK_COLOR[runs[k].level]);
    push(progressAtMile(m, boundary + blendMi), RISK_COLOR[runs[k + 1].level]);
  }
  const lastColor = RISK_COLOR[runs[runs.length - 1].level];
  if (stops[stops.length - 1][0] < 1) stops.push([1, lastColor]);
  return stops;
}

/** `line-gradient` expression for the stops. */
export function gradientExpression(stops: GradientStop[]): ExpressionSpecification {
  let safe = stops;
  if (stops.length < 2) {
    const color = stops[0]?.[1] ?? RISK_COLOR.low;
    safe = [
      [0, color],
      [1, color],
    ];
  }
  return ['interpolate', ['linear'], ['line-progress'], ...safe.flat()] as ExpressionSpecification;
}

/** Distance in miles from `p` to a polyline (equirectangular around `p`; fine for < ~500 mi). */
export function distanceToLineMi(p: LngLat, coords: readonly LngLat[]): number {
  const kx = Math.cos(p[1] * DEG) * MI_PER_DEG_LAT;
  const ky = MI_PER_DEG_LAT;
  let best = Infinity;
  let ax = (coords[0][0] - p[0]) * kx;
  let ay = (coords[0][1] - p[1]) * ky;
  if (coords.length === 1) return Math.hypot(ax, ay);
  for (let i = 1; i < coords.length; i += 1) {
    const bx = (coords[i][0] - p[0]) * kx;
    const by = (coords[i][1] - p[1]) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best) best = d;
    ax = bx;
    ay = by;
  }
  return best;
}

export interface LabelCandidateRoute {
  id: string;
  measure: LineMeasure;
  /** Optional risk score (0–4) along the route, so chips avoid covering hazards. */
  riskAt?: (mile: number) => number;
}

export interface LabelAnchor {
  lngLat: LngLat;
  /** Which side of the line the chip floats on: away from the other routes. */
  side: 'above' | 'below';
}

/** Nearest point of a polyline to `p` (same equirectangular approximation as above). */
function nearestPoint(p: LngLat, coords: readonly LngLat[]): LngLat {
  let best = coords[0];
  let bestD = Infinity;
  for (const c of coords) {
    const d = haversineMi(p, c);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/**
 * Candidate spots for each route's summary chip, best first. Candidates between 20 % and 80 % of
 * the way are scored by distance from the other routes, minus a penalty for covering risky miles
 * (a chip must never hide the hazard it summarises), nudged towards a per-route preferred
 * fraction (35 / 50 / 65 %). Each floats on the side away from the other routes. The map picks
 * the first candidate whose on-screen box is clear of overlays and other chips.
 */
export function labelCandidates(
  routes: readonly LabelCandidateRoute[],
  { preferred = [0.35, 0.5, 0.65], max = 6 }: { preferred?: readonly number[]; max?: number } = {},
): Record<string, LabelAnchor[]> {
  const out: Record<string, LabelAnchor[]> = {};
  routes.forEach((route, i) => {
    const pref = preferred[i % preferred.length];
    const total = route.measure.totalMiles;
    const others = routes.filter((r) => r.id !== route.id && r.measure.coords.length > 0);
    const scored: { f: number; p: LngLat; score: number }[] = [];
    for (let f = 0.2; f <= 0.8001; f += 0.025) {
      const mile = total * f;
      const p = pointAtMile(route.measure, mile);
      const dRoutes = others.length ? Math.min(...others.map((o) => distanceToLineMi(p, o.measure.coords))) : 40;
      let hazard = 0;
      if (route.riskAt) {
        // A chip spans roughly ±6 % of the route on screen at the fitted zoom.
        for (const df of [-0.06, -0.03, 0, 0.03, 0.06]) hazard = Math.max(hazard, route.riskAt(mile + df * total));
      }
      scored.push({ f, p, score: Math.min(dRoutes, 40) - 30 * Math.abs(f - pref) - 12 * hazard });
    }
    scored.sort((a, b) => b.score - a.score);
    const picked: typeof scored = [];
    for (const c of scored) {
      // Keep alternatives meaningfully apart along the route.
      if (picked.every((q) => Math.abs(q.f - c.f) >= 0.07)) picked.push(c);
      if (picked.length >= max) break;
    }
    out[route.id] = picked.map(({ p }) => {
      let side: LabelAnchor['side'] = 'above';
      if (others.length) {
        const nearestOther = others
          .map((o) => nearestPoint(p, o.measure.coords))
          .reduce((a, b) => (haversineMi(p, a) <= haversineMi(p, b) ? a : b));
        side = p[1] >= nearestOther[1] ? 'above' : 'below';
      }
      return { lngLat: p, side };
    });
  });
  return out;
}

/** Point reached from `origin` after `distanceMi` on `bearingDeg` (great circle). Negative = backwards. */
export function destinationPoint(origin: LngLat, bearingDeg: number, distanceMi: number): LngLat {
  const d = distanceMi / EARTH_RADIUS_MI;
  const brg = bearingDeg * DEG;
  const lat1 = origin[1] * DEG;
  const lng1 = origin[0] * DEG;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
  const lng2 = lng1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [((((lng2 / DEG + 540) % 360) + 360) % 360) - 180, lat2 / DEG];
}

export interface StormState {
  center: LngLat;
  hoursFromPeak: number;
  /** Temporal intensity factor 0–1: exp(-((t - peak) / sigma)^2), as in the contract. */
  intensity: number;
}

/** Simulated storm centre at `tMs`: moved along `bearing_deg` at `speed_mph` from its peak position. */
export function stormStateAt(s: StormScenario, tMs: number): StormState {
  const hoursFromPeak = (tMs - Date.parse(s.peak_time)) / 3_600_000;
  return {
    center: destinationPoint(s.center, s.bearing_deg, s.speed_mph * hoursFromPeak),
    hoursFromPeak,
    intensity: Math.exp(-((hoursFromPeak / s.time_sigma_h) ** 2)),
  };
}

/** Closed ring approximating a circle of `radiusMi` around `center`. */
export function circleRing(center: LngLat, radiusMi: number, steps = 72): LngLat[] {
  const ring: LngLat[] = [];
  for (let i = 0; i <= steps; i += 1) ring.push(destinationPoint(center, (360 * i) / steps, radiusMi));
  return ring;
}

/** Compass bearings a label on a circle's edge may take, north first (it wins ties). */
export const EDGE_BEARINGS = [0, 45, 90, 135, 180, 225, 270, 315] as const;
export type EdgeBearing = (typeof EDGE_BEARINGS)[number];

/** A label on a circle's edge hangs outside it: its middle is about this far out, in radii. */
const EDGE_LABEL_REACH = 1.3;

/**
 * A circle's sides, best first for a label just outside its edge: farthest from every line, so
 * clear of the routes and of the truck and route labels that sit on them. Ties keep north first.
 */
export function rankedEdgeBearings(center: LngLat, radiusMi: number, lines: readonly (readonly LngLat[])[]): EdgeBearing[] {
  const drawn = lines.filter((l) => l.length > 0);
  const gap = (bearing: EdgeBearing) => {
    const spot = destinationPoint(center, bearing, radiusMi * EDGE_LABEL_REACH);
    return Math.min(...drawn.map((l) => distanceToLineMi(spot, l)), Infinity);
  };
  const gaps = new Map(EDGE_BEARINGS.map((b) => [b, gap(b)]));
  return [...EDGE_BEARINGS].sort((a, b) => gaps.get(b)! - gaps.get(a)!);
}

export const clearestEdgeBearing = (center: LngLat, radiusMi: number, lines: readonly (readonly LngLat[])[]): EdgeBearing =>
  rankedEdgeBearings(center, radiusMi, lines)[0];
