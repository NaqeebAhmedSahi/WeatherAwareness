/**
 * Frame cache for the corridor heatmap: one RGBA image per (metric, hour), rendered on demand
 * and precomputed during idle time so scrubbing the 0–48 h slider is a cache hit.
 */
import type { HeatmapMetric } from '../../store/useTripStore';
import type { HeatmapResponse } from '../../types/api';
import { HEATMAP_METRICS, HEATMAP_RAMPS, buildRampLut } from './colorRamps';
import type { RampLut } from './colorRamps';
import {
  buildSamplingPlan,
  corridorMask,
  createRasterScratch,
  denseHourGrid,
  imageCorners,
  rasterGeo,
  rasterSize,
  renderRaster,
} from './heatmapRaster';
import type { Corners, RasterGeo, RasterScratch, SamplingPlan } from './heatmapRaster';

type SeriesKey = 'score' | 'wind_mph' | 'rain_in_hr' | 'snow_in_hr';

export const METRIC_SERIES: Record<HeatmapMetric, SeriesKey> = {
  risk: 'score',
  wind: 'wind_mph',
  rain: 'rain_in_hr',
  snow: 'snow_in_hr',
};

/** Whatever the map can upload (ImageData in the browser; a plain object in tests). */
export interface FrameImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type ImageFactory<T extends FrameImage> = (data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) => T;

export interface IdleDeadlineLike {
  timeRemaining: () => number;
}
export type IdleScheduler = (task: (deadline: IdleDeadlineLike) => void) => () => void;

/** requestIdleCallback with a setTimeout fallback (Safari). Returns a cancel function. */
export const scheduleIdle: IdleScheduler = (task) => {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    const id = window.requestIdleCallback(task, { timeout: 400 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(() => {
    const start = performance.now();
    task({ timeRemaining: () => Math.max(0, 8 - (performance.now() - start)) });
  }, 16);
  return () => clearTimeout(id);
};

export interface FrameCacheOptions<T extends FrameImage> {
  createImage: ImageFactory<T>;
  /** Max cached frames (LRU). ~370 KB each for a typical 500-mile corridor. */
  maxFrames?: number;
  pxPerCell?: number;
  maxSide?: number;
  /** Smoothing blur radius as a fraction of a cell (0 = pure bilinear). */
  blurCells?: number;
  scheduler?: IdleScheduler;
}

export class HeatmapFrameCache<T extends FrameImage = FrameImage> {
  readonly geo: RasterGeo;
  readonly width: number;
  readonly height: number;
  readonly corners: Corners;
  readonly hourCount: number;

  private readonly heatmap: HeatmapResponse;
  private readonly mask: Uint8Array;
  private readonly createImage: ImageFactory<T>;
  private readonly maxFrames: number;
  private readonly scheduler: IdleScheduler;
  private readonly blurRadius: number;
  private plan: SamplingPlan | null = null;
  private scratch: RasterScratch | null = null;
  private readonly dense = new Map<HeatmapMetric, Float32Array>();
  private readonly luts = new Map<HeatmapMetric, RampLut>();
  /** Insertion-ordered → oldest first, for LRU eviction. */
  private readonly frames = new Map<string, T>();
  private cancelPrefetch: (() => void) | null = null;
  private disposed = false;

  constructor(heatmap: HeatmapResponse, options: FrameCacheOptions<T>) {
    this.heatmap = heatmap;
    this.hourCount = heatmap.hour_count;
    this.geo = rasterGeo(heatmap.grid);
    const size = rasterSize(this.geo, { pxPerCell: options.pxPerCell, maxSide: options.maxSide });
    this.width = size.width;
    this.height = size.height;
    this.corners = imageCorners(this.geo);
    const pxPerCellActual = this.width / (heatmap.grid.cols + 2 * this.geo.pad);
    this.blurRadius = Math.round((options.blurCells ?? 0.45) * pxPerCellActual);
    this.mask = corridorMask(heatmap.grid, heatmap.cells);
    this.createImage = options.createImage;
    this.maxFrames = options.maxFrames ?? 120;
    this.scheduler = options.scheduler ?? scheduleIdle;
  }

  get cachedFrameCount(): number {
    return this.frames.size;
  }

  has(metric: HeatmapMetric, hour: number): boolean {
    return this.frames.has(key(metric, hour));
  }

  /** Cached frame, rendering it synchronously on a miss (a few ms for a typical corridor). */
  getFrame(metric: HeatmapMetric, hour: number): T {
    const h = this.clampHour(hour);
    const k = key(metric, h);
    const hit = this.frames.get(k);
    if (hit) {
      // Refresh LRU position.
      this.frames.delete(k);
      this.frames.set(k, hit);
      return hit;
    }
    const frame = this.render(metric, h);
    this.frames.set(k, frame);
    this.evict();
    return frame;
  }

  /**
   * Fill the cache for `metric` in idle time: forward from `fromHour` (the play direction) then
   * the hours before it, then the same hour of the other metrics so switching metric is instant.
   */
  prefetch(metric: HeatmapMetric, fromHour: number): void {
    this.cancelPrefetch?.();
    const start = this.clampHour(fromHour);
    const queue: [HeatmapMetric, number][] = [];
    for (let h = start; h < this.hourCount; h += 1) queue.push([metric, h]);
    for (let h = 0; h < start; h += 1) queue.push([metric, h]);
    for (const other of HEATMAP_METRICS) if (other !== metric) queue.push([other, start]);
    // Never queue more than the cache can keep, or the tail would evict the head.
    queue.length = Math.min(queue.length, this.maxFrames);

    const step = (deadline: { timeRemaining: () => number }) => {
      if (this.disposed) return;
      while (queue.length && deadline.timeRemaining() > 2) {
        const [m, h] = queue.shift()!;
        // A hit just refreshes its LRU slot, so frames queued here outlive older, unrelated ones.
        this.getFrame(m, h);
      }
      this.cancelPrefetch = queue.length ? this.scheduler(step) : null;
    };
    this.cancelPrefetch = this.scheduler(step);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPrefetch?.();
    this.cancelPrefetch = null;
    this.frames.clear();
    this.dense.clear();
    this.luts.clear();
    this.plan = null;
    this.scratch = null;
  }

  private clampHour(hour: number): number {
    return Math.max(0, Math.min(this.hourCount - 1, Math.round(hour)));
  }

  private render(metric: HeatmapMetric, hour: number): T {
    this.plan ??= buildSamplingPlan(this.geo, this.mask, this.width, this.height);
    this.scratch ??= createRasterScratch(this.width, this.height);
    let dense = this.dense.get(metric);
    if (!dense) {
      const { grid, cells, hour_count: hours } = this.heatmap;
      dense = denseHourGrid(grid, cells, this.heatmap[METRIC_SERIES[metric]], hours);
      this.dense.set(metric, dense);
    }
    let lut = this.luts.get(metric);
    if (!lut) {
      lut = buildRampLut(HEATMAP_RAMPS[metric]);
      this.luts.set(metric, lut);
    }
    const rc = this.geo.rows * this.geo.cols;
    const slice = dense.subarray(hour * rc, (hour + 1) * rc);
    const data = new Uint8ClampedArray(this.width * this.height * 4);
    renderRaster(this.plan, slice, lut, data, this.blurRadius, this.scratch);
    return this.createImage(data, this.width, this.height);
  }

  private evict(): void {
    while (this.frames.size > this.maxFrames) {
      const oldest = this.frames.keys().next().value;
      if (oldest === undefined) break;
      this.frames.delete(oldest);
    }
  }
}

const key = (metric: HeatmapMetric, hour: number) => `${metric}:${hour}`;
