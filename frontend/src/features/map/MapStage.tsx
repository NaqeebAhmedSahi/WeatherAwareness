/**
 * The map stage: one MapLibre map created once per mount, plus the overlays around it
 * (legend, forecast timeline, status). Everything that changes with the store is a child that
 * syncs imperatively — the map itself is never re-created.
 *
 * Basemap switches: a new style drops our sources and layers, so the layer-driving children
 * are unmounted first, the style is swapped, `installLayers` runs on `style.load`, and the
 * children mount again (keyed by a load counter) and redraw from the store.
 */
import './map.css';
import './maplibreWorker';
import { Map as MapLibreMap, NavigationControl } from 'maplibre-gl';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { usePrefsStore } from '../../store/usePrefsStore';
import type { BasemapId } from '../../store/usePrefsStore';
import { selectSheetCover, useSheetStore } from '../../store/useSheetStore';
import { useTripStore } from '../../store/useTripStore';
import { DisplayControls } from './DisplayControls';
import { ForecastTimeline } from '../forecast/ForecastTimeline';
import { CheckpointPopup } from './CheckpointPopup';
import { HeatmapLayer } from './HeatmapLayer';
import { Legend } from './Legend';
import { MapContext, prefersReducedMotion } from './MapContext';
import type { Insets, MapApi } from './MapContext';
import { MapInteractions } from './MapInteractions';
import { BASEMAPS, CONUS_BOUNDS, fallbackStyle, installLayers } from './mapLayers';
import { MapStatus, MapToolbar } from './MapOverlays';
import { RouteLabels } from './RouteLabels';
import { RouteLayers } from './RouteLayers';
import { StormOverlay, TruckMarker } from './TimeMarkers';
import { EndpointMarkers, RestStopMarkers } from './TripMarkers';

if (import.meta.env.DEV) {
  // QA hook: lets scripts drive the store without the side panel.
  (window as unknown as Record<string, unknown>).__tripStore = useTripStore;
}

export function MapStage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const timelineSlotRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const basemap = usePrefsStore((s) => s.basemap);
  /** Basemap whose style was last requested from MapLibre (may still be loading). */
  const requestedRef = useRef<BasemapId>(basemap);
  /** Basemap whose style has loaded with our layers installed, and how many loads so far. */
  const [installed, setInstalled] = useState<{ basemap: BasemapId; count: number } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Phones: frame the country in the map left above the bottom sheet.
    const cover = selectSheetCover(useSheetStore.getState());
    const instance = new MapLibreMap({
      container,
      style: BASEMAPS[requestedRef.current].style,
      bounds: CONUS_BOUNDS,
      fitBoundsOptions: { padding: cover ? { top: 24, left: 24, right: 24, bottom: 24 + cover } : 24 },
      attributionControl: { compact: true },
      maxPitch: 0,
      minZoom: 2,
      maxZoom: 14,
      renderWorldCopies: false,
    });
    instance.addControl(new NavigationControl({ visualizePitch: false }), 'top-left');

    let fellBackFor: BasemapId | null = null;
    instance.on('error', (e) => {
      // Basemap style unreachable → plain background so routes/heatmap still work.
      const url = (e.error as { url?: string } | undefined)?.url;
      const current = requestedRef.current;
      const style = BASEMAPS[current].style;
      if (fellBackFor !== current && typeof style === 'string' && url?.startsWith(style)) {
        fellBackFor = current;
        instance.setStyle(fallbackStyle(BASEMAPS[current].tone), { diff: false });
      }
      // Other errors are basemap tile hiccups: nothing actionable for the driver.
    });
    // Every style load (first basemap, a switch, or the fallback) needs our layers again.
    instance.on('style.load', () => {
      const current = requestedRef.current;
      installLayers(instance, BASEMAPS[current].tone);
      setInstalled((prev) => ({ basemap: current, count: (prev?.count ?? 0) + 1 }));
    });
    instance.once('load', () => {
      setMap(instance);
      // MapLibre opens the compact attribution on narrow screens; start it collapsed so it
      // doesn't cover route labels (the ⓘ button still expands it).
      container
        .querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
        ?.classList.remove('maplibregl-compact-show');
    });
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__wxMap = instance;

    return () => {
      setMap(null);
      setInstalled(null);
      instance.remove();
    };
  }, []);

  // Basemap switch. The layer children render only while `installed.basemap === basemap`, so by
  // the time this runs (after the commit) they have unmounted and released their layers.
  useEffect(() => {
    if (!map || basemap === requestedRef.current) return;
    requestedRef.current = basemap;
    map.setStyle(BASEMAPS[basemap].style, { diff: false });
  }, [map, basemap]);
  const layersReady = installed != null && installed.basemap === basemap;

  // Keep MapLibre's bottom controls (attribution) above the timeline.
  useEffect(() => {
    const root = rootRef.current;
    const slot = timelineSlotRef.current;
    if (!root || !slot) return;
    const update = () =>
      root.style.setProperty('--wx-bottom-inset', slot.offsetHeight ? `${slot.offsetHeight + 16}px` : '0px');
    update();
    const ro = new ResizeObserver(update);
    ro.observe(slot);
    return () => ro.disconnect();
  }, []);

  const api = useMemo(() => (map ? createMapApi(map) : null), [map]);

  // Frame each new result once (re-selecting a route keeps the camera where the driver put it).
  const result = useTripStore((s) => s.result);
  useEffect(() => {
    if (result) api?.fitToRoutes();
  }, [result, api]);

  return (
    <div ref={rootRef} className="wx-map relative h-full w-full overflow-hidden bg-surface-950">
      {/* Explicit size: MapLibre adds `.maplibregl-map { position: relative }` to this element. */}
      <div ref={containerRef} className="h-full w-full" />
      {api && (
        <MapContext.Provider value={api}>
          <MapToolbar />
          <DisplayControls />
          {layersReady && (
            <Fragment key={installed.count}>
              <RouteLayers />
              <HeatmapLayer />
              <MapInteractions />
              <StormOverlay />
              <RouteLabels />
              <RestStopMarkers />
              <EndpointMarkers />
              <TruckMarker />
              <CheckpointPopup />
            </Fragment>
          )}
        </MapContext.Provider>
      )}
      <MapStatus />
      <Legend />
      {/* `--wx-sheet-cover`: the phone bottom sheet's height (unset on desktop). */}
      <div
        ref={timelineSlotRef}
        data-wx-overlay="timeline"
        className="pointer-events-none absolute inset-x-2 bottom-[calc(var(--wx-sheet-cover,0px)+0.5rem)] z-10 sm:inset-x-3 sm:bottom-[calc(var(--wx-sheet-cover,0px)+0.75rem)]"
      >
        <ForecastTimeline />
      </div>
    </div>
  );
}

