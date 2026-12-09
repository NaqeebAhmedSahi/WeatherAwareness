import { describe, expect, it } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import type { AnalyzeResponse, Checkpoint, RiskLevel } from '../../types/api';
import { buildRibbonSegments, buildTimeline, describeMilesByLevel, fastestRouteId, rankedRoutes } from './routeModel';

const result = sample as unknown as AnalyzeResponse;
const routeA = result.routes.find((r) => r.id === 'A')!;

/** Minimal checkpoint for synthetic cases. */
const cp = (index: number, start: number, end: number, level: RiskLevel): Checkpoint =>
  ({
    index,
    mile: start,
    segment_start_mi: start,
    segment_end_mi: end,
    risk: { level },
  }) as Checkpoint;

describe('buildRibbonSegments', () => {
  it('merges same-level runs and sizes them by attributed miles', () => {
    const segments = buildRibbonSegments(
      [cp(0, 0, 10, 'low'), cp(1, 10, 30, 'low'), cp(2, 30, 70, 'severe'), cp(3, 70, 100, 'low')],
      100,
    );
    expect(segments.map((s) => [s.level, s.startMi, s.endMi, s.pct])).toEqual([
      ['low', 0, 30, 30],
      ['severe', 30, 70, 40],
      ['low', 70, 100, 30],
    ]);
    expect(segments[0]).toMatchObject({ fromIndex: 0, toIndex: 1 });
  });

  it('matches the sample storm route: widths follow segment miles and sum to 100%', () => {
    const segments = buildRibbonSegments(routeA.checkpoints, routeA.distance_mi);
    // One segment per run of same-level checkpoints, in route order.
    const levels = routeA.checkpoints.map((c) => c.risk.level);
    expect(segments.map((s) => s.level)).toEqual(levels.filter((l, i) => i === 0 || l !== levels[i - 1]));
    // The storm sample's fastest route crosses No Travel; its share of the ribbon matches the miles.
    const noTravelMi = routeA.risk_summary.miles_by_level.no_travel;
    expect(noTravelMi).toBeGreaterThan(0);
    const noTravelPct = segments.filter((s) => s.level === 'no_travel').reduce((sum, s) => sum + s.pct, 0);
    expect(noTravelPct).toBeCloseTo((noTravelMi / routeA.distance_mi) * 100, 1);
    expect(segments.reduce((sum, s) => sum + s.pct, 0)).toBeCloseTo(100, 5);

    // Ribbon miles per level agree with the API's mileage attribution.
    const byLevel: Partial<Record<RiskLevel, number>> = {};
    for (const s of segments) byLevel[s.level] = (byLevel[s.level] ?? 0) + (s.endMi - s.startMi);
    for (const [level, miles] of Object.entries(routeA.risk_summary.miles_by_level)) {
      expect(byLevel[level as RiskLevel] ?? 0).toBeCloseTo(miles, 1);
    }
  });
});

describe('buildTimeline', () => {
  it('interleaves rest stops between checkpoints by mile', () => {
    const items = buildTimeline(routeA);
    expect(items).toHaveLength(routeA.checkpoints.length + routeA.rest_stops.length);
    const restAt = items.findIndex((i) => i.kind === 'rest');
    expect(restAt).toBeGreaterThan(0);
    // The rest row sits between the checkpoints just before and just after it.
    expect(items[restAt - 1].kind).toBe('checkpoint');
    expect(items[restAt - 1].mile).toBeLessThanOrEqual(items[restAt].mile);
    expect(items[restAt + 1].mile).toBeGreaterThanOrEqual(items[restAt].mile);
    expect(items.map((i) => i.mile)).toEqual([...items.map((i) => i.mile)].sort((a, b) => a - b));
  });

  it('puts a stop that shares a checkpoint mile after that checkpoint', () => {
    const items = buildTimeline({
      checkpoints: [cp(0, 0, 10, 'low'), { ...cp(1, 10, 20, 'low'), mile: 10 }],
      rest_stops: [{ kind: 'break_30m', mile: 10, lat: 0, lng: 0, start_time: '', end_time: '' }],
    });
    expect(items.map((i) => i.kind)).toEqual(['checkpoint', 'checkpoint', 'rest']);
  });
});

describe('route ordering', () => {
  it('orders by the recommendation ranking and finds the fastest route', () => {
    expect(rankedRoutes(result).map((r) => r.id)).toEqual(['B', 'C', 'A']);
    expect(fastestRouteId(result.routes)).toBe('A');
    expect(fastestRouteId([routeA])).toBeNull();
  });

  it('summarises miles by level for screen readers', () => {
    expect(describeMilesByLevel({ low: 370.8, moderate: 50, high: 25, severe: 0, no_travel: 75 })).toBe(
      '370.8 mi Low, 50 mi Moderate, 25 mi High, 75 mi No Travel',
    );
  });
});
