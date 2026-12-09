import { describe, expect, it } from 'vitest';
import { RISK_COLOR } from '../../lib/risk';
import type { LngLat, RiskLevel, StormScenario } from '../../types/api';
import { circleRing, destinationPoint, distanceToLineMi, gradientExpression, haversineMi, labelCandidates, measureLine, pointAtMile, progressAtMile, riskGradientStops, stormStateAt, clearestEdgeBearing, rankedEdgeBearings } from './geometry';

// A straight east-west line along 40°N, ~1° of longitude per vertex.
const LINE: LngLat[] = [
  [-110, 40],
  [-109, 40],
  [-108, 40],
  [-107, 40],
];

const cp = (start: number, end: number, level: RiskLevel) => ({
  segment_start_mi: start,
  segment_end_mi: end,
  risk: { level } as never,
});

describe('route measurement', () => {
  it('measures haversine miles', () => {
    // 1° of longitude at 40°N ≈ 53 mi.
    expect(haversineMi([-110, 40], [-109, 40])).toBeCloseTo(53.0, 0);
  });

  it('rescales vertex miles to the routed distance and finds points by mile', () => {
    const m = measureLine(LINE, 300);
    expect(m.miles[m.miles.length - 1]).toBeCloseTo(300);
    expect(pointAtMile(m, 0)).toEqual([-110, 40]);
    expect(pointAtMile(m, 300)).toEqual([-107, 40]);
    const mid = pointAtMile(m, 150);
    expect(mid[0]).toBeCloseTo(-108.5, 6);
    expect(pointAtMile(m, -10)).toEqual([-110, 40]);
    expect(pointAtMile(m, 9999)).toEqual([-107, 40]);
  });

  it('computes line-progress in mercator length (higher latitudes weigh more)', () => {
    // Two equal-mile legs due north: 0°→30° and 30°→60°. Mercator stretches the northern leg.
    const north: LngLat[] = [
      [-100, 0],
      [-100, 30],
      [-100, 60],
    ];
    const m = measureLine(north);
    const corner = m.miles[1];
    expect(corner / m.totalMiles).toBeCloseTo(0.5, 6);
    const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    expect(progressAtMile(m, corner)).toBeCloseTo(mercY(30) / mercY(60), 6);
    expect(progressAtMile(m, 0)).toBe(0);
    expect(progressAtMile(m, m.totalMiles)).toBe(1);
  });
});

describe('risk gradient', () => {
  const m = measureLine(LINE, 300);

  it('merges same-level runs and cross-fades at level changes', () => {
    const stops = riskGradientStops(
      [cp(0, 50, 'low'), cp(50, 100, 'low'), cp(100, 150, 'severe'), cp(150, 300, 'low')],
      m,
      1.5,
    );
    expect(stops[0]).toEqual([0, RISK_COLOR.low]);
    expect(stops[stops.length - 1]).toEqual([1, RISK_COLOR.low]);
    // Two boundaries × two stops + start + end.
    expect(stops).toHaveLength(6);
    expect(stops[1][1]).toBe(RISK_COLOR.low);
    expect(stops[2][1]).toBe(RISK_COLOR.severe);
    expect(stops[1][0]).toBeCloseTo(98.5 / 300, 3);
    expect(stops[2][0]).toBeCloseTo(101.5 / 300, 3);
    for (let i = 1; i < stops.length; i += 1) expect(stops[i][0]).toBeGreaterThan(stops[i - 1][0]);
  });

  it('emits a valid single-colour expression for a uniform route', () => {
    const stops = riskGradientStops([cp(0, 150, 'moderate'), cp(150, 300, 'moderate')], m);
    expect(stops).toEqual([
      [0, RISK_COLOR.moderate],
      [1, RISK_COLOR.moderate],
    ]);
    expect(gradientExpression(stops)).toEqual([
      'interpolate',
      ['linear'],
      ['line-progress'],
      0,
      RISK_COLOR.moderate,
      1,
      RISK_COLOR.moderate,
    ]);
    expect(gradientExpression([]).length).toBe(7);
  });

  it('keeps stops strictly ascending even for sliver segments', () => {
    const stops = riskGradientStops([cp(0, 100, 'low'), cp(100, 100.5, 'high'), cp(100.5, 300, 'low')], m, 1.5);
    for (let i = 1; i < stops.length; i += 1) expect(stops[i][0]).toBeGreaterThan(stops[i - 1][0]);
  });
});