/**
 * The imperative map API shared with the layer/marker children. Overlays are found through
 * `data-wx-overlay` attributes at call time, so the functions are stable for the map's lifetime.
 */
function createMapApi(map: MapLibreMap): MapApi {
  const stage = () => map.getContainer().closest<HTMLElement>('.wx-map');
  const overlay = (name: 'legend' | 'timeline') => stage()?.querySelector<HTMLElement>(`[data-wx-overlay="${name}"]`);

  /**
   * Padding that keeps routes clear of the legend (top-right), the timeline (bottom) and, on
   * phones, the bottom sheet. The sheet counts at the height it is heading to, and the timeline
   * by its size, so a fit made while the sheet is still moving lands right.
   */
  const getInsets = (): Insets => {
    const root = stage();
    if (!root) return { top: 48, bottom: 48, left: 48, right: 48 };
    const r = root.getBoundingClientRect();
    const small = r.width < 640;
    const t = overlay('timeline')?.getBoundingClientRect();
    const l = overlay('legend')?.getBoundingClientRect();
    const legendOpen = !!l && l.height > 60;
    const sheetCover = selectSheetCover(useSheetStore.getState());
    // The timeline's offset above the sheet or the map edge (`bottom-2`, `sm:bottom-3`).
    const timelineGap = window.innerWidth >= 640 ? 12 : 8;
    const inset = {
      top: small ? 56 : 72, // chips sit above their anchor point
      bottom: sheetCover + (t && t.height ? t.height + timelineGap : 0) + (small ? 16 : 28),
      left: small ? 20 : 72, // zoom + toolbar column (phones: one button, inside the top inset)
      right: legendOpen && !small ? r.right - l.left + 24 : small ? 24 : 48,
    };
    // Never ask for more padding than the canvas has (MapLibre warns and refuses to fit).
    const sx = Math.min(1, (r.width - 80) / Math.max(1, inset.left + inset.right));
    const sy = Math.min(1, (r.height - 80) / Math.max(1, inset.top + inset.bottom));
    return { top: inset.top * sy, bottom: inset.bottom * sy, left: inset.left * sx, right: inset.right * sx };
  };

  const fitToRoutes = () => {
    const bounds = useTripStore.getState().result?.bounds;
    if (!bounds) return;
    map.fitBounds(
      [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ],
      { padding: getInsets(), duration: prefersReducedMotion() ? 0 : 900, maxZoom: 10 },
    );
  };

  const getObstacleElements = (): Element[] => {
    const root = stage();
    const els = [
      overlay('legend'),
      overlay('timeline'),
      root?.querySelector('.maplibregl-ctrl-top-left'),
      root?.querySelector('.maplibregl-ctrl-bottom-right'),
    ];
    return els.filter((el): el is HTMLElement => !!el);
  };

  return { map, getInsets, fitToRoutes, getObstacleElements };
}
