import { describe, expect, it } from 'vitest';
import { compassPoint, forecastOriginMs, forecastValueText, formatHourOffset, hourOfTime, timeAtHour } from './forecastTime';

describe('forecast clock', () => {
  it('uses the heatmap start, else departure floored to the hour', () => {
    expect(forecastOriginMs('2026-12-09T15:20:00Z', '2026-12-09T15:00:00Z')).toBe(Date.parse('2026-12-09T15:00:00Z'));
    expect(forecastOriginMs('2026-12-09T15:20:00Z')).toBe(Date.parse('2026-12-09T15:00:00Z'));
  });

  it('converts between hours and timestamps', () => {
    const origin = Date.parse('2026-12-09T09:00:00Z');
    expect(timeAtHour(origin, 6)).toBe(Date.parse('2026-12-09T15:00:00Z'));
    expect(hourOfTime(origin, '2026-12-09T13:30:00Z')).toBeCloseTo(4.5);
  });

  it('speaks the slider value for screen readers', () => {
    const origin = Date.parse('2026-12-09T09:00:00Z');
    expect(forecastValueText(origin, 6)).toMatch(/^Departure plus 6 hours, /);
    expect(forecastValueText(origin, 1)).toMatch(/^Departure plus 1 hour, /);
    expect(forecastValueText(origin, 0)).toMatch(/^Departure, /);
    // Trip playback moves in 15-minute steps.
    expect(forecastValueText(origin, 6.25)).toMatch(/^Departure plus 6 hours 15 minutes, /);
    expect(forecastValueText(origin, 0.5)).toMatch(/^Departure plus 30 minutes, /);
  });

  it('writes hour offsets, with minutes during playback', () => {
    expect(formatHourOffset(0)).toBe('+0 h');
    expect(formatHourOffset(6)).toBe('+6 h');
    expect(formatHourOffset(6.25)).toBe('+6 h 15 m');
    expect(formatHourOffset(9.999)).toBe('+10 h');
  });

  it('names compass points', () => {
    expect(compassPoint(70)).toBe('ENE');
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(359)).toBe('N');
    expect(compassPoint(-90)).toBe('W');
  });
});
