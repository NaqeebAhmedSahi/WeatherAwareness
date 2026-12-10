import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import analyzeSample from '../mocks/analyze.sample.json';
import heatmapSample from '../mocks/heatmap.sample.json';
import type { AnalyzeRequest, AnalyzeResponse, HeatmapResponse } from '../types/api';

vi.mock('../lib/api', async (importActual) => {
  const actual = await importActual<typeof import('../lib/api')>();
  return { ...actual, analyzeTrip: vi.fn(), fetchHeatmap: vi.fn() };
});

const { ApiError, analyzeTrip, fetchHeatmap } = await import('../lib/api');
const { useTripStore } = await import('./useTripStore');
const { openingForecastHour } = await import('../features/forecast/stormEncounter');
const { useWeatherSourceStore } = await import('./useWeatherSourceStore');

const sample = analyzeSample as unknown as AnalyzeResponse;
const heatmap = heatmapSample as unknown as HeatmapResponse;
const analyzeMock = vi.mocked(analyzeTrip);
const heatmapMock = vi.mocked(fetchHeatmap);

/** A promise the test settles by hand, honouring the request's abort signal like fetch does. */
function deferred<T>(signal?: AbortSignal) {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  signal?.addEventListener('abort', () => reject(new ApiError('aborted', 'Request was cancelled.')));
  return { promise, resolve, reject };
}

const initial = useTripStore.getState();
const initialWeather = useWeatherSourceStore.getState();
beforeEach(() => {
  useTripStore.getState().clearResult();
  useTripStore.setState(initial, true);
  useWeatherSourceStore.setState(initialWeather, true);
  localStorage.clear();
});
afterEach(() => vi.resetAllMocks());

describe('analyze', () => {
  it('opens the forecast where the fastest route meets the simulated storm, Play still from departure', async () => {
    analyzeMock.mockResolvedValue(sample);
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    const { forecastHour, hourRouteId } = useTripStore.getState();
    expect(forecastHour).toBe(openingForecastHour(sample, 48));
    expect(forecastHour).toBeGreaterThan(0);
    expect(hourRouteId).toBeNull(); // not set on any route: Play starts at the departure
  });
});

describe('heatmap request', () => {
  it('sends every simulated storm, or the single scenario from older servers', async () => {
    const storms = [sample.scenario!, { ...sample.scenario!, center: [-108.9, 39.2] as [number, number], route_id: 'B' }];
    analyzeMock.mockResolvedValueOnce({ ...sample, storms });
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    expect(heatmapMock.mock.calls.at(-1)![0].storms).toEqual(storms);

    analyzeMock.mockResolvedValueOnce({ ...sample, storms: undefined, load_lb: 1 } as AnalyzeResponse);
    await useTripStore.getState().analyze({ ...sample.trip, load_lb: 1 });
    expect(heatmapMock.mock.calls.at(-1)![0].storms).toEqual([sample.scenario]);
  });
});

describe('heatmap request', () => {
  it('sends every simulated storm', async () => {
    const storms = [sample.scenario!, { ...sample.scenario!, route_id: 'B', center: [-108, 39] as [number, number] }];
    analyzeMock.mockResolvedValue({ ...sample, storms });
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    expect(heatmapMock.mock.calls.at(-1)![0].storms).toEqual(storms);
  });
});

describe('reanalyze', () => {
  it('re-runs the trip on screen, not a newer request that failed', async () => {
    analyzeMock.mockResolvedValueOnce(sample);
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });

    const failed: AnalyzeRequest = { ...sample.trip, load_lb: 79000, departure_time: '2027-01-01T00:00:00Z' };
    analyzeMock.mockRejectedValueOnce(new ApiError('routing_unavailable', 'Busy', 503));
    await useTripStore.getState().analyze(failed);
    expect(useTripStore.getState().analyzeStatus).toBe('error');
    expect(useTripStore.getState().result).toBe(sample); // the old result stays on screen

    analyzeMock.mockResolvedValueOnce(sample);
    await useTripStore.getState().reanalyze({ sample_interval_mi: 10 });

    const sent = analyzeMock.mock.calls.at(-1)![0];
    expect(sent).toEqual({ ...sample.trip, sample_interval_mi: 10 });
    expect(sent.load_lb).toBe(sample.trip.load_lb);
    expect(sent.departure_time).toBe(sample.trip.departure_time);
  });

  it('falls back to the last request when nothing is on screen yet', async () => {
    const req: AnalyzeRequest = { ...sample.trip };
    analyzeMock.mockRejectedValueOnce(new ApiError('network_error', 'Offline'));
    await useTripStore.getState().analyze(req);

    analyzeMock.mockResolvedValueOnce(sample);
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().reanalyze({ apply_hos: true });
    expect(analyzeMock.mock.calls.at(-1)![0]).toEqual({ ...req, apply_hos: true });
  });
});

