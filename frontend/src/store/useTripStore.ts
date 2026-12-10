/**
 * App state (Zustand). Components subscribe with narrow selectors, e.g.
 *   const selectedRouteId = useTripStore((s) => s.selectedRouteId);
 * so map layers and panels only re-render when the slice they use changes.
 */
import { create } from 'zustand';
import { ApiError, analyzeTrip, fetchHeatmap } from '../lib/api';
import type { AnalyzeRequest, AnalyzeResponse, HeatmapRequest, HeatmapResponse } from '../types/api';
import { openingForecastHour, stormsOf } from '../features/forecast/stormEncounter';
import { useWeatherSourceStore } from './useWeatherSourceStore';

export type AsyncStatus = 'idle' | 'loading' | 'success' | 'error';
export type HeatmapMetric = 'risk' | 'wind' | 'rain' | 'snow';
export const FORECAST_MAX_HOUR = 48;

export interface ActiveCheckpoint {
  routeId: string;
  index: number;
  /** Where the interaction came from, so the other side can scroll/fly to it. */
  source: 'map' | 'list';
}

export interface AppError {
  code: string;
  message: string;
  fields: Record<string, string[]> | null;
}

interface TripState {
  lastRequest: AnalyzeRequest | null;
  analyzeStatus: AsyncStatus;
  analyzeError: AppError | null;
  result: AnalyzeResponse | null;

  selectedRouteId: string | null;
  hoveredRouteId: string | null;
  activeCheckpoint: ActiveCheckpoint | null;

  heatmapStatus: AsyncStatus;
  heatmapError: AppError | null;
  heatmap: HeatmapResponse | null;
  heatmapVisible: boolean;
  heatmapMetric: HeatmapMetric;
  /** Hours after departure (0–48) shown on the heatmap / truck-position marker. Fractional
   * during trip playback (15-minute steps); the heatmap shows the nearest whole hour. */
  forecastHour: number;
  /** The route whose trip `forecastHour` was set on (by scrubbing, a jump or playback). Play
   * resumes from the current hour only on that route, and starts any other at its departure. */
  hourRouteId: string | null;
  isPlaying: boolean;
  /** The departure the trip had before `leaveAt` moved it to a suggested one (null otherwise). */
  suggestedFrom: string | null;

  /** Plan a trip. It always uses the weather source saved in the settings. */
  analyze: (req: AnalyzeRequest) => Promise<void>;
  /** Re-run the last trip with a change (e.g. a different sample interval). */
  reanalyze: (patch: Partial<AnalyzeRequest>) => Promise<void>;
  /** The weather source changed: re-run the trip on screen (or the re-run in flight) with it. */
  refreshWeather: () => Promise<void>;
  /** Re-plan the trip on screen leaving at `departure` (the suggested wait), same storms. */
  leaveAt: (departure: string) => Promise<void>;
  /** Undo `leaveAt`: re-plan with the departure the trip had before. */
  backToOriginalDeparture: () => Promise<void>;
  loadHeatmap: () => Promise<void>;
  selectRoute: (id: string | null) => void;
  hoverRoute: (id: string | null) => void;
  setActiveCheckpoint: (cp: ActiveCheckpoint | null) => void;
  setForecastHour: (hour: number) => void;
  setPlaying: (playing: boolean) => void;
  setHeatmapVisible: (visible: boolean) => void;
  setHeatmapMetric: (metric: HeatmapMetric) => void;
  clearResult: () => void;
}

let analyzeController: AbortController | null = null;
let heatmapController: AbortController | null = null;
/** Request body of the heatmap that is loading or loaded, to skip identical refetches. */
let heatmapKey: string | null = null;

const savedWeatherProvider = () => useWeatherSourceStore.getState().provider;

// A heatmap fetched with another weather source (provider or API key) is never reused.
useWeatherSourceStore.subscribe((s, prev) => {
  if (s.provider !== prev.provider || s.keys !== prev.keys) heatmapKey = null;
});

const heatmapRequestFor = (result: AnalyzeResponse): HeatmapRequest => ({
  routes: result.routes.map((r) => r.geometry.coordinates),
  departure_time: result.trip.departure_time,
  load_lb: result.trip.load_lb,
  storms: [...stormsOf(result)],
  // Same source as the analysis on screen (servers that predate the setting don't echo it).
  weather_provider: result.trip.weather_provider ?? savedWeatherProvider(),
});

const toAppError = (err: unknown): AppError =>
  err instanceof ApiError
    ? { code: err.code, message: err.message, fields: err.fields }
    : { code: 'internal_error', message: 'Something unexpected went wrong. Please try again.', fields: null };

