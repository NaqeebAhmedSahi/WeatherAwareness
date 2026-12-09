import { describe, expect, it } from 'vitest';
import type { Checkpoint, RestStop, RiskLevel } from '../../types/api';
import { riskOverTime, timeAtMile, tripKnots, truckStateAt } from './truck';

const T0 = Date.parse('2026-12-09T09:00:00Z');
const min = (m: number) => T0 + m * 60_000;
const iso = (m: number) => new Date(min(m)).toISOString();

const cp = (mile: number, etaMin: number, level: RiskLevel, start: number, end: number) =>
  ({ mile, eta: iso(etaMin), segment_start_mi: start, segment_end_mi: end, risk: { level } }) as unknown as Checkpoint;

// 0 → 50 → 100 mi at 60 mph, with a 30-min break at mile 75 (from minute 75 to 105).
const route = {
  checkpoints: [cp(0, 0, 'low', 0, 25), cp(50, 50, 'high', 25, 75), cp(100, 130, 'low', 75, 100)],
  rest_stops: [
    { kind: 'break_30m', mile: 75, lat: 40, lng: -105, start_time: iso(75), end_time: iso(105) } satisfies RestStop,
  ],
};

describe('truck position', () => {
  it('is not departed before the first ETA', () => {
    expect(truckStateAt(route, min(-30))).toEqual({ status: 'not_departed', mile: 0, rest: null });
  });

  it('interpolates between checkpoints by ETA', () => {
    const s = truckStateAt(route, min(25));
    expect(s.status).toBe('driving');
    expect(s.mile).toBeCloseTo(25);
    expect(truckStateAt(route, min(0)).mile).toBe(0);
  });

  it('holds at the rest stop during an HOS break, then continues', () => {
    const resting = truckStateAt(route, min(90));
    expect(resting.status).toBe('resting');
    expect(resting.mile).toBe(75);
    expect(resting.rest?.kind).toBe('break_30m');
    // Before the break: 50 → 75 mi between minutes 50 and 75.
    expect(truckStateAt(route, min(62.5)).mile).toBeCloseTo(62.5);
    // After: 75 → 100 mi between minutes 105 and 130.
    const after = truckStateAt(route, min(117.5));
    expect(after.status).toBe('driving');
    expect(after.mile).toBeCloseTo(87.5);
  });

  it('reports arrival at and after the final ETA', () => {
    expect(truckStateAt(route, min(130))).toMatchObject({ status: 'arrived', mile: 100 });
    expect(truckStateAt(route, min(600))).toMatchObject({ status: 'arrived', mile: 100 });
  });

  it('inverts the clock and colours the trip over time', () => {
    expect(tripKnots(route)).toHaveLength(5);
    expect(timeAtMile(route, 25)).toBe(min(25));
    expect(timeAtMile(route, 75)).toBe(min(75)); // first arrival, not the end of the break
    expect(timeAtMile(route, 87.5)).toBeCloseTo(min(117.5));
    expect(riskOverTime(route)).toEqual([
      { from: min(0), to: min(25), level: 'low' },
      { from: min(25), to: min(75), level: 'high' },
      { from: min(75), to: min(130), level: 'low' },
    ]);
  });
});
