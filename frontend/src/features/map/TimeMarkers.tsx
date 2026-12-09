/**
 * Markers that follow the forecast slider: the truck on the selected route and the simulated
 * storm. Both are small leaf components, so a slider tick re-renders only them.
 */
import clsx from 'clsx';
import { CloudSnow, Truck } from 'lucide-react';
import type { GeoJSONSource } from 'maplibre-gl';
import { useEffect, useMemo } from 'react';
import { selectSelectedRoute, useTripStore } from '../../store/useTripStore';
import { compassPoint, forecastOriginMs, timeAtHour, truckClockLabel } from '../forecast/forecastTime';
import { circleRing, pointAtMile, stormStateAt } from './geometry';
import { SRC } from './mapLayers';
import { useMapApi } from './MapContext';
import { MapMarker } from './MapPortals';
import { routeModel } from './routeModel';
import { truckStateAt } from './truck';
import { useEdgeSide } from './useEdgeSide';

const useForecastOrigin = () => {
  const departure = useTripStore((s) => s.result?.trip.departure_time ?? null);
  const heatmapStart = useTripStore((s) => s.heatmap?.start_time ?? null);
  return departure ? forecastOriginMs(departure, heatmapStart) : null;
};

/** Static part of the truck marker, hoisted so slider ticks only touch the clock label. */
const TRUCK_BADGE = (
  <span className="relative grid size-7 place-items-center rounded-full bg-accent-500 text-on-accent shadow-[0_0_0_3px_rgb(7_10_14/0.9),0_6px_16px_rgb(0_0_0/0.6)]">
    <span className="wx-truck-pulse absolute inset-0 rounded-full" />
    <Truck className="relative size-4" strokeWidth={2.25} />
  </span>
);

export function TruckMarker() {
  const result = useTripStore((s) => s.result);
  const route = useTripStore(selectSelectedRoute);
  const hour = useTripStore((s) => s.forecastHour);
  const originMs = useForecastOrigin();
  if (!result || !route || originMs == null) return null;

  const state = truckStateAt(route, timeAtHour(originMs, hour));
  const measure = routeModel(result).measures[route.id];
  const lngLat = state.rest ? ([state.rest.lng, state.rest.lat] as [number, number]) : pointAtMile(measure, state.mile);
  // On the map only while the truck is on the road; the timeline reports "not departed"/"arrived".
  const hidden = state.status === 'not_departed' || state.status === 'arrived';

  return (
    <MapMarker key={route.id} lngLat={lngLat} zIndex={6} hidden={hidden} passThrough>
      <TruckBadge lngLat={lngLat} label={truckClockLabel(originMs, hour)} resting={state.status === 'resting'} />
    </MapMarker>
  );
}

/** The icon is centred on the truck's position; the clock label floats above, kept on screen. */
function TruckBadge({ lngLat, label, resting }: { lngLat: [number, number]; label: string; resting: boolean }) {
  const edge = useEdgeSide(lngLat, 64);
  return (
    <div className="wx-truck pointer-events-none relative grid place-items-center" aria-hidden>
      <span
        className={clsx(
          'tabular absolute bottom-full mb-2 whitespace-nowrap rounded-md border border-accent-500/45 bg-surface-900/95 px-1.5 py-0.5 text-[11px] font-medium text-ink shadow-[0_4px_12px_rgb(0_0_0/0.5)]',
          edge === 'right' ? 'right-0' : edge === 'left' ? 'left-0' : 'left-1/2 -translate-x-1/2',
        )}
      >
        {label}
        {resting && <span className="text-sky-200 light:text-sky-700"> · on break</span>}
      </span>
      {TRUCK_BADGE}
    </div>
  );
}

const STORM_BADGE = (
  <span className="flex items-center gap-1 rounded-full border border-fuchsia-300/40 bg-surface-950/80 light:border-fuchsia-600/40 light:bg-surface-900/90 px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-fuchsia-200 light:text-fuchsia-700 backdrop-blur-sm">
    <CloudSnow className="size-3" />
    Simulated storm
  </span>
);

export function StormOverlay() {
  const { map } = useMapApi();
  const scenario = useTripStore((s) => s.result?.scenario ?? null);
  const hour = useTripStore((s) => s.forecastHour);
  const originMs = useForecastOrigin();

  const storm = useMemo(
    () => (scenario && originMs != null ? stormStateAt(scenario, timeAtHour(originMs, hour)) : null),
    [scenario, originMs, hour],
  );
  // Below ~4 % of peak the storm has effectively dissipated in the forecast.
  const visible = !!storm && storm.intensity > 0.04;

  useEffect(() => {
    const source = map.getSource<GeoJSONSource>(SRC.storm);
    if (!source) return;
    if (!scenario || !storm || !visible) {
      source.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    source.setData({
      type: 'Feature',
      properties: { intensity: storm.intensity },
      geometry: { type: 'Polygon', coordinates: [circleRing(storm.center, scenario.radius_mi)] },
    });
  }, [map, scenario, storm, visible]);

  if (!scenario || !storm) return null;
  return (
    <MapMarker lngLat={storm.center} zIndex={1} hidden={!visible} passThrough>
      <div
        className="pointer-events-none flex flex-col items-center text-center"
        style={{ opacity: 0.55 + 0.45 * storm.intensity }}
        aria-hidden
      >
        {STORM_BADGE}
        <span className="mt-0.5 text-[10px] text-fuchsia-200/80 [text-shadow:0_1px_2px_rgb(0_0_0/0.9)] light:text-fuchsia-800 light:[text-shadow:0_0_3px_rgb(255_255_255/0.95)]">
          {compassPoint(scenario.bearing_deg)} {Math.round(scenario.speed_mph)} mph
        </span>
      </div>
    </MapMarker>
  );
}
