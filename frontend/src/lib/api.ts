/**
 * Thin, typed fetch client for the Django API.
 *
 * - Base URL: `VITE_API_URL` (empty → same origin; the Vite dev server proxies /api).
 * - Mock mode (`VITE_USE_MOCKS=1` or `?mock=1` in the URL) serves the JSON fixtures in
 *   src/mocks so the UI can be developed and demoed without the backend.
 * - Every failure becomes an `ApiError` with a human-readable message.
 * - The user's weather API key (see store/useWeatherSourceStore.ts) only ever travels in the
 *   `X-Weather-Api-Key` header, and only for a provider that needs one. Never log it, and never
 *   put it in a URL, a body or an error message.
 */
import {
  DEFAULT_WEATHER_PROVIDER,
  MALFORMED_KEY_MESSAGE,
  isWellFormedApiKey,
  weatherApiKeyFor,
} from '../store/useWeatherSourceStore';
import type {
  AnalyzeRequest,
  AnalyzeResponse,
  ApiErrorBody,
  ApiErrorCode,
  GeocodeResponse,
  HeatmapRequest,
  HeatmapResponse,
  WeatherProviderId,
  WeatherProvidersResponse,
  WeatherTestRequest,
  WeatherTestResponse,
} from '../types/api';

const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly fields: Record<string, string[]> | null;

  constructor(code: ApiErrorCode, message: string, status = 0, fields: Record<string, string[]> | null = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.fields = fields;
  }
}

export function isMockMode(): boolean {
  if (import.meta.env.VITE_USE_MOCKS === '1') return true;
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mock') === '1';
}

async function request<T>(path: string, init: RequestInit & { signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers ?? {}) },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('aborted', 'Request was cancelled.');
    }
    throw new ApiError('network_error', "Can't reach the trip planner server. Check your connection and try again.");
  }

  if (response.ok) {
    try {
      return (await response.json()) as T;
    } catch {
      // Aborts can also land while the (large) body is still downloading.
      if (init.signal?.aborted) throw new ApiError('aborted', 'Request was cancelled.');
      throw new ApiError('internal_error', 'The server sent a response the app could not read.', response.status);
    }
  }

  let body: Partial<ApiErrorBody> | null = null;
  try {
    body = (await response.json()) as ApiErrorBody;
  } catch {
    /* non-JSON error page */
  }
  const e = body?.error;
  throw new ApiError(
    e?.code ?? 'internal_error',
    e?.message ?? `The server returned an unexpected error (HTTP ${response.status}).`,
    response.status,
    e?.fields ?? null,
  );
}

const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new ApiError('aborted', 'Request was cancelled.'));
    });
  });

export const WEATHER_KEY_HEADER = 'X-Weather-Api-Key';

const keyHeader = (key: string | null): Record<string, string> => (key ? { [WEATHER_KEY_HEADER]: key } : {});

/** The saved key for the request's provider, if that provider needs one (else no header). */
const savedKeyHeader = (provider: WeatherProviderId | undefined) =>
  keyHeader(weatherApiKeyFor(provider ?? DEFAULT_WEATHER_PROVIDER));

export async function analyzeTrip(body: AnalyzeRequest, signal?: AbortSignal): Promise<AnalyzeResponse> {
  if (isMockMode()) return mockAnalyze(body, signal);
  return request<AnalyzeResponse>('/api/analyze/', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: savedKeyHeader(body.weather_provider),
    signal,
  });
}

export async function fetchHeatmap(body: HeatmapRequest, signal?: AbortSignal): Promise<HeatmapResponse> {
  if (isMockMode()) {
    await delay(600, signal);
    const mod = await import('../mocks/heatmap.sample.json');
    return mod.default as unknown as HeatmapResponse;
  }
  return request<HeatmapResponse>('/api/heatmap/', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: savedKeyHeader(body.weather_provider),
    signal,
  });
}

/** The weather sources the server offers, and which ones it already holds a key for. */
export async function fetchWeatherProviders(signal?: AbortSignal): Promise<WeatherProvidersResponse> {
  if (isMockMode()) {
    await delay(250, signal);
    return mockWeatherProviders();
  }
  return request<WeatherProvidersResponse>('/api/weather/providers/', { signal });
}

