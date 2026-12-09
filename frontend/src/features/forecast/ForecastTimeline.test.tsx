import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import { usePrefsStore } from '../../store/usePrefsStore';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeResponse } from '../../types/api';
import { ForecastTimeline } from './ForecastTimeline';
import { forecastOriginMs, hourOfTime, keyTarget } from './forecastTime';

const result = sample as unknown as AnalyzeResponse;
const other = result.routes.find((r) => r.id !== result.recommendation.route_id)!;
const origin = forecastOriginMs(result.trip.departure_time);

describe('ForecastTimeline playback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTripStore.setState({ result, selectedRouteId: other.id, forecastHour: 0, isPlaying: false, heatmap: null });
    usePrefsStore.setState({ playMode: 'trip', playSteps: 20 });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useTripStore.getState().clearResult();
  });

  it('drives a non-recommended route from departure to arrival, then offers a replay', () => {
    render(<ForecastTimeline />);
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast' }));

    act(() => vi.advanceTimersByTime(1_000));
    const midway = useTripStore.getState().forecastHour;
    expect(midway).toBeGreaterThan(0);
    expect(useTripStore.getState().isPlaying).toBe(true);

    act(() => vi.advanceTimersByTime(120_000));
    const s = useTripStore.getState();
    expect(s.isPlaying).toBe(false);
    expect(s.forecastHour).toBeCloseTo(hourOfTime(origin, other.arrival_time), 5);
    expect(screen.getByRole('button', { name: 'Replay forecast' })).toBeInTheDocument();
  });

  it('Play on another route after finishing one starts that route at its departure', () => {
    render(<ForecastTimeline />);
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast' }));
    act(() => vi.advanceTimersByTime(120_000));
    expect(useTripStore.getState().isPlaying).toBe(false);

    const recommended = result.routes.find((r) => r.id === result.recommendation.route_id)!;
    act(() => useTripStore.getState().selectRoute(recommended.id));
    // The hour is inside the new route's trip, but it was reached on the other route.
    expect(useTripStore.getState().forecastHour).toBeLessThan(hourOfTime(origin, recommended.arrival_time));
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast' }));
    expect(useTripStore.getState().forecastHour).toBeCloseTo(hourOfTime(origin, recommended.departure_time), 5);
  });

  it('switching route while playing carries on along the new route', () => {
    render(<ForecastTimeline />);
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast' }));
    act(() => vi.advanceTimersByTime(500));
    const recommended = result.routes.find((r) => r.id === result.recommendation.route_id)!;
    act(() => useTripStore.getState().selectRoute(recommended.id));
    act(() => vi.advanceTimersByTime(120_000));
    expect(useTripStore.getState().forecastHour).toBeCloseTo(hourOfTime(origin, recommended.arrival_time), 5);
  });

  it('moves the truck in as many equal steps as picked', () => {
    render(<ForecastTimeline />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Trip steps' }), { target: { value: '5' } });
    expect(usePrefsStore.getState().playSteps).toBe(5);
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast' }));
    const seen = new Set<number>([useTripStore.getState().forecastHour]);
    for (let i = 0; i < 400 && useTripStore.getState().isPlaying; i += 1) {
      act(() => vi.advanceTimersByTime(50));
      seen.add(useTripStore.getState().forecastHour);
    }
    expect(seen.size).toBe(6); // departure + 5 steps
    expect(useTripStore.getState().forecastHour).toBeCloseTo(hourOfTime(origin, other.arrival_time), 5);
  });

  it('the 48 h toggle sweeps the whole forecast hour by hour', () => {
    render(<ForecastTimeline />);
    fireEvent.click(screen.getByRole('radio', { name: 'Whole 48-hour forecast' }));
    expect(usePrefsStore.getState().playMode).toBe('forecast');
    expect(screen.queryByRole('combobox', { name: 'Trip steps' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast' }));
    act(() => vi.advanceTimersByTime(1_000));
    expect(useTripStore.getState().forecastHour).toBe(2);
    act(() => vi.advanceTimersByTime(60_000));
    expect(useTripStore.getState().forecastHour).toBe(48);
    expect(screen.getByRole('button', { name: 'Replay forecast' })).toBeInTheDocument();
  });
});

describe('ForecastTimeline slider keys', () => {
  it('moves on a 15-minute grid from any hour, and by 6 h a page', () => {
    expect(keyTarget('ArrowRight', 2, 48)).toBe(2.25);
    expect(keyTarget('ArrowRight', 2.1, 48)).toBe(2.25);
    expect(keyTarget('ArrowLeft', 2.1, 48)).toBe(2);
    expect(keyTarget('ArrowLeft', 2, 48)).toBe(1.75);
    expect(keyTarget('PageUp', 2.1, 48)).toBeCloseTo(8.1, 9);
    expect(keyTarget('End', 2, 48)).toBe(48);
    expect(keyTarget('a', 2, 48)).toBeNull();
  });

  afterEach(() => {
    cleanup();
    useTripStore.getState().clearResult();
  });

  it('pauses playback and steps the hour from the keyboard', () => {
    useTripStore.setState({ result, selectedRouteId: other.id, forecastHour: 3.1, isPlaying: true, heatmap: null });
    render(<ForecastTimeline />);
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' });
    expect(useTripStore.getState()).toMatchObject({ forecastHour: 3.25, isPlaying: false });
  });
});
