import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import analyzeSample from '../mocks/analyze.sample.json';
import { useWeatherSourceStore } from '../store/useWeatherSourceStore';
import type { AnalyzeRequest, AnalyzeResponse, HeatmapRequest } from '../types/api';
import { ApiError, WEATHER_KEY_HEADER, analyzeTrip, fetchHeatmap, fetchWeatherProviders, testWeatherKey } from './api';

const KEY = 'abcDEF0123456789abcdef0123456789';
const trip = (analyzeSample as unknown as AnalyzeResponse).trip;
const analyzeBody = (weather_provider: string): AnalyzeRequest => ({ ...trip, weather_provider });
const heatmapBody = (weather_provider: string): HeatmapRequest => ({
  routes: [[[-104.98, 39.74], [-111.89, 40.76]]],
  departure_time: trip.departure_time,
  load_lb: trip.load_lb,
  scenario: null,
  weather_provider,
});

const fetchMock = vi.fn<typeof fetch>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** URL, headers and body of the n-th fetch call. */
function sent(n = 0) {
  const [url, init] = fetchMock.mock.calls[n];
  return {
    url: String(url),
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: typeof init?.body === 'string' ? init.body : '',
  };
}

const initial = useWeatherSourceStore.getState();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async () => json({})); // a fresh body per call
  useWeatherSourceStore.setState({ ...initial, keys: { weatherapi: KEY } }, true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

describe('weather API key header', () => {
  it('sends the saved key for a provider that needs one, in the header only', async () => {
    await analyzeTrip(analyzeBody('weatherapi'));
    const { url, headers, body } = sent();
    expect(url).toBe('/api/analyze/');
    expect(headers[WEATHER_KEY_HEADER]).toBe(KEY);
    expect(JSON.parse(body).weather_provider).toBe('weatherapi');
    expect(body).not.toContain(KEY);
    expect(url).not.toContain(KEY);
  });

  it('sends no header for a provider that needs no key, even with keys saved', async () => {
    await analyzeTrip(analyzeBody('auto'));
    await analyzeTrip(analyzeBody('met-norway'));
    expect(sent(0).headers).not.toHaveProperty(WEATHER_KEY_HEADER);
    expect(sent(1).headers).not.toHaveProperty(WEATHER_KEY_HEADER);
  });

  it('sends no header when no key is saved for the chosen provider', async () => {
    await analyzeTrip(analyzeBody('visual-crossing'));
    expect(sent().headers).not.toHaveProperty(WEATHER_KEY_HEADER);
    expect(JSON.parse(sent().body).weather_provider).toBe('visual-crossing');
  });

  it('applies the same rule to heatmap requests', async () => {
    await fetchHeatmap(heatmapBody('weatherapi'));
    await fetchHeatmap(heatmapBody('auto'));
    expect(sent(0).url).toBe('/api/heatmap/');
    expect(sent(0).headers[WEATHER_KEY_HEADER]).toBe(KEY);
    expect(sent(0).body).not.toContain(KEY);
    expect(sent(1).headers).not.toHaveProperty(WEATHER_KEY_HEADER);
  });

  it('tests the key it is given (not the saved one), sending it in the header', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ ok: true, provider: 'WeatherAPI.com', sample: { time: '2026-12-09T15:00:00Z', wind_mph: 7.2, temperature_f: 41, summary: 'Overcast' } }),
    );
    const typed = 'typedKey_0123456789';
    const res = await testWeatherKey('weatherapi', typed);
    expect(res.provider).toBe('WeatherAPI.com');
    const { url, headers, body } = sent();
    expect(url).toBe('/api/weather/test/');
    expect(headers[WEATHER_KEY_HEADER]).toBe(typed);
    expect(JSON.parse(body)).toEqual({ weather_provider: 'weatherapi' });

    await testWeatherKey('met-norway', null);
    expect(sent(1).headers).not.toHaveProperty(WEATHER_KEY_HEADER);
  });

  it('passes on the server’s message when a key is refused', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ error: { code: 'weather_unavailable', message: 'WeatherAPI.com rejected the API key.', fields: null } }, 502),
    );
    const err = await testWeatherKey('weatherapi', KEY).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('weather_unavailable');
    expect((err as ApiError).message).toBe('WeatherAPI.com rejected the API key.');
  });

  it('loads the provider list with a plain GET', async () => {
    fetchMock.mockResolvedValueOnce(json({ default: 'auto', providers: [] }));
    await fetchWeatherProviders();
    expect(sent().url).toBe('/api/weather/providers/');
    expect(sent().headers).not.toHaveProperty(WEATHER_KEY_HEADER);
  });
});
