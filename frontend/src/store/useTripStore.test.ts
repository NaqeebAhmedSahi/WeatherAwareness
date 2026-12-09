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
beforeEach(() => {
  useTripStore.getState().clearResult();
  useTripStore.setState(initial, true);
});
afterEach(() => vi.resetAllMocks());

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
