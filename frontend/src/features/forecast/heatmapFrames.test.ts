import { describe, expect, it } from 'vitest';
import type { HeatmapResponse } from '../../types/api';
import { HeatmapFrameCache } from './heatmapFrames';
import type { IdleScheduler } from './heatmapFrames';

function fixture(): HeatmapResponse {
  const cells: [number, number][] = [];
  for (let r = 1; r < 4; r += 1) for (let c = 1; c < 7; c += 1) cells.push([r, c]);
  const series = (f: (h: number) => number) => cells.map(() => Array.from({ length: 49 }, (_, h) => f(h)));
  return {
    start_time: '2026-12-09T09:00:00Z',
    hour_count: 49,
    times: Array.from({ length: 49 }, (_, h) => new Date(Date.parse('2026-12-09T09:00:00Z') + h * 3.6e6).toISOString()),
    grid: { min_lng: -110, min_lat: 40, cell_lat_deg: 0.2, cell_lng_deg: 0.25, rows: 5, cols: 8 },
    cells,
    score: series((h) => (h % 5) * 0.9),
    wind_mph: series((h) => h),
    rain_in_hr: series(() => 0),
    snow_in_hr: series((h) => h / 16),
  };
}

const plainImage = (data: Uint8ClampedArray, width: number, height: number) => ({ data, width, height });

/** Runs idle tasks only when `flush()` is called, with a generous deadline. */
function manualScheduler() {
  const tasks: ((d: { timeRemaining: () => number }) => void)[] = [];
  const scheduler: IdleScheduler = (task) => {
    tasks.push(task);
    return () => {
      const i = tasks.indexOf(task);
      if (i >= 0) tasks.splice(i, 1);
    };
  };
  const flush = () => {
    while (tasks.length) tasks.shift()!({ timeRemaining: () => 50 });
  };
  return { scheduler, flush };
}

describe('HeatmapFrameCache', () => {
  it('renders frames lazily and returns the cached instance on a hit', () => {
    const cache = new HeatmapFrameCache(fixture(), { createImage: plainImage, pxPerCell: 6 });
    expect(cache.cachedFrameCount).toBe(0);
    const a = cache.getFrame('wind', 6);
    expect(a.width).toBe(cache.width);
    expect(a.data.length).toBe(cache.width * cache.height * 4);
    expect(cache.getFrame('wind', 6)).toBe(a);
    expect(cache.getFrame('wind', 7)).not.toBe(a);
    expect(cache.cachedFrameCount).toBe(2);
  });

  it('produces different pixels for different hours', () => {
    const cache = new HeatmapFrameCache(fixture(), { createImage: plainImage, pxPerCell: 6 });
    const h0 = cache.getFrame('wind', 0).data;
    const h40 = cache.getFrame('wind', 40).data;
    expect(h0).not.toEqual(h40);
  });

  it('precomputes the active metric in idle time, forward from the current hour', () => {
    const { scheduler, flush } = manualScheduler();
    const cache = new HeatmapFrameCache(fixture(), { createImage: plainImage, pxPerCell: 6, scheduler });
    cache.prefetch('risk', 10);
    expect(cache.cachedFrameCount).toBe(0); // nothing on the main path
    flush();
    for (let h = 0; h <= 48; h += 1) expect(cache.has('risk', h)).toBe(true);
    // …plus the same hour of the other metrics.
    expect(cache.has('wind', 10)).toBe(true);
    expect(cache.has('snow', 10)).toBe(true);
  });

  it('evicts least-recently-used frames beyond the budget and stops after dispose', () => {
    const { scheduler, flush } = manualScheduler();
    const cache = new HeatmapFrameCache(fixture(), { createImage: plainImage, pxPerCell: 6, maxFrames: 5, scheduler });
    for (let h = 0; h < 8; h += 1) cache.getFrame('snow', h);
    expect(cache.cachedFrameCount).toBe(5);
    expect(cache.has('snow', 0)).toBe(false);
    expect(cache.has('snow', 7)).toBe(true);

    cache.prefetch('wind', 0);
    cache.dispose();
    flush();
    expect(cache.cachedFrameCount).toBe(0);
  });

  it('keeps every prefetched hour even when some were cached long ago', () => {
    const { scheduler, flush } = manualScheduler();
    const cache = new HeatmapFrameCache(fixture(), { createImage: plainImage, pxPerCell: 6, maxFrames: 60, scheduler });
    for (let h = 0; h < 4; h += 1) cache.getFrame('risk', h); // oldest entries
    for (let h = 0; h < 49; h += 1) cache.getFrame('wind', h); // fills the budget
    cache.prefetch('risk', 0);
    flush();
    for (let h = 0; h <= 48; h += 1) expect(cache.has('risk', h)).toBe(true);
    expect(cache.cachedFrameCount).toBe(60);
  });
});
