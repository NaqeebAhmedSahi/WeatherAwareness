/** Pure view-model helpers for the results panel (no React, unit-tested). */
import { RISK_LABEL, RISK_LEVELS } from '../../lib/risk';
import type { AnalyzeResponse, Checkpoint, RestStop, RiskLevel, Route } from '../../types/api';

export interface RibbonSegment {
  level: RiskLevel;
  startMi: number;
  endMi: number;
  /** Share of the route's length, 0–100. */
  pct: number;
  /** Checkpoint indexes merged into this run. */
  fromIndex: number;
  toIndex: number;
}

/**
 * Collapse checkpoints into contiguous same-level runs along the route, using each checkpoint's
 * attributed span `[segment_start_mi, segment_end_mi]`. Widths are proportional to miles.
 */
export function buildRibbonSegments(checkpoints: readonly Checkpoint[], distanceMi: number): RibbonSegment[] {
  const runs: RibbonSegment[] = [];
  for (const cp of checkpoints) {
    const last = runs[runs.length - 1];
    if (last && last.level === cp.risk.level) {
      last.endMi = cp.segment_end_mi;
      last.toIndex = cp.index;
    } else {
      runs.push({
        level: cp.risk.level,
        startMi: cp.segment_start_mi,
        endMi: cp.segment_end_mi,
        pct: 0,
        fromIndex: cp.index,
        toIndex: cp.index,
      });
    }
  }
  const total = distanceMi > 0 ? distanceMi : (runs[runs.length - 1]?.endMi ?? 0);
  for (const run of runs) run.pct = total > 0 ? ((run.endMi - run.startMi) / total) * 100 : 0;
  return runs.filter((r) => r.endMi > r.startMi || runs.length === 1);
}

const fmtMi = (mi: number) => `${mi.toLocaleString(undefined, { maximumFractionDigits: 1 })} mi`;

/** Screen-reader summary of miles per level, e.g. "370.8 mi Low, 75 mi No Travel". */
export function describeMilesByLevel(milesByLevel: Record<RiskLevel, number>): string {
  const parts = RISK_LEVELS.filter((l) => milesByLevel[l] > 0).map((l) => `${fmtMi(milesByLevel[l])} ${RISK_LABEL[l]}`);
  return parts.length ? parts.join(', ') : 'no risk data';
}

export type TimelineItem =
  | { kind: 'checkpoint'; key: string; mile: number; checkpoint: Checkpoint }
  | { kind: 'rest'; key: string; mile: number; stop: RestStop };

/** Checkpoints with HOS rest stops interleaved by mile (a stop follows the checkpoint at or before it). */
export function buildTimeline(route: Pick<Route, 'checkpoints' | 'rest_stops'>): TimelineItem[] {
  const items: TimelineItem[] = [
    ...route.checkpoints.map(
      (cp): TimelineItem => ({ kind: 'checkpoint', key: `cp-${cp.index}`, mile: cp.mile, checkpoint: cp }),
    ),
    ...route.rest_stops.map((stop, i): TimelineItem => ({ kind: 'rest', key: `rest-${i}`, mile: stop.mile, stop })),
  ];
  // Stable sort: on equal miles the checkpoint stays ahead of the stop.
  return items.sort((a, b) => a.mile - b.mile || (a.kind === b.kind ? 0 : a.kind === 'checkpoint' ? -1 : 1));
}

/** Routes in recommendation order (falls back to `rank`, then provider order). */
export function rankedRoutes(result: Pick<AnalyzeResponse, 'routes' | 'recommendation'>): Route[] {
  const byId = new Map(result.routes.map((r) => [r.id, r]));
  const ordered = result.recommendation.ranking.map((id) => byId.get(id)).filter((r): r is Route => !!r);
  const rest = result.routes.filter((r) => !ordered.includes(r)).sort((a, b) => a.rank - b.rank);
  return [...ordered, ...rest];
}

/** Id of the quickest route by total time, or null when there's only one route. */
export function fastestRouteId(routes: readonly Route[]): string | null {
  if (routes.length < 2) return null;
  return routes.reduce((best, r) => (r.total_duration_min < best.total_duration_min ? r : best)).id;
}

/** Minutes of HOS rest added on top of driving. */
export const restMinutes = (route: Pick<Route, 'total_duration_min' | 'drive_duration_min'>) =>
  Math.max(0, route.total_duration_min - route.drive_duration_min);

/** Mile markers: whole numbers stay whole, the destination keeps one decimal. */
export const formatMileMarker = (mile: number) =>
  Number.isInteger(mile) ? String(mile) : mile.toFixed(1);

export const REST_LABEL: Record<RestStop['kind'], string> = {
  break_30m: '30-min break',
  rest_10h: '10-h rest',
};
