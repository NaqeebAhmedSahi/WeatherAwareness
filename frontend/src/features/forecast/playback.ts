/**
 * Playback has two modes, picked on the timeline:
 * - Trip: drives the truck along the selected route, departure to arrival, in N equal slices of
 *   its distance (N is the Steps setting), so even a trip under an hour shows every change. A step
 *   is held longer while the truck is in High, Severe or No Travel conditions, so the moment it
 *   meets a storm stays on screen.
 * - 48 h: sweeps the whole forecast an hour at a time, to watch the heatmap move.
 * Both walk a list of forecast hours ("frames") built up front.
 */
import { FORECAST_MAX_HOUR } from '../../store/useTripStore';
import type { Route } from '../../types/api';
import { checkpointAtMile, timeAtMile, tripKnots, truckStateAt } from '../map/truck';
import { hourOfTime, timeAtHour } from './forecastTime';

export type PlayMode = 'trip' | 'forecast';

export const PLAY_STEP_OPTIONS = [5, 10, 20, 40, 80] as const;
export const DEFAULT_PLAY_STEPS = 20;
const MIN_STEPS = 2;
const MAX_STEPS = 200;

/** Trip mode: a whole trip plays in about this long at normal pace, spread over its steps (ms). */
export const TRIP_PLAY_MS = 8_000;
/** Trip mode: bounds on one normal step (ms). */
export const STEP_MS = { min: 100, max: 1_000 } as const;
/** Trip mode: a step is held this many times longer, by what the truck is doing. */
export const STEP_HOLD = { high: 2, danger: 3.25, resting: 0.3 } as const;
/** 48 h mode: one forecast hour per tick (ms). */
export const FORECAST_TICK_MS = 400;

const EPS = 1e-9;
const clampHour = (hour: number) => Math.max(0, Math.min(FORECAST_MAX_HOUR, hour));
export const clampSteps = (steps: number) =>
  Number.isFinite(steps) ? Math.max(MIN_STEPS, Math.min(MAX_STEPS, Math.round(steps))) : DEFAULT_PLAY_STEPS;

const FORECAST_FRAMES = Array.from({ length: FORECAST_MAX_HOUR + 1 }, (_, h) => h);

type TripInput = Pick<Route, 'checkpoints' | 'rest_stops'>;

/**
 * Forecast hours at which the truck reaches each of `steps` equal slices of the route, from the
 * departure (mile 0) to the arrival. Rest stops fall between two frames: the clock jumps over them.
 */
export function tripFrames(route: TripInput, originMs: number, steps: number): number[] {
  const knots = tripKnots(route);
  if (knots.length === 0) return [];
  const total = knots[knots.length - 1].mile;
  const n = clampSteps(steps);
  const frames: number[] = [];
  for (let k = 0; k <= n; k += 1) {
    const hour = clampHour(hourOfTime(originMs, timeAtMile(route, (total * k) / n)));
    // Strictly increasing: drops repeats past the 48 h horizon.
    if (frames.length === 0 || hour > frames[frames.length - 1] + EPS) frames.push(hour);
  }
  return frames;
}

/** The hours playback walks through: the route's trip, or the whole forecast hour by hour. */
export function playbackFrames(mode: PlayMode, route: TripInput | null, originMs: number, steps: number): number[] {
  if (mode === 'trip' && route) {
    const frames = tripFrames(route, originMs, steps);
    if (frames.length >= 2) return frames;
  }
  return FORECAST_FRAMES;
}

/**
 * Where Play starts: the current hour when resuming part-way through, else the first frame.
 * `resume` is false when the hour was set on another route than the one about to play.
 */
export const playbackStart = (hour: number, frames: readonly number[], resume = true): number =>
  resume && hour >= frames[0] && hour < frames[frames.length - 1] ? hour : frames[0];

/** The next frame after `hour`, and whether playback ends there. */
export function playbackStep(hour: number, frames: readonly number[]): { next: number; done: boolean } {
  const i = frames.findIndex((h) => h > hour + EPS);
  if (i < 0) return { next: frames[frames.length - 1], done: true };
  return { next: frames[i], done: i === frames.length - 1 };
}

/** How long to show `hour` before the next tick. */
export function playbackDelay(
  mode: PlayMode,
  route: TripInput | null,
  originMs: number,
  hour: number,
  frames: readonly number[],
): number {
  if (mode === 'forecast' || !route) return FORECAST_TICK_MS;
  const base = Math.max(STEP_MS.min, Math.min(STEP_MS.max, TRIP_PLAY_MS / Math.max(1, frames.length - 1)));
  const truck = truckStateAt(route, timeAtHour(originMs, hour));
  if (truck.status === 'resting') return base * STEP_HOLD.resting;
  if (truck.status !== 'driving') return base;
  const level = checkpointAtMile(route, truck.mile)?.risk.level;
  if (level === 'severe' || level === 'no_travel') return base * STEP_HOLD.danger;
  if (level === 'high') return base * STEP_HOLD.high;
  return base;
}
