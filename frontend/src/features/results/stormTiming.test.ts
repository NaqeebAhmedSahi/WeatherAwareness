import { describe, expect, it } from 'vitest';
import type { Checkpoint, StormScenario } from '../../types/api';
import { stormTiming } from './stormTiming';

const storm = { peak_time: '2026-12-09T22:00:00Z', time_sigma_h: 5 } as unknown as StormScenario;
const H = 3_600_000;

/** A 200-mi route leaving at `departIso`, reaching its midpoint 2 h later. */
const route = (departIso: string) => {
  const t0 = Date.parse(departIso);
  const cp = (mile: number, h: number) => ({ mile, eta: new Date(t0 + h * H).toISOString() }) as unknown as Checkpoint;
  return { distance_mi: 200, total_duration_min: 240, rest_stops: [], checkpoints: [cp(0, 0), cp(100, 2), cp(200, 4)] };
};

describe('storm timing against the truck reaching it', () => {
  it('meets the storm at its peak', () => {
    expect(stormTiming(storm, [route('2026-12-09T20:00:00Z')])).toMatch(/, as the fastest route reaches it\.$/);
  });

  it('meets a weaker storm when leaving a few hours later', () => {
    expect(stormTiming(storm, [route('2026-12-09T23:00:00Z')])).toMatch(/, 3 h before the fastest route reaches it, so the truck meets a weaker storm\.$/);
  });

  it('gives the minutes when the truck is a little off the peak', () => {
    // Leaving 15 min early (the form's departure is in the past when the trip is run).
    expect(stormTiming(storm, [route('2026-12-09T19:45:00Z')])).toMatch(
      /, 15 min after the fastest route reaches it, so the truck meets it near full strength\.$/,
    );
    expect(stormTiming(storm, [route('2026-12-09T20:20:00Z')])).toMatch(/, 20 min before the fastest route reaches it/);
    expect(stormTiming(storm, [route('2026-12-09T20:03:00Z')])).toMatch(/, as the fastest route reaches it\.$/);
  });

  it('misses it when the truck gets there two sigmas after the peak', () => {
    expect(stormTiming(storm, [route('2026-12-10T06:00:00Z')])).toMatch(/has passed before the truck gets there\.$/);
  });

  it('meets the leading edge when ahead of the peak', () => {
    expect(stormTiming(storm, [route('2026-12-09T17:00:00Z')])).toMatch(/3 h after the fastest route passes, so the truck meets its leading edge\.$/);
  });

  it('uses the fastest route', () => {
    const slow = { ...route('2026-12-10T06:00:00Z'), total_duration_min: 500 };
    expect(stormTiming(storm, [slow, route('2026-12-09T20:00:00Z')])).toMatch(/as the fastest route reaches it/);
  });
});

describe('storm timing on another route', () => {
  it('names the route a later storm sits on', () => {
    const fast = { ...route('2026-12-09T20:00:00Z'), id: 'A', name: 'Route A', total_duration_min: 200 };
    const slow = { ...route('2026-12-09T20:00:00Z'), id: 'B', name: 'Route B' };
    const onB = { ...storm, route_id: 'B', route_mile: 100 } as StormScenario;
    expect(stormTiming(onB, [fast, slow])).toMatch(/, as Route B reaches it\.$/);
    const onA = { ...storm, route_id: 'A', route_mile: 100 } as StormScenario;
    expect(stormTiming(onA, [fast, slow])).toMatch(/, as the fastest route reaches it\.$/);
  });
});
