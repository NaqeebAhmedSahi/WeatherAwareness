import { describe, expect, it } from 'vitest';
import analyzeSample from '../../mocks/analyze.sample.json';
import { formatDayTime, formatTime } from '../../lib/format';
import type { AnalyzeResponse, DepartureSuggestion } from '../../types/api';
import { clockLabel, departureSuggestionCopy } from './departureSuggestion';

const sample = analyzeSample as unknown as AnalyzeResponse;
const leaving = '2026-12-10T15:00:00Z';
const withSuggestion = (s: DepartureSuggestion | null | undefined): AnalyzeResponse => ({
  ...sample,
  trip: { ...sample.trip, departure_time: leaving },
  departure_suggestion: s,
});

describe('departureSuggestionCopy', () => {
  it('is null while a route is clear (or from older servers)', () => {
    expect(departureSuggestionCopy(withSuggestion(null))).toBeNull();
    expect(departureSuggestionCopy(withSuggestion(undefined))).toBeNull();
  });

  it('names the time, the wait and the route that clears', () => {
    const at = '2026-12-10T18:30:00Z';
    const route = sample.routes[1];
    const copy = departureSuggestionCopy(
      withSuggestion({ departure_time: at, wait_min: 210, route_id: route.id, high_miles: 12.5, searched_hours: 24 }),
    )!;
    const when = clockLabel(at, leaving);
    expect(copy.departure).toBe(at);
    expect(copy.title).toBe(`Wait until ${when} for a safer route`);
    expect(copy.body).toContain('Leave 3h 30m later');
    expect(copy.body).toContain(`${route.name} avoids them, with 12.5 mi of High risk left.`);
    expect(copy.action).toBe(`Show the trip leaving at ${when}`);
  });

  it('says when the route has no High risk left', () => {
    const copy = departureSuggestionCopy(
      withSuggestion({
        departure_time: '2026-12-10T16:00:00Z',
        wait_min: 60,
        route_id: sample.routes[0].id,
        high_miles: 0,
        searched_hours: 24,
      }),
    )!;
    expect(copy.body).toMatch(/avoids them and has no High-risk weather\.$/);
  });

  it('says so when nothing clears within the search', () => {
    const copy = departureSuggestionCopy(
      withSuggestion({ departure_time: null, wait_min: null, route_id: null, high_miles: null, searched_hours: 24 }),
    )!;
    expect(copy.departure).toBeNull();
    expect(copy.action).toBeNull();
    expect(copy.title).toBe('No clear departure in the next 24 h');
    expect(copy.body).toContain('every 15 min for 24 h');
  });
});

describe('clockLabel', () => {
  it('adds the weekday only on another day', () => {
    const from = new Date(2026, 11, 10, 9, 0).toISOString();
    const sameDay = new Date(2026, 11, 10, 18, 30).toISOString();
    const nextDay = new Date(2026, 11, 11, 2, 15).toISOString();
    expect(clockLabel(sameDay, from)).toBe(formatTime(sameDay));
    expect(clockLabel(nextDay, from)).toBe(formatDayTime(nextDay));
  });
});