export const useTripStore = create<TripState>()((set, get) => ({
  lastRequest: null,
  analyzeStatus: 'idle',
  analyzeError: null,
  result: null,

  selectedRouteId: null,
  hoveredRouteId: null,
  activeCheckpoint: null,

  heatmapStatus: 'idle',
  heatmapError: null,
  heatmap: null,
  heatmapVisible: true,
  heatmapMetric: 'risk',
  forecastHour: 0,
  hourRouteId: null,
  isPlaying: false,
  suggestedFrom: null,

  analyze: async (trip) => {
    analyzeController?.abort();
    // The current heatmap keeps loading: it belongs to the result still on screen, which stays
    // if this request fails. A successful result replaces it via loadHeatmap(), which aborts it.
    const controller = new AbortController();
    analyzeController = controller;
    // Re-runs pass an echoed trip that names the source it used; the saved setting wins.
    const req: AnalyzeRequest = { ...trip, weather_provider: savedWeatherProvider() };
    set({ lastRequest: req, analyzeStatus: 'loading', analyzeError: null, isPlaying: false });
    try {
      const result = await analyzeTrip(req, controller.signal);
      if (controller.signal.aborted) return;
      // Same routes, departure, load and scenario (e.g. only the sample interval changed): the
      // heatmap on screen is still right, so keep it and the slider position instead of
      // spending ~300 weather calls on an identical grid.
      const { heatmapStatus } = get();
      const reuseHeatmap =
        heatmapKey === JSON.stringify(heatmapRequestFor(result)) &&
        (heatmapStatus === 'success' || heatmapStatus === 'loading');
      const sameDeparture = get().result?.trip.departure_time === result.trip.departure_time;
      set({
        result,
        analyzeStatus: 'success',
        // A re-run at the same departure (e.g. a new interval) keeps the way back to the old one.
        ...(sameDeparture ? {} : { suggestedFrom: null }),
        selectedRouteId: result.recommendation.route_id,
        hoveredRouteId: null,
        activeCheckpoint: null,
        ...(reuseHeatmap
          ? {}
          : {
              heatmap: null,
              heatmapStatus: 'idle' as const,
              heatmapError: null,
              // With the storm on, open where the fastest route meets it (Play still starts at departure).
              forecastHour: openingForecastHour(result, FORECAST_MAX_HOUR),
              hourRouteId: null,
            }),
      });
      if (!reuseHeatmap) void get().loadHeatmap();
    } catch (err) {
      if (controller.signal.aborted || (err instanceof ApiError && err.code === 'aborted')) return;
      set({ analyzeStatus: 'error', analyzeError: toAppError(err) });
    }
  },

  reanalyze: async (patch) => {
    const { result, lastRequest } = get();
    // Re-run the trip that's on screen. `result.trip` echoes every request field (with
    // resolved coordinates, so geocoding is skipped); `lastRequest` may be a newer request
    // that failed and must not leak its departure/load/scenario into this one.
    const base: AnalyzeRequest | null = result ? { ...result.trip } : lastRequest;
    if (!base) return;
    await get().analyze({ ...base, ...patch });
  },

  refreshWeather: async () => {
    const { analyzeStatus, lastRequest, result } = get();
    // A re-run in flight (e.g. a new sample interval) is restarted so its change isn't lost.
    if (analyzeStatus === 'loading' && lastRequest) await get().analyze(lastRequest);
    else if (result) await get().reanalyze({});
  },

  leaveAt: async (departure) => {
    const from = get().result?.trip.departure_time;
    if (!from) return;
    // `result.trip` echoes storm_timed_for, so the re-run keeps the very storms the wait avoids.
    await get().reanalyze({ departure_time: departure });
    if (get().result?.trip.departure_time === departure) set({ suggestedFrom: from });
  },

  backToOriginalDeparture: async () => {
    const from = get().suggestedFrom;
    if (from) await get().reanalyze({ departure_time: from });
  },

  loadHeatmap: async () => {
    const result = get().result;
    if (!result) return;
    heatmapController?.abort();
    const controller = new AbortController();
    heatmapController = controller;
    const request = heatmapRequestFor(result);
    heatmapKey = JSON.stringify(request);
    set({ heatmapStatus: 'loading', heatmapError: null });
    try {
      const heatmap = await fetchHeatmap(request, controller.signal);
      if (controller.signal.aborted) return;
      set({ heatmap, heatmapStatus: 'success' });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof ApiError && err.code === 'aborted')) return;
      set({ heatmapStatus: 'error', heatmapError: toAppError(err) });
    }
  },

  // Switching route mid-play carries the clock over, so playback continues along the new route.
  selectRoute: (id) =>
    set((s) => ({ selectedRouteId: id, activeCheckpoint: null, ...(s.isPlaying ? { hourRouteId: id } : {}) })),
  hoverRoute: (id) => set({ hoveredRouteId: id }),
  setActiveCheckpoint: (cp) => set({ activeCheckpoint: cp }),
  setForecastHour: (hour) =>
    set((s) => ({
      forecastHour: Number.isFinite(hour) ? Math.max(0, Math.min(FORECAST_MAX_HOUR, hour)) : 0,
      hourRouteId: s.selectedRouteId,
    })),
  setPlaying: (playing) => set({ isPlaying: playing }),
  setHeatmapVisible: (visible) => set({ heatmapVisible: visible }),
  setHeatmapMetric: (metric) => set({ heatmapMetric: metric }),
  clearResult: () => {
    analyzeController?.abort();
    heatmapController?.abort();
    heatmapKey = null;
    set({
      result: null,
      analyzeStatus: 'idle',
      analyzeError: null,
      selectedRouteId: null,
      hoveredRouteId: null,
      activeCheckpoint: null,
      heatmap: null,
      heatmapStatus: 'idle',
      heatmapError: null,
      forecastHour: 0,
      hourRouteId: null,
      isPlaying: false,
      suggestedFrom: null,
    });
  },
}));

/** Convenience selector: the currently selected route object (or null). */
export const selectSelectedRoute = (s: TripState) =>
  s.result?.routes.find((r) => r.id === s.selectedRouteId) ?? null;