describe('heatmap loading', () => {
  it('is not left loading when a newer analyze fails', async () => {
    analyzeMock.mockResolvedValueOnce(sample);
    let pending!: ReturnType<typeof deferred<HeatmapResponse>>;
    heatmapMock.mockImplementationOnce((_req, signal) => {
      pending = deferred<HeatmapResponse>(signal);
      return pending.promise;
    });
    await useTripStore.getState().analyze({ ...sample.trip });
    expect(useTripStore.getState().heatmapStatus).toBe('loading');

    analyzeMock.mockRejectedValueOnce(new ApiError('validation_error', 'Bad input', 400));
    await useTripStore.getState().analyze({ ...sample.trip, load_lb: 1 });

    // The heatmap of the result still on screen finishes instead of hanging in "loading".
    pending.resolve(heatmap);
    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('success'));
    expect(useTripStore.getState().heatmap).toBe(heatmap);
  });

  it('drops a superseded heatmap once a different result replaces it', async () => {
    const heavier: AnalyzeResponse = { ...sample, trip: { ...sample.trip, load_lb: 79000 } };
    analyzeMock.mockResolvedValueOnce(sample).mockResolvedValueOnce(heavier);
    let first!: ReturnType<typeof deferred<HeatmapResponse>>;
    heatmapMock
      .mockImplementationOnce((_req, signal) => {
        first = deferred<HeatmapResponse>(signal);
        return first.promise;
      })
      .mockResolvedValueOnce(heatmap);

    await useTripStore.getState().analyze({ ...sample.trip });
    await useTripStore.getState().analyze({ ...heavier.trip });

    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('success'));
    expect(heatmapMock).toHaveBeenCalledTimes(2);
    expect(heatmapMock.mock.calls[0][1]?.aborted).toBe(true);
    expect(heatmapMock.mock.calls[1][0].load_lb).toBe(79000);
    expect(useTripStore.getState().heatmapError).toBeNull();
  });

  it('keeps the heatmap and slider when only the sample interval changes', async () => {
    analyzeMock.mockResolvedValue(sample); // same routes, departure, load and scenario
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('success'));
    useTripStore.getState().setForecastHour(12);

    await useTripStore.getState().reanalyze({ sample_interval_mi: 10 });

    expect(heatmapMock).toHaveBeenCalledTimes(1);
    expect(useTripStore.getState().heatmap).toBe(heatmap);
    expect(useTripStore.getState().heatmapStatus).toBe('success');
    expect(useTripStore.getState().forecastHour).toBe(12);
  });

  it('refetches after a failed heatmap even when the trip is unchanged', async () => {
    analyzeMock.mockResolvedValue(sample);
    heatmapMock.mockRejectedValueOnce(new ApiError('weather_unavailable', 'Busy', 502)).mockResolvedValueOnce(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('error'));

    await useTripStore.getState().reanalyze({ sample_interval_mi: 10 });
    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('success'));
    expect(heatmapMock).toHaveBeenCalledTimes(2);
  });
});

