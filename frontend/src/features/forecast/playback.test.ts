import { describe, expect, it } from 'vitest';
import type { Checkpoint, RestStop, RiskLevel } from '../../types/api';
import {
  DEFAULT_PLAY_STEPS,
  FORECAST_TICK_MS,
  STEP_HOLD,
  STEP_MS,
  clampSteps,
  playbackDelay,
  playbackFrames,
  playbackStart,
  playbackStep,
  tripFrames,
} from './playback';

const ORIGIN = Date.parse('2026-12-09T09:00:00Z');
const iso = (hours: number) => new Date(ORIGIN + hours * 3_600_000).toISOString();
const cp = (mile: number, etaH: number, level: RiskLevel, start: number, end: number) =>
  ({ mile, eta: iso(etaH), segment_start_mi: start, segment_end_mi: end, risk: { level } }) as unknown as Checkpoint;

// Departs at +0.25 h, 0 → 100 → 200 mi, No Travel around mile 100, a 30-min break at mile 150
// (+2.75 to +3.25 h), arrives at +4.25 h.
const route = {
  checkpoints: [cp(0, 0.25, 'low', 0, 50), cp(100, 2, 'no_travel', 50, 125), cp(200, 4.25, 'high', 125, 200)],
  rest_stops: [
    { kind: 'break_30m', mile: 150, lat: 40, lng: -105, start_time: iso(2.75), end_time: iso(3.25) } satisfies RestStop,
  ],
};

// A trip under an hour: 40 mi from +0.25 h to +0.75 h.
const short = { checkpoints: [cp(0, 0.25, 'low', 0, 20), cp(40, 0.75, 'high', 20, 40)], rest_stops: [] };

const walk = (start: number, frames: number[]) => {
  let hour = start;
  let ticks = 0;
  for (let done = false; !done && ticks < 1000; ticks += 1) ({ next: hour, done } = playbackStep(hour, frames));
  return { hour, ticks };
};

describe('trip frames', () => {
  it('cuts the route into equal slices of distance, departure to arrival', () => {
    // Miles 0, 50, 100, 150, 200. Mile 150 is reached as the break starts, and the clock then
    // jumps over the break to the arrival.
    expect(tripFrames(route, ORIGIN, 4)).toEqual([0.25, 1.125, 2, 2.75, 4.25]);
    expect(tripFrames(route, ORIGIN, 2)).toEqual([0.25, 2, 4.25]);
  });

  it('gives a trip under an hour as many steps as asked', () => {
    const frames = tripFrames(short, ORIGIN, 10);
    expect(frames).toHaveLength(11);
    expect(frames[0]).toBeCloseTo(0.25, 9);
    expect(frames[10]).toBeCloseTo(0.75, 9);
    expect(frames[1] - frames[0]).toBeCloseTo(0.05, 9); // 3 minutes, 4 miles
  });

  it('keeps the step count within bounds', () => {
    expect(clampSteps(0)).toBe(2);
    expect(clampSteps(10.4)).toBe(10);
    expect(clampSteps(10_000)).toBe(200);
    expect(clampSteps(Number.NaN)).toBe(DEFAULT_PLAY_STEPS);
  });

  it('plays the whole forecast hour by hour in 48 h mode, or without a route', () => {
    const hourly = Array.from({ length: 49 }, (_, h) => h);
    expect(playbackFrames('forecast', route, ORIGIN, 10)).toEqual(hourly);
    expect(playbackFrames('trip', null, ORIGIN, 10)).toEqual(hourly);
    expect(playbackFrames('trip', route, ORIGIN, 4)).toEqual([0.25, 1.125, 2, 2.75, 4.25]);
  });
});

describe('playback stepping', () => {
  const frames = tripFrames(route, ORIGIN, 4);

  it('starts at departure unless resuming part-way through the same trip', () => {
    expect(playbackStart(0, frames)).toBe(0.25);
    expect(playbackStart(1.5, frames)).toBe(1.5);
    expect(playbackStart(4.25, frames)).toBe(0.25); // finished: replay
    expect(playbackStart(30, frames)).toBe(0.25);
    expect(playbackStart(1.5, frames, false)).toBe(0.25); // hour set on another route
  });

  it('moves frame by frame and stops exactly at arrival', () => {
    expect(playbackStep(1.5, frames)).toEqual({ next: 2, done: false });
    expect(playbackStep(2.75, frames)).toEqual({ next: 4.25, done: true });
    expect(walk(0.25, frames)).toEqual({ hour: 4.25, ticks: 4 });
    expect(walk(0.25, tripFrames(short, ORIGIN, 10))).toEqual({ hour: 0.75, ticks: 10 });
  });

  it('runs to +48 h in 48 h mode', () => {
    const hourly = playbackFrames('forecast', null, ORIGIN, 10);
    expect(playbackStep(3.5, hourly)).toEqual({ next: 4, done: false });
    expect(walk(0, hourly)).toEqual({ hour: 48, ticks: 48 });
  });
});

describe('playback pace', () => {
  const frames40 = tripFrames(route, ORIGIN, 40);
  const base = 8_000 / 40;

  it('holds a step longer in dangerous conditions and hurries through rest stops', () => {
    expect(playbackDelay('trip', route, ORIGIN, 0.5, frames40)).toBe(base); // mile ~14, Low
    expect(playbackDelay('trip', route, ORIGIN, 2, frames40)).toBe(base * STEP_HOLD.danger); // No Travel
    expect(playbackDelay('trip', route, ORIGIN, 3, frames40)).toBe(base * STEP_HOLD.resting); // on the break
    expect(playbackDelay('trip', route, ORIGIN, 3.75, frames40)).toBe(base * STEP_HOLD.high); // mile ~175
  });

  it('gives fewer steps more time each, within bounds', () => {
    expect(playbackDelay('trip', route, ORIGIN, 0.5, tripFrames(route, ORIGIN, 10))).toBe(800);
    expect(playbackDelay('trip', route, ORIGIN, 0.5, tripFrames(route, ORIGIN, 5))).toBe(STEP_MS.max);
    expect(playbackDelay('trip', route, ORIGIN, 0.5, tripFrames(route, ORIGIN, 200))).toBe(STEP_MS.min);
  });

  it('ticks hourly at a steady pace in 48 h mode', () => {
    expect(playbackDelay('forecast', route, ORIGIN, 2, frames40)).toBe(FORECAST_TICK_MS);
    expect(playbackDelay('trip', null, ORIGIN, 2, frames40)).toBe(FORECAST_TICK_MS);
  });
});
