import { describe, expect, it } from 'vitest';
import type { Route } from '../../types/api';
import { rankedFirstBecause } from './rankedFirstBecause';

const route = (id: string, no_travel: number, severe: number, high: number, average_risk = 1) =>
  ({
    id,
    name: `Route ${id}`,
    risk_summary: { miles_by_level: { low: 0, moderate: 0, high, severe, no_travel }, average_risk },
  }) as unknown as Route;

describe('why the first route wins when every route crosses No Travel', () => {
  it('names No Travel miles when they differ', () => {
    const a = route('A', 25, 0, 0);
    expect(rankedFirstBecause(a, [a, route('B', 50, 0, 0), route('C', 75, 0, 0)])).toBe('it has the fewest No Travel miles');
  });

  it('names the real tie-breaker when No Travel miles are equal', () => {
    // The 10 Dec Chicago run: 50 mi No Travel on every route, Route B wins on High miles.
    const b = route('B', 50, 0, 75);
    expect(rankedFirstBecause(b, [route('A', 50, 0, 125), b, route('C', 50, 0, 148)])).toBe(
      'all routes have the same No Travel and Severe miles and it has the fewest High miles',
    );
  });

  it('only counts routes still tied at each step', () => {
    // C is out on No Travel, so its few Severe miles don't matter. A settles it on Severe.
    const b = route('B', 25, 10, 0);
    expect(rankedFirstBecause(b, [route('A', 25, 30, 0), b, route('C', 50, 0, 0)])).toBe(
      'the closest routes have the same No Travel miles and it has the fewest Severe miles',
    );
  });

  it('falls back to overall weather, then time', () => {
    const a = route('A', 25, 0, 0, 1.2);
    expect(rankedFirstBecause(a, [a, route('B', 25, 0, 0, 1.6)])).toMatch(/its weather is calmer overall$/);
    expect(rankedFirstBecause(a, [a, route('B', 25, 0, 0, 1.2)])).toMatch(/it is the fastest$/);
  });

  it('copes with a single route', () => {
    const a = route('A', 25, 0, 0);
    expect(rankedFirstBecause(a, [a])).toBe('it is the only route');
  });
});
