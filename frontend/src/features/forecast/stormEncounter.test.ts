import { describe, expect, it } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import type { AnalyzeResponse } from '../../types/api';
import { timeAtMile } from '../map/truck';
import { forecastOriginMs, hourOfTime } from './forecastTime';
import { openingForecastHour, stormEncounter, stormHasPassed } from './stormEncounter';

const result = sample as unknown as AnalyzeResponse;
const H = 3_600_000;
const fastest = result.routes.reduce((a, b) => (b.total_duration_min < a.total_duration_min ? b : a));
const reached = timeAtMile(fastest, fastest.distance_mi / 2);
const withPeak = (shiftH: number): AnalyzeResponse => ({
  ...result,
  scenario: { ...result.scenario!, peak_time: new Date(Date.parse(result.scenario!.peak_time) + shiftH * H).toISOString() },
});

describe('storm encounter', () => {
  it('finds when the fastest route reaches the storm centre', () => {
    const e = stormEncounter(result.scenario!, result.routes)!;
    expect(e.reachedMs).toBe(reached);
    expect(e.lateH).toBeCloseTo((reached - Date.parse(result.scenario!.peak_time)) / H, 9);
  });

  it('opens the timeline at that hour while the storm is on', () => {
    const hour = openingForecastHour(result, 48);
    expect(hour).toBe(Math.round(hourOfTime(forecastOriginMs(result.trip.departure_time), reached)));
    expect(hour).toBeGreaterThan(0);
  });

  it('opens at departure without a storm, or once it has passed', () => {
    expect(openingForecastHour({ ...result, scenario: null }, 48)).toBe(0);
    const passed = withPeak(-20);
    expect(stormHasPassed(passed.scenario!, stormEncounter(passed.scenario!, passed.routes)!)).toBe(true);
    expect(openingForecastHour(passed, 48)).toBe(0);
  });
});
