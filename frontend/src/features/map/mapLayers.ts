/**
 * Basemaps, map colours and the layer install. Every source and layer the app uses is created
 * here right after a basemap style loads; afterwards the app only calls `setData` /
 * `setFeatureState` / `setPaintProperty` / `updateImage`. Switching basemap loads a new style,
 * which drops these layers, so MapStage installs them again and remounts the layer components.
 */
import type { FeatureCollection } from 'geojson';
import type {
  ExpressionSpecification,
  LayerSpecification,
  Map as MapLibreMap,
  StyleSpecification,
} from 'maplibre-gl';
import { RISK_COLOR } from '../../lib/risk';
import type { BasemapId } from '../../store/usePrefsStore';

/** Whether a basemap reads as dark or light; route/checkpoint colours are tuned per tone. */

/** Storm ring opacity = base + perIntensity × intensity; its badge fades on the same scale. */
export const STORM_RING_OPACITY = { base: 0.2, perIntensity: 0.6 } as const;
/**
 * The dashed circle is the storm's radius: inside it the storm alone brings High or worse at its
 * peak. The faint dotted ring at this multiple marks its outer edge, where its Moderate conditions
 * end: beyond it the storm adds under 0.4 in/hr of snow and 6 mph of wind.
 */
export const STORM_EDGE_RADII = 1.5;
export type MapTone = 'dark' | 'light';

const SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    imagery: {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    },
    places: {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 19,
    },
  },
  layers: [
    // Slightly muted so the risk colours and heatmap stay the loudest thing on the map.
    { id: 'imagery', type: 'raster', source: 'imagery', paint: { 'raster-saturation': -0.2, 'raster-brightness-max': 0.82 } },
    { id: 'places', type: 'raster', source: 'places' },
  ],
};

