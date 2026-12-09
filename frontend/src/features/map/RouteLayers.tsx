/**
 * Keeps the route + checkpoint sources in sync with the store. Renders nothing; each effect
 * touches only what its slice changed (data on a new result, feature-state on selection/hover).
 */
import type { Feature, FeatureCollection } from 'geojson';
import type { GeoJSONSource } from 'maplibre-gl';
import { useEffect, useRef } from 'react';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeResponse } from '../../types/api';
import { gradientExpression, riskGradientStops } from './geometry';
import { LYR, MAX_ROUTES, SRC } from './mapLayers';
import { prefersReducedMotion, useMapApi } from './MapContext';
import { routeModel } from './routeModel';

/** Feature id for checkpoint `index` of the route at position `routeIdx` in `result.routes`. */
const checkpointFeatureId = (routeIdx: number, index: number) => routeIdx * 1000 + index;

function routesCollection(result: AnalyzeResponse | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (result?.routes ?? []).map((r) => ({
      type: 'Feature',
      properties: { id: r.id, recommended: r.is_recommended, maxLevel: r.risk_summary.max_level },
      geometry: r.geometry,
    })),
  };
}

function checkpointCollections(result: AnalyzeResponse | null, selectedId: string | null): { selected: FeatureCollection; other: FeatureCollection } {
  const selected: Feature[] = [];
  const other: Feature[] = [];
  result?.routes.forEach((r, routeIdx) => {
    const bucket = r.id === selectedId ? selected : other;
    for (const cp of r.checkpoints) {
      bucket.push({
        type: 'Feature',
        id: checkpointFeatureId(routeIdx, cp.index),
        properties: { routeId: r.id, index: cp.index, level: cp.risk.level, score: cp.risk.score },
        geometry: { type: 'Point', coordinates: [cp.lng, cp.lat] },
      });
    }
  });
  return {
    selected: { type: 'FeatureCollection', features: selected },
    other: { type: 'FeatureCollection', features: other },
  };
}

export function RouteLayers() {
  const { map } = useMapApi();
  const result = useTripStore((s) => s.result);
  const selectedRouteId = useTripStore((s) => s.selectedRouteId);
  const hoveredRouteId = useTripStore((s) => s.hoveredRouteId);
  const activeCheckpoint = useTripStore((s) => s.activeCheckpoint);

  // New result → route geometry + one risk-gradient line per route.
  useEffect(() => {
    map.removeFeatureState({ source: SRC.routes });
    map.getSource<GeoJSONSource>(SRC.routes)?.setData(routesCollection(result));
    const model = result ? routeModel(result) : null;
    for (let i = 0; i < MAX_ROUTES; i += 1) {
      const route = result?.routes[i];
      const source = map.getSource<GeoJSONSource>(SRC.risk(i));
      if (!route || !model) {
        source?.setData({ type: 'FeatureCollection', features: [] });
        continue;
      }
      source?.setData({ type: 'Feature', properties: {}, geometry: route.geometry });
      const stops = riskGradientStops(route.checkpoints, model.measures[route.id]);
      map.setPaintProperty(LYR.risk(i), 'line-gradient', gradientExpression(stops));
    }
  }, [map, result]);

  // Selection → feature-state, gradient layer cross-fade, checkpoint split.
  useEffect(() => {
    const duration = prefersReducedMotion() ? 0 : 220;
    result?.routes.forEach((r, i) => {
      map.setFeatureState({ source: SRC.routes, id: r.id }, { selected: r.id === selectedRouteId });
      map.setPaintProperty(LYR.risk(i), 'line-opacity-transition', { duration, delay: 0 });
      map.setPaintProperty(LYR.risk(i), 'line-opacity', r.id === selectedRouteId ? 1 : 0);
    });
    const { selected, other } = checkpointCollections(result, selectedRouteId);
    map.getSource<GeoJSONSource>(SRC.cpSelected)?.setData(selected);
    map.getSource<GeoJSONSource>(SRC.cpOther)?.setData(other);
  }, [map, result, selectedRouteId]);

  // Hover (from the map or the side panel).
  const prevHover = useRef<string | null>(null);
  useEffect(() => {
    if (prevHover.current) map.setFeatureState({ source: SRC.routes, id: prevHover.current }, { hover: false });
    if (hoveredRouteId && result?.routes.some((r) => r.id === hoveredRouteId)) {
      map.setFeatureState({ source: SRC.routes, id: hoveredRouteId }, { hover: true });
    }
    prevHover.current = hoveredRouteId;
  }, [map, result, hoveredRouteId]);

  // Active checkpoint ring.
  useEffect(() => {
    if (!result || !activeCheckpoint) return;
    const routeIdx = result.routes.findIndex((r) => r.id === activeCheckpoint.routeId);
    if (routeIdx < 0) return;
    const target = {
      source: activeCheckpoint.routeId === selectedRouteId ? SRC.cpSelected : SRC.cpOther,
      id: checkpointFeatureId(routeIdx, activeCheckpoint.index),
    };
    map.setFeatureState(target, { active: true });
    return () => {
      // The source may have been emptied by a new result; feature-state on a stale id is harmless.
      map.setFeatureState(target, { active: false });
    };
  }, [map, result, selectedRouteId, activeCheckpoint]);

  return null;
}
