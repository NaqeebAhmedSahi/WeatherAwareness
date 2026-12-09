import type { Map as MapLibreMap } from 'maplibre-gl';
import { createContext, useContext, useSyncExternalStore } from 'react';

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MapApi {
  map: MapLibreMap;
  /** Screen-space padding that keeps content clear of the overlays (legend, timeline…). */
  getInsets: () => Insets;
  /** Fit the camera to the current result's routes. */
  fitToRoutes: () => void;
  /** Overlay elements drawn over the map (legend, timeline, controls) that labels should avoid. */
  getObstacleElements: () => Element[];
}

export const MapContext = createContext<MapApi | null>(null);

export function useMapApi(): MapApi {
  const api = useContext(MapContext);
  if (!api) throw new Error('useMapApi must be used inside <MapStage>');
  return api;
}

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Phone-width layout (Tailwind's `max-sm`): checkpoint details dock as a sheet, fewer controls. */
const COMPACT_QUERY = '(max-width: 639px)';
const subscribeCompact = (onChange: () => void) => {
  const mq = window.matchMedia(COMPACT_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
};
export const useCompactLayout = (): boolean =>
  useSyncExternalStore(subscribeCompact, () => window.matchMedia(COMPACT_QUERY).matches, () => false);
