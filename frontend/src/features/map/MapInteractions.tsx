/**
 * Pointer interactions: click a checkpoint → popup, click a route → select it, hover a route →
 * highlight (shared with the side panel via `hoveredRouteId`). Checkpoints win over routes.
 */
import type { MapGeoJSONFeature, MapMouseEvent, PointLike } from 'maplibre-gl';
import { useEffect } from 'react';
import { useTripStore } from '../../store/useTripStore';
import { LYR } from './mapLayers';
import { useMapApi } from './MapContext';

const CHECKPOINT_LAYERS = [LYR.cpSelected, LYR.cpOther];
const HIT_SLOP = 7;

/** Clicks on HTML markers/popups bubble to the map container; those are not map clicks. */
const fromOverlay = (e: MapMouseEvent) =>
  e.originalEvent.target instanceof Element && !!e.originalEvent.target.closest('.maplibregl-marker, .maplibregl-popup');

const box = (e: MapMouseEvent): [PointLike, PointLike] => [
  [e.point.x - HIT_SLOP, e.point.y - HIT_SLOP],
  [e.point.x + HIT_SLOP, e.point.y + HIT_SLOP],
];

/** Where routes overlap (shared highway), prefer the selected one — it is drawn on top. */
function pickRoute(features: MapGeoJSONFeature[]): string | null {
  if (features.length === 0) return null;
  const { selectedRouteId } = useTripStore.getState();
  const ids = features.map((f) => String(f.properties.id));
  return ids.includes(selectedRouteId ?? '') ? selectedRouteId : ids[0];
}

export function MapInteractions() {
  const { map } = useMapApi();

  useEffect(() => {
    const canvas = map.getCanvas();
    let mapHover: string | null = null; // the hover *we* set, so we never clear the panel's
    let frame = 0;
    let lastMove: MapMouseEvent | null = null;

    const queryCheckpoint = (e: MapMouseEvent) => map.queryRenderedFeatures(box(e), { layers: CHECKPOINT_LAYERS })[0];
    const queryRoute = (e: MapMouseEvent) => pickRoute(map.queryRenderedFeatures(e.point, { layers: [LYR.routeHit] }));

    const setHover = (id: string | null) => {
      if (id === mapHover) return;
      mapHover = id;
      useTripStore.getState().hoverRoute(id);
    };

    const onClick = (e: MapMouseEvent) => {
      if (fromOverlay(e)) return;
      const store = useTripStore.getState();
      if (!store.result) return;
      const cp = queryCheckpoint(e);
      if (cp) {
        const routeId = String(cp.properties.routeId);
        const index = Number(cp.properties.index);
        if (store.selectedRouteId !== routeId) store.selectRoute(routeId);
        store.setActiveCheckpoint({ routeId, index, source: 'map' });
        return;
      }
      const routeId = queryRoute(e);
      if (routeId) {
        if (routeId !== store.selectedRouteId) store.selectRoute(routeId);
        else if (store.activeCheckpoint) store.setActiveCheckpoint(null);
        return;
      }
      if (store.activeCheckpoint) store.setActiveCheckpoint(null);
    };

    const processMove = () => {
      frame = 0;
      const e = lastMove;
      if (!e || !useTripStore.getState().result) return;
      if (fromOverlay(e)) {
        canvas.style.cursor = '';
        setHover(null);
        return;
      }
      const cp = queryCheckpoint(e);
      const routeId = cp ? null : queryRoute(e);
      canvas.style.cursor = cp || routeId ? 'pointer' : '';
      setHover(routeId);
    };

    // Throttled to one hit-test per animation frame.
    const onMove = (e: MapMouseEvent) => {
      lastMove = e;
      if (!frame) frame = requestAnimationFrame(processMove);
    };

    const onOut = () => {
      lastMove = null;
      canvas.style.cursor = '';
      setHover(null);
    };

    map.on('click', onClick);
    map.on('mousemove', onMove);
    map.on('mouseout', onOut);
    return () => {
      cancelAnimationFrame(frame);
      map.off('click', onClick);
      map.off('mousemove', onMove);
      map.off('mouseout', onOut);
    };
  }, [map]);

  return null;
}
