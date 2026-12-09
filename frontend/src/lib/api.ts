/**
 * Thin, typed fetch client for the Django API.
 *
 * - Base URL: `VITE_API_URL` (empty → same origin; the Vite dev server proxies /api).
 * - Mock mode (`VITE_USE_MOCKS=1` or `?mock=1` in the URL) serves the JSON fixtures in
 *   src/mocks so the UI can be developed and demoed without the backend.
 * - Every failure becomes an `ApiError` with a human-readable message.
 */
import type {
  AnalyzeRequest,
  AnalyzeResponse,
  ApiErrorBody,
  ApiErrorCode,
  GeocodeResponse,
  HeatmapRequest,
  HeatmapResponse,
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

export async function analyzeTrip(body: AnalyzeRequest, signal?: AbortSignal): Promise<AnalyzeResponse> {
  if (isMockMode()) {
    await delay(900, signal);
    const mod = await import('../mocks/analyze.sample.json');
    return mod.default as unknown as AnalyzeResponse;
  }
  return request<AnalyzeResponse>('/api/analyze/', { method: 'POST', body: JSON.stringify(body), signal });
}

export async function fetchHeatmap(body: HeatmapRequest, signal?: AbortSignal): Promise<HeatmapResponse> {
  if (isMockMode()) {
    await delay(600, signal);
    const mod = await import('../mocks/heatmap.sample.json');
    return mod.default as unknown as HeatmapResponse;
  }
  return request<HeatmapResponse>('/api/heatmap/', { method: 'POST', body: JSON.stringify(body), signal });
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
