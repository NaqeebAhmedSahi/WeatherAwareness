/**
 * Per-result derived geometry (route measures, chip candidate spots), computed once per analyze result
 * and shared by every map layer/marker that needs it.
 */
import type { AnalyzeResponse } from '../../types/api';
import { labelCandidates, measureLine } from './geometry';
import type { LabelAnchor, LineMeasure } from './geometry';

export interface RouteModel {
  measures: Record<string, LineMeasure>;
  /** Ranked chip positions per route (see `labelCandidates`). */
  labelSpots: Record<string, LabelAnchor[]>;
}

const cache = new WeakMap<AnalyzeResponse, RouteModel>();

export function routeModel(result: AnalyzeResponse): RouteModel {
  const hit = cache.get(result);
  if (hit) return hit;
  const measures: Record<string, LineMeasure> = {};
  for (const r of result.routes) measures[r.id] = measureLine(r.geometry.coordinates, r.distance_mi);
  const labelSpots = labelCandidates(
    result.routes.map((r) => ({
      id: r.id,
      measure: measures[r.id],
      riskAt: (mile: number) =>
        r.checkpoints.find((c) => mile >= c.segment_start_mi && mile <= c.segment_end_mi)?.risk.score ?? 0,
    })),
  );
  const model = { measures, labelSpots };
  cache.set(result, model);
  return model;
}