describe('label anchors', () => {
  it('pins each chip where its route is farthest from the others', () => {
    // Two routes sharing their western half, splitting north/south in the east.
    const north = measureLine([
      [-110, 40],
      [-108, 40],
      [-107, 41],
      [-105, 41],
    ]);
    const south = measureLine([
      [-110, 40],
      [-108, 40],
      [-107, 39],
      [-105, 39],
    ]);
    const spots = labelCandidates([
      { id: 'A', measure: north },
      { id: 'B', measure: south },
    ]);
    const [a] = spots.A;
    const [b] = spots.B;
    expect(a.lngLat[1]).toBeGreaterThan(40.3);
    expect(b.lngLat[1]).toBeLessThan(39.7);
    expect(distanceToLineMi(a.lngLat, south.coords)).toBeGreaterThan(30);
    // Chips float on the outer side, away from the other route.
    expect(a.side).toBe('above');
    expect(b.side).toBe('below');
    // Several distinct fallbacks are offered, best first.
    expect(spots.A.length).toBeGreaterThan(2);
  });

  it('avoids covering the risky stretch it summarises', () => {
    const line = measureLine(LINE, 300);
    const calm = labelCandidates([{ id: 'A', measure: line }], { preferred: [0.5] }).A[0].lngLat;
    expect(calm[0]).toBeCloseTo(-108.5, 1);
    // Severe weather in the middle third pushes the chip out of it.
    const stormy = labelCandidates([{ id: 'A', measure: line, riskAt: (mi) => (mi > 100 && mi < 200 ? 3 : 0) }], {
      preferred: [0.5],
    });
    const mile = ((stormy.A[0].lngLat[0] + 110) / 3) * 300;
    expect(mile < 100 || mile > 200).toBe(true);
  });
});

describe('simulated storm', () => {
  const storm: StormScenario = {
    type: 'storm_demo',
    center: [-107.24, 41.79],
    peak_time: '2026-12-09T13:30:00Z',
    radius_mi: 70,
    speed_mph: 22,
    bearing_deg: 70,
    time_sigma_h: 5,
    description: '',
  };

  it('sits on its centre at peak time with full intensity', () => {
    const s = stormStateAt(storm, Date.parse(storm.peak_time));
    expect(s.center[0]).toBeCloseTo(-107.24, 6);
    expect(s.center[1]).toBeCloseTo(41.79, 6);
    expect(s.intensity).toBe(1);
  });

  it('moves along its bearing at its speed and fades with time', () => {
    const later = stormStateAt(storm, Date.parse(storm.peak_time) + 5 * 3.6e6);
    expect(haversineMi(storm.center, later.center)).toBeCloseTo(110, 0);
    expect(later.center[0]).toBeGreaterThan(storm.center[0]); // heading ENE
    expect(later.intensity).toBeCloseTo(Math.exp(-1), 6);
    const earlier = stormStateAt(storm, Date.parse(storm.peak_time) - 2 * 3.6e6);
    expect(earlier.center[0]).toBeLessThan(storm.center[0]);
  });

  it('draws a closed ring at the requested radius', () => {
    const ring = circleRing([-100, 40], 50, 36);
    expect(ring).toHaveLength(37);
    expect(ring[0]).toEqual(ring[36]);
    for (const p of ring) expect(haversineMi([-100, 40], p)).toBeCloseTo(50, 3);
    expect(haversineMi([-100, 40], destinationPoint([-100, 40], 90, 100))).toBeCloseTo(100, 3);
  });
});

describe('clearestEdgeBearing', () => {
  const center: [number, number] = [-100, 40];
  it('picks north when no route is near', () => {
    expect(clearestEdgeBearing(center, 50, [])).toBe(0);
  });
  it('picks the side away from a route through the centre', () => {
    const eastWest: [number, number][] = [[-103, 40], [-97, 40]];
    expect([0, 180]).toContain(clearestEdgeBearing(center, 50, [eastWest]));
    const throughNorth: [number, number][] = [[-103, 40.7], [-97, 40.7], [-100, 40], [-100, 41]];
    expect(clearestEdgeBearing(center, 50, [eastWest, throughNorth])).toBe(180);
  });
});

describe('rankedEdgeBearings', () => {
  it('lists all eight sides once, best first', () => {
    const eastWest: [number, number][] = [[-103, 40], [-97, 40]];
    const ranked = rankedEdgeBearings([-100, 40], 50, [eastWest]);
    expect([...ranked].sort((a, b) => a - b)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
    expect([0, 180]).toContain(ranked[0]); // away from the route
    expect(ranked.slice(-2).sort((a, b) => a - b)).toEqual([90, 270]); // along the route: last
  });
});