/** Keyless basemaps the driver can switch between (CARTO vector styles + Esri imagery). */
export const BASEMAPS: Record<BasemapId, { label: string; style: string | StyleSpecification; tone: MapTone }> = {
  dark: { label: 'Dark', style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', tone: 'dark' },
  light: { label: 'Light', style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json', tone: 'light' },
  streets: { label: 'Streets', style: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json', tone: 'light' },
  satellite: { label: 'Satellite', style: SATELLITE_STYLE, tone: 'dark' },
};

export const BASEMAP_ORDER: readonly BasemapId[] = ['dark', 'light', 'streets', 'satellite'];

/** Continental US, for the empty state. */
export const CONUS_BOUNDS: [[number, number], [number, number]] = [
  [-125, 24.5],
  [-66.5, 49.5],
];

/** Used if the basemap style can't be fetched, so routes and heatmap still work offline. */
export const fallbackStyle = (tone: MapTone): StyleSpecification => ({
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': MAP_PALETTE[tone].background } }],
});

/** At most 3 routes are ever returned (contract), each gets its own gradient source/layer. */
export const MAX_ROUTES = 3;

export const SRC = {
  heat: 'wx-heat',
  routes: 'wx-routes',
  risk: (i: number) => `wx-route-risk-${i}`,
  cpOther: 'wx-cp-other',
  cpSelected: 'wx-cp-selected',
  storm: 'wx-storm',
} as const;

export const LYR = {
  heat: 'wx-heat',
  stormRing: 'wx-storm-ring',
  stormEdge: 'wx-storm-edge',
  routeGlow: 'wx-route-glow',
  routeCasing: 'wx-route-casing',
  routeLine: 'wx-route-line',
  risk: (i: number) => `wx-route-risk-${i}`,
  routeHit: 'wx-route-hit',
  cpOther: 'wx-cp-other',
  cpSelected: 'wx-cp-selected',
} as const;

/** Route and checkpoint colours per basemap tone (risk colours are the same on both). */
export const MAP_PALETTE: Record<
  MapTone,
  {
    routeOther: string;
    routeRecommended: string;
    routeHover: string;
    casing: string;
    glow: string;
    glowSelected: string;
    checkpointStroke: string;
    checkpointActiveStroke: string;
    stormRing: string;
    background: string;
  }
> = {
  dark: {
    routeOther: '#7d8da1',
    routeRecommended: '#cdd7e3',
    routeHover: '#f2f6fa',
    casing: '#04070a',
    glow: '#dbe4ee',
    glowSelected: '#fff4dc',
    checkpointStroke: '#070a0e',
    checkpointActiveStroke: '#ffffff',
    stormRing: '#f5d0fe',
    background: '#0b1016',
  },
  light: {
    routeOther: '#6b7a8d',
    routeRecommended: '#1e293b',
    routeHover: '#0b1220',
    casing: '#ffffff',
    glow: '#334155',
    glowSelected: '#f59e0b',
    checkpointStroke: '#ffffff',
    checkpointActiveStroke: '#0b1220',
    stormRing: '#a21caf',
    background: '#eef1f4',
  },
};

const selected: ExpressionSpecification = ['boolean', ['feature-state', 'selected'], false];
const hovered: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];
const active: ExpressionSpecification = ['boolean', ['feature-state', 'active'], false];

const levelColor: ExpressionSpecification = [
  'match',
  ['get', 'level'],
  'moderate',
  RISK_COLOR.moderate,
  'high',
  RISK_COLOR.high,
  'severe',
  RISK_COLOR.severe,
  'no_travel',
  RISK_COLOR.no_travel,
  RISK_COLOR.low,
];

const empty = (): FeatureCollection => ({ type: 'FeatureCollection', features: [] });

/** First symbol (label) layer of the basemap: our heat + route lines go beneath place names. */
export function firstLabelLayerId(map: MapLibreMap): string | undefined {
  return map.getStyle().layers?.find((l) => l.type === 'symbol')?.id;
}

export function installLayers(map: MapLibreMap, tone: MapTone = 'dark'): void {
  if (map.getSource(SRC.routes)) return; // already installed (style reused)
  const color = MAP_PALETTE[tone];
  const beforeLabels = firstLabelLayerId(map);
  const add = (layer: LayerSpecification, before = beforeLabels) => map.addLayer(layer, before);

  // ── Heatmap raster (fed via ImageSource.updateImage; corners set when a grid arrives) ──
  map.addSource(SRC.heat, {
    type: 'image',
    coordinates: [
      [-100, 40.01],
      [-99.99, 40.01],
      [-99.99, 40],
      [-100, 40],
    ],
  });
  add({
    id: LYR.heat,
    type: 'raster',
    source: SRC.heat,
    layout: { visibility: 'none' },
    paint: {
      'raster-opacity': 1,
      'raster-opacity-transition': { duration: 220, delay: 0 },
      'raster-fade-duration': 0,
      'raster-resampling': 'linear',
    },
  });

  // ── Simulated storm footprint (dashed ring; the heatmap already shows its intensity) ──
  map.addSource(SRC.storm, { type: 'geojson', data: empty() });
  const ringOpacity: ExpressionSpecification = ['+', STORM_RING_OPACITY.base, ['*', ['get', 'intensity'], STORM_RING_OPACITY.perIntensity]];
  add({
    id: LYR.stormEdge,
    type: 'line',
    source: SRC.storm,
    filter: ['==', ['get', 'ring'], 'edge'],
    paint: {
      'line-color': color.stormRing,
      'line-width': 1,
      'line-dasharray': [0.5, 3],
      'line-opacity': ['*', 0.6, ringOpacity],
    },
    layout: { 'line-cap': 'round' },
  });
  add({
    id: LYR.stormRing,
    type: 'line',
    source: SRC.storm,
    filter: ['==', ['get', 'ring'], 'core'],
    paint: {
      'line-color': color.stormRing,
      'line-width': 1.4,
      'line-dasharray': [2, 2],
      'line-opacity': ringOpacity,
    },
  });

  // ── Routes: glow → casing → base line, all routes in one source keyed by route id ──
  map.addSource(SRC.routes, { type: 'geojson', data: empty(), promoteId: 'id' });
  add({
    id: LYR.routeGlow,
    type: 'line',
    source: SRC.routes,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['case', selected, color.glowSelected, color.glow],
      'line-opacity': ['case', selected, 0.16, hovered, 0.12, 0],
      'line-blur': ['interpolate', ['linear'], ['zoom'], 4, 6, 10, 12],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 16, 10, 30],
    },
  });
  add({
    id: LYR.routeCasing,
    type: 'line',
    source: SRC.routes,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': color.casing,
      'line-opacity': ['case', selected, 0.95, 0.8],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, ['case', selected, 8.5, 5.5], 10, ['case', selected, 14, 9]],
    },
  });
  add({
    id: LYR.routeLine,
    type: 'line',
    source: SRC.routes,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': [
        'case',
        hovered,
        color.routeHover,
        ['boolean', ['get', 'recommended'], false],
        color.routeRecommended,
        color.routeOther,
      ],
      // The selected route is drawn by its risk-gradient layer instead.
      'line-opacity': ['case', selected, 0, hovered, 1, 0.82],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, ['case', hovered, 3.6, 2.6], 10, ['case', hovered, 6, 4.5]],
    },
  });

  // ── Selected route coloured by risk along its length (one gradient layer per route) ──
  for (let i = 0; i < MAX_ROUTES; i += 1) {
    map.addSource(SRC.risk(i), { type: 'geojson', data: empty(), lineMetrics: true });
    add({
      id: LYR.risk(i),
      type: 'line',
      source: SRC.risk(i),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, RISK_COLOR.low, 1, RISK_COLOR.low],
        'line-opacity': 0,
        'line-opacity-transition': { duration: 220, delay: 0 },
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 4.8, 10, 8.5],
      },
    });
  }

  // Invisible, generous hit area for hover/click on any route.
  add({
    id: LYR.routeHit,
    type: 'line',
    source: SRC.routes,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 22 },
  });

  // ── Checkpoints (above labels so they stay clickable) ──
  map.addSource(SRC.cpOther, { type: 'geojson', data: empty() });
  add(
    {
      id: LYR.cpOther,
      type: 'circle',
      source: SRC.cpOther,
      paint: {
        'circle-color': levelColor,
        'circle-opacity': 0.5,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 2.2, 10, 4.5],
        'circle-stroke-color': color.checkpointStroke,
        'circle-stroke-width': 1,
        'circle-stroke-opacity': 0.7,
      },
    },
    undefined,
  );
  map.addSource(SRC.cpSelected, { type: 'geojson', data: empty() });
  add(
    {
      id: LYR.cpSelected,
      type: 'circle',
      source: SRC.cpSelected,
      paint: {
        'circle-color': levelColor,
        // Riskier checkpoints are slightly larger; the active one grows and gets a white ring.
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          4,
          ['+', ['case', active, 7.5, 4.2], ['*', ['get', 'score'], 0.45]],
          10,
          ['+', ['case', active, 11, 7], ['*', ['get', 'score'], 0.8]],
        ],
        'circle-stroke-color': ['case', active, color.checkpointActiveStroke, color.checkpointStroke],
        'circle-stroke-width': ['case', active, 2.5, 1.75],
      },
    },
    undefined,
  );
}