describe('weather source', () => {
  const KEY = 'abcDEF0123456789abcdef0123456789';
  /** The response a server gives for `provider` (same routes, so only the source differs). */
  const servedBy = (provider: string): AnalyzeResponse => ({ ...sample, trip: { ...sample.trip, weather_provider: provider } });
  const useSource = (provider: string, keys: Record<string, string> = {}) =>
    useWeatherSourceStore.getState().save(provider, keys);

  it('asks for the saved source, also when re-running a trip that used another one', async () => {
    useSource('met-norway');
    analyzeMock.mockResolvedValueOnce(servedBy('met-norway'));
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    expect(analyzeMock.mock.calls[0][0].weather_provider).toBe('met-norway');
    expect(heatmapMock.mock.calls[0][0].weather_provider).toBe('met-norway');

    useSource('weatherapi', { weatherapi: KEY });
    analyzeMock.mockResolvedValueOnce(servedBy('weatherapi'));
    await useTripStore.getState().reanalyze({ sample_interval_mi: 10 });
    expect(analyzeMock.mock.calls[1][0]).toMatchObject({ weather_provider: 'weatherapi', sample_interval_mi: 10 });
    // The key is the API client's business: it never sits in the store's requests.
    expect(JSON.stringify(useTripStore.getState().lastRequest)).not.toContain(KEY);
  });

  it('fetches the heatmap again when the source changes, even for the same routes', async () => {
    analyzeMock.mockResolvedValueOnce(servedBy('auto'));
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('success'));

    useSource('met-norway');
    analyzeMock.mockResolvedValueOnce(servedBy('met-norway'));
    await useTripStore.getState().refreshWeather();
    await vi.waitFor(() => expect(heatmapMock).toHaveBeenCalledTimes(2));
    expect(heatmapMock.mock.calls[1][0].weather_provider).toBe('met-norway');
  });

  it('fetches the heatmap again when only the key changes', async () => {
    useSource('weatherapi', { weatherapi: KEY });
    analyzeMock.mockResolvedValue(servedBy('weatherapi'));
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    await vi.waitFor(() => expect(useTripStore.getState().heatmapStatus).toBe('success'));

    useSource('weatherapi', { weatherapi: `${KEY}x` });
    await useTripStore.getState().refreshWeather();
    await vi.waitFor(() => expect(heatmapMock).toHaveBeenCalledTimes(2));
  });

  it('restarts a re-run in flight with the new source, keeping its change', async () => {
    analyzeMock.mockResolvedValueOnce(servedBy('auto'));
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });

    analyzeMock.mockImplementationOnce((_req, signal) => deferred<AnalyzeResponse>(signal).promise);
    void useTripStore.getState().reanalyze({ sample_interval_mi: 50 });
    useSource('open-meteo');
    analyzeMock.mockResolvedValueOnce(servedBy('open-meteo'));
    await useTripStore.getState().refreshWeather();

    expect(analyzeMock.mock.calls[1][1]?.aborted).toBe(true);
    expect(analyzeMock.mock.calls[2][0]).toMatchObject({ sample_interval_mi: 50, weather_provider: 'open-meteo' });
    expect(useTripStore.getState().result?.trip.weather_provider).toBe('open-meteo');
  });

  it('does nothing when no trip is on screen', async () => {
    await useTripStore.getState().refreshWeather();
    expect(analyzeMock).not.toHaveBeenCalled();
  });
});

describe('leaveAt (the suggested wait)', () => {
  const later = '2026-12-10T23:30:00Z';
  const timedFor = '2026-12-10T19:15:00Z';

  it('re-plans at the suggested time with the same storm clock, and can go back', async () => {
    const first: AnalyzeResponse = { ...sample, trip: { ...sample.trip, storm_timed_for: timedFor } };
    const echo = (req: AnalyzeRequest): AnalyzeResponse => ({
      ...first,
      trip: { ...first.trip, departure_time: req.departure_time, storm_timed_for: req.storm_timed_for ?? null },
      generated_at: `${req.departure_time}-run`,
    });
    analyzeMock.mockImplementation(async (req) => echo(req));
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...first.trip });
    const original = useTripStore.getState().result!.trip.departure_time;

    await useTripStore.getState().leaveAt(later);
    const sent = analyzeMock.mock.calls.at(-1)![0];
    expect(sent.departure_time).toBe(later);
    expect(sent.storm_timed_for).toBe(timedFor);
    expect(useTripStore.getState().result!.trip.departure_time).toBe(later);
    expect(useTripStore.getState().suggestedFrom).toBe(original);

    // A re-run at the same departure (new interval) keeps the way back.
    await useTripStore.getState().reanalyze({ sample_interval_mi: 50 });
    expect(useTripStore.getState().suggestedFrom).toBe(original);

    await useTripStore.getState().backToOriginalDeparture();
    expect(analyzeMock.mock.calls.at(-1)![0].departure_time).toBe(original);
    expect(analyzeMock.mock.calls.at(-1)![0].storm_timed_for).toBe(timedFor);
    expect(useTripStore.getState().suggestedFrom).toBeNull();
  });

  it('keeps no way back when the re-run fails', async () => {
    analyzeMock.mockResolvedValueOnce(sample);
    heatmapMock.mockResolvedValue(heatmap);
    await useTripStore.getState().analyze({ ...sample.trip });
    analyzeMock.mockRejectedValueOnce(new ApiError('weather_unavailable', 'No weather.'));
    await useTripStore.getState().leaveAt(later);
    expect(useTripStore.getState().suggestedFrom).toBeNull();
    expect(useTripStore.getState().result).toBe(sample);
  });
});