/**
 * Ask the server for one forecast hour from `provider` using `key` (the one typed in the
 * settings, not necessarily saved yet). Pass null to test with the server's own key.
 */
export async function testWeatherKey(
  provider: WeatherProviderId,
  key: string | null,
  signal?: AbortSignal,
): Promise<WeatherTestResponse> {
  if (isMockMode()) return mockTestWeatherKey(provider, key, signal);
  const body: WeatherTestRequest = { weather_provider: provider };
  return request<WeatherTestResponse>('/api/weather/test/', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: keyHeader(key),
    signal,
  });
}

// ---------- Mock mode: the same contract, answered locally ----------

async function mockWeatherProviders(): Promise<WeatherProvidersResponse> {
  const mod = await import('../mocks/weather-providers.sample.json');
  return mod.default as WeatherProvidersResponse;
}

/** The 400 the server sends for a keyed provider with no user key and no server key. */
const missingKeyError = (label: string) =>
  new ApiError('validation_error', `Enter your ${label} API key.`, 400, {
    weather_api_key: [`Enter your ${label} API key.`],
  });

async function mockAnalyze(body: AnalyzeRequest, signal?: AbortSignal): Promise<AnalyzeResponse> {
  await delay(900, signal);
  const provider = body.weather_provider ?? DEFAULT_WEATHER_PROVIDER;
  const [{ default: sample }, catalog] = await Promise.all([
    import('../mocks/analyze.sample.json'),
    mockWeatherProviders(),
  ]);
  const meta = catalog.providers.find((p) => p.id === provider);
  if (meta?.needs_key && !meta.server_key && !weatherApiKeyFor(provider)) throw missingKeyError(meta.label);
  const result = sample as unknown as AnalyzeResponse;
  return {
    ...result,
    trip: { ...result.trip, weather_provider: provider },
    sources: { ...result.sources, weather: meta && provider !== DEFAULT_WEATHER_PROVIDER ? meta.label : result.sources.weather },
  };
}

/** Mock rule: a well-formed key of 16 or more characters works, a shorter one is rejected. */
async function mockTestWeatherKey(
  provider: WeatherProviderId,
  key: string | null,
  signal?: AbortSignal,
): Promise<WeatherTestResponse> {
  await delay(700, signal);
  const meta = (await mockWeatherProviders()).providers.find((p) => p.id === provider);
  if (!meta) throw new ApiError('validation_error', 'Choose one of the listed weather sources.', 400);
  if (meta.needs_key && !key && !meta.server_key) throw missingKeyError(meta.label);
  if (key && !isWellFormedApiKey(key)) {
    throw new ApiError('validation_error', MALFORMED_KEY_MESSAGE, 400, { weather_api_key: [MALFORMED_KEY_MESSAGE] });
  }
  if (key && key.length < 16) {
    throw new ApiError('weather_unavailable', `${meta.label} rejected the API key. Check the key and try again.`, 502);
  }
  const nextHour = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000).toISOString();
  return {
    ok: true,
    provider: meta.label,
    sample: { time: nextHour, wind_mph: 7.2, temperature_f: 41, summary: 'Overcast' },
  };
}

const MOCK_PLACES = [
  { label: 'Denver, Colorado, United States', lat: 39.73924, lng: -104.98486 },
  { label: 'Salt Lake City, Utah, United States', lat: 40.76078, lng: -111.89105 },
  { label: 'Chicago, Illinois, United States', lat: 41.87556, lng: -87.62442 },
  { label: 'St. Louis, Missouri, United States', lat: 38.62775, lng: -90.19956 },
  { label: 'Dallas, Texas, United States', lat: 32.77627, lng: -96.79699 },
];

export async function geocode(query: string, signal?: AbortSignal, limit = 5): Promise<GeocodeResponse> {
  const q = query.trim();
  if (q.length < 2) return { results: [] };
  if (isMockMode()) {
    await delay(150, signal);
    return { results: MOCK_PLACES.filter((p) => p.label.toLowerCase().includes(q.toLowerCase())).slice(0, limit) };
  }
  const params = new URLSearchParams({ q, limit: String(limit) });
  return request<GeocodeResponse>(`/api/geocode/?${params.toString()}`, { signal });
}
