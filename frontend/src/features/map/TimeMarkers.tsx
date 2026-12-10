/**
 * Markers that follow the forecast slider: the truck on the selected route and the simulated
 * storm. Both are small leaf components, so a slider tick re-renders only them.
 */
import clsx from 'clsx';
import { CloudSnow, Truck } from 'lucide-react';
import type { GeoJSONSource } from 'maplibre-gl';
import { useEffect, useMemo, useState } from 'react';
import { riskMix, riskSwatchStyle, riskTintStyle } from '../../components/ui/riskStyle';
import { formatTime } from '../../lib/format';
import { RISK_LABEL } from '../../lib/risk';
import { selectSelectedRoute, useTripStore } from '../../store/useTripStore';
import { compassPoint, forecastOriginMs, timeAtHour, truckClockLabel } from '../forecast/forecastTime';
import { stormsOf } from '../forecast/stormEncounter';
import { circleRing, destinationPoint, pointAtMile, rankedEdgeBearings, stormStateAt } from './geometry';
import type { EdgeBearing } from './geometry';
import { LYR, SRC, STORM_EDGE_RADII, STORM_RING_OPACITY } from './mapLayers';
import { useMapApi } from './MapContext';
import { MapMarker } from './MapPortals';
import { routeModel } from './routeModel';
import { truckHazard, truckStateAt } from './truck';
import type { TruckHazard } from './truck';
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

/** How long the truck stays parked at the destination after arriving. */
const PARKED_AFTER_ARRIVAL_MS = 30 * 60_000;

export function TruckMarker() {
  const result = useTripStore((s) => s.result);
  const route = useTripStore(selectSelectedRoute);
  const hour = useTripStore((s) => s.forecastHour);
  const originMs = useForecastOrigin();
  if (!result || !route || originMs == null) return null;

  const now = timeAtHour(originMs, hour);
  const state = truckStateAt(route, now);
  const measure = routeModel(result).measures[route.id];
  const lngLat = state.rest ? ([state.rest.lng, state.rest.lat] as [number, number]) : pointAtMile(measure, state.mile);
  // Waits at the origin before departure and stays parked at the destination for a while after
  // arriving, so trip playback starts and ends with the truck in view.
  const hidden = state.status === 'arrived' && now - Date.parse(route.arrival_time) > PARKED_AFTER_ARRIVAL_MS;
  const note =
    state.status === 'resting'
      ? 'on break'
      : state.status === 'arrived'
        ? 'arrived'
        : state.status === 'not_departed'
          ? `departs ${formatTime(route.departure_time)}`
          : null;

  return (
    <MapMarker key={route.id} lngLat={lngLat} zIndex={6} hidden={hidden} passThrough>
      <TruckBadge
        lngLat={lngLat}
        label={truckClockLabel(originMs, hour)}
        note={note}
        hazard={truckHazard(route, state)}
      />
    </MapMarker>
  );
}

/**
 * The icon is centred on the truck's position. The clock label floats above and, while the
 * truck drives through Moderate or worse conditions, a risk label sits below. Both stay on screen.
 */
function TruckBadge({
  lngLat,
  label,
  note,
  hazard,
}: {
  lngLat: [number, number];
  label: string;
  note: string | null;
  hazard: TruckHazard | null;
}) {
  const edge = useEdgeSide(lngLat, 64);
  const align = edge === 'right' ? 'right-0' : edge === 'left' ? 'left-0' : 'left-1/2 -translate-x-1/2';
  return (
    <div className="wx-truck pointer-events-none relative grid place-items-center" aria-hidden>
      <span
        className={clsx(
          'tabular absolute bottom-full mb-2 whitespace-nowrap rounded-md border border-accent-500/45 bg-surface-900/95 px-1.5 py-0.5 text-[11px] font-medium text-ink shadow-[0_4px_12px_rgb(0_0_0/0.5)]',
          align,
        )}
      >
        {label}
        {note && <span className="text-sky-200 light:text-sky-700"> · {note}</span>}
      </span>
      {TRUCK_BADGE}
      {hazard && (
        <span
          className={clsx(
            'absolute top-full mt-2 flex items-center gap-1.5 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-semibold shadow-[0_4px_12px_rgb(0_0_0/0.5)]',
            align,
          )}
          // Solid (not see-through) so it reads over any basemap and the heatmap.
          style={{ ...riskTintStyle(hazard.level, 26), backgroundColor: riskMix(hazard.level, 22, 'var(--color-surface-900)') }}
        >
          <span className="size-2 flex-none rounded-full" style={riskSwatchStyle(hazard.level)} />
          {RISK_LABEL[hazard.level]}
          {hazard.text && <span className="font-medium text-ink"> · {hazard.text}</span>}
        </span>
      )}
    </div>
  );
}

const STORM_BADGE = (
  <span className="flex items-center gap-1 rounded-full border border-fuchsia-300/40 bg-surface-950/80 light:border-fuchsia-600/40 light:bg-surface-900/90 px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-fuchsia-200 light:text-fuchsia-700 backdrop-blur-sm">
    <CloudSnow className="size-3" />
    Simulated storm
  </span>
);

/** Marker anchor that puts the badge just outside the circle on the side `bearing` points to. */
const EDGE_ANCHOR = {
  0: 'bottom',
  45: 'bottom-left',
  90: 'left',
  135: 'top-left',
  180: 'top',
  225: 'top-right',
  270: 'right',
  315: 'bottom-right',
} as const satisfies Record<EdgeBearing, string>;

/** Rough size of a storm badge (px), to test whether a side keeps it on screen. */
const BADGE_W = 150;
const BADGE_H = 48;

type Box = { left: number; top: number; right: number; bottom: number };

/** Screen box of a badge whose `anchor` point is at (x, y). */
function badgeBox(x: number, y: number, bearing: EdgeBearing): Box {
  const dx = { 0: -0.5, 45: 0, 90: 0, 135: 0, 180: -0.5, 225: -1, 270: -1, 315: -1 }[bearing];
  const dy = { 0: -1, 45: -1, 90: -0.5, 135: 0, 180: 0, 225: 0, 270: -0.5, 315: -1 }[bearing];
  const left = x + dx * BADGE_W;
  const top = y + dy * BADGE_H;
  return { left, top, right: left + BADGE_W, bottom: top + BADGE_H };
}

/**
 * How far (px) past the circle's edge a badge may sit. A small circle (35 mi at a wide zoom) is
 * narrower than the badge, so right at its edge every side can still lie on the route through
 * its centre: then the badge steps out along the same bearing.
 */
const BADGE_GAPS = [0, 28, 60] as const;

/** Where a badge sits: a side of its circle, and how far past the edge. */
type BadgeSpot = { side: EdgeBearing; gap: number };

/** Screen offset (px) that moves a badge `gap` further out along `side`. */
function gapOffset({ side, gap }: BadgeSpot): [number, number] {
  const rad = (side * Math.PI) / 180;
  return [Math.round(Math.sin(rad) * gap), Math.round(-Math.cos(rad) * gap)];
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * A badge fades with its circle: the ring's opacity (STORM_RING_OPACITY), lifted a little at the
 * faint end so the label stays readable while the ring is still drawn.
 */
const badgeOpacity = (intensity: number) =>
  Math.max(0.35, STORM_RING_OPACITY.base + STORM_RING_OPACITY.perIntensity * intensity);

/** A badge also shrinks as its storm fades: full size at the peak, 70 % when nearly gone. */
const badgeScale = (intensity: number) => 0.7 + 0.3 * Math.min(1, Math.max(0, intensity));

/** Scale from the anchor point, so a shrinking badge stays pinned to its circle's edge. */
const EDGE_ORIGIN = {
  0: 'bottom center',
  45: 'bottom left',
  90: 'left center',
  135: 'top left',
  180: 'top center',
  225: 'top right',
  270: 'right center',
  315: 'bottom right',
} as const satisfies Record<EdgeBearing, string>;

/** Below ~4 % of peak a storm has effectively dissipated in the forecast. */
const STORM_VISIBLE_INTENSITY = 0.04;

/** Every simulated storm at the slider's time: a dashed core circle and a dotted outer edge each, plus a badge. */
export function StormOverlay() {
  const { map, getObstacleElements } = useMapApi();
  const result = useTripStore((s) => s.result);
  const hour = useTripStore((s) => s.forecastHour);
  const originMs = useForecastOrigin();
  // Each badge sits just outside its circle: the centre is on a route by design, where the truck
  // and route labels are. Sides are ranked by distance from every route (at the peak position)...
  const ranked = useMemo(() => {
    const lines = result?.routes.map((r) => r.geometry.coordinates) ?? [];
    return stormsOf(result).map((scenario) => ({
      scenario,
      sides: rankedEdgeBearings(scenario.center, scenario.radius_mi, lines),
    }));
  }, [result]);

  const centers = useMemo(
    () =>
      originMs == null
        ? []
        : ranked.map(({ scenario }) => stormStateAt(scenario, timeAtHour(originMs, hour))),
    [ranked, originMs, hour],
  );

  // ...and each takes the best side that keeps it on the map and off the legend and timeline,
  // where it is drawn now (storms drift). A side that still fits is kept, so badges don't hop
  // during playback. Re-checked after camera moves, resizes and panel changes.
  const [picked, setPicked] = useState<readonly BadgeSpot[]>([]);
  useEffect(() => {
    const place = () => {
      const container = map.getContainer();
      const box = container.getBoundingClientRect();
      const local = (r: DOMRect): Box => ({ left: r.left - box.left, top: r.top - box.top, right: r.right - box.left, bottom: r.bottom - box.top });
      // Panels, plus the other HTML markers (route labels, the truck and its hazard pill).
      const markers = [...container.querySelectorAll<HTMLElement>('.wx-marker')].filter(
        (m) => m.style.visibility !== 'hidden' && !m.querySelector('[data-storm]'),
      );
      const obstacles = [...getObstacleElements(), ...markers.flatMap((m) => [m, ...m.querySelectorAll('*')])]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .map(local);
      const onMap = (b: Box) => b.left >= 0 && b.top >= 0 && b.right <= box.width && b.bottom <= box.height;
      // Map-drawn things a badge should not cover: route lines, then the basemap's place names.
      const routeLayers = [LYR.routeLine, ...(result?.routes.map((_, i) => LYR.risk(i)) ?? [])].filter((id) =>
        map.getLayer(id),
      );
      const labelLayers = (map.getStyle().layers ?? []).filter((l) => l.type === 'symbol').map((l) => l.id);
      const under = (b: Box, layers: string[]) =>
        layers.length === 0
          ? 0
          : map.queryRenderedFeatures(
              [
                [b.left, b.top],
                [b.right, b.bottom],
              ],
              { layers },
            ).length;
      const hits = (b: Box, layers: string[]) => under(b, layers) > 0;
      const labelsUnder = (b: Box) => Math.min(under(b, labelLayers), 5);
      // Lower is better: off the map, then over a panel or marker, then a route line, then each
      // town name covered, then distance from the circle.
      const cost = (b: Box, gap: number) =>
        (onMap(b) ? 0 : 1000) +
        (obstacles.some((o) => overlaps(b, o)) ? 100 : 0) +
        (hits(b, routeLayers) ? 10 : 0) +
        labelsUnder(b) +
        BADGE_GAPS.indexOf(gap as (typeof BADGE_GAPS)[number]) * 0.5;
      setPicked((prev) => {
        const next = ranked.map(({ scenario, sides }, i) => {
          const center = centers[i]?.center ?? scenario.center;
          const boxOn = (spot: BadgeSpot) => {
            const p = map.project(destinationPoint(center, spot.side, scenario.radius_mi));
            const [dx, dy] = gapOffset(spot);
            return badgeBox(p.x + dx, p.y + dy, spot.side);
          };
          const costOf = (spot: BadgeSpot) => cost(boxOn(spot), spot.gap);
          const kept = prev.length === ranked.length ? prev[i] : undefined;
          let best: BadgeSpot = kept && costOf(kept) === 0 ? kept : { side: sides[0], gap: 0 };
          let bestCost = costOf(best);
          // Nearest gap first, sides ranked by room from the routes: the first of the cheapest wins.
          for (const gap of BADGE_GAPS)
            for (const side of sides) {
              if (bestCost === 0) break;
              const c = costOf({ side, gap });
              if (c < bestCost) [best, bestCost] = [{ side, gap }, c];
            }
          obstacles.push(boxOn(best)); // later badges keep clear of this one
          return best;
        });
        const same = prev.length === next.length && prev.every((p, i) => p.side === next[i].side && p.gap === next[i].gap);
        return same ? prev : next;
      });
    };
    // One frame later, so route labels moved by the same camera change have settled.
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    schedule();
    map.on('moveend', schedule);
    map.on('resize', schedule);
    const ro = new ResizeObserver(schedule);
    for (const el of getObstacleElements()) ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      map.off('moveend', schedule);
      map.off('resize', schedule);
      ro.disconnect();
    };
  }, [map, result, ranked, centers, getObstacleElements]);

  const storms = useMemo(
    () =>
      ranked.flatMap(({ scenario, sides }, i) => {
        const state = centers[i];
        if (!state) return [];
        const spot = picked[i] ?? { side: sides[0], gap: 0 };
        return [{ scenario, spot, state, visible: state.intensity > STORM_VISIBLE_INTENSITY }];
      }),
    [ranked, centers, picked],
  );

  useEffect(() => {
    const source = map.getSource<GeoJSONSource>(SRC.storm);
    if (!source) return;
    source.setData({
      type: 'FeatureCollection',
      features: storms
        .filter((s) => s.visible)
        .flatMap(({ scenario, state }) =>
          (['core', 'edge'] as const).map((ring) => ({
            type: 'Feature' as const,
            properties: { intensity: state.intensity, route: scenario.route_id ?? null, ring },
            geometry: {
              type: 'Polygon' as const,
              coordinates: [circleRing(state.center, scenario.radius_mi * (ring === 'edge' ? STORM_EDGE_RADII : 1))],
            },
          })),
        ),
    });
  }, [map, storms]);

  const many = storms.length > 1;
  return storms.map(({ scenario, spot, state, visible }, i) => (
    // Anchor and offset are fixed per marker, so the spot is part of the key.
    <MapMarker
      key={`${scenario.route_id ?? ''}${scenario.peak_time}${spot.side}:${spot.gap}`}
      lngLat={destinationPoint(state.center, spot.side, scenario.radius_mi)}
      anchor={EDGE_ANCHOR[spot.side]}
      offset={gapOffset(spot)}
      zIndex={1}
      hidden={!visible}
      passThrough
    >
      <div
        className="pointer-events-none flex flex-col items-center text-center"
        style={{
          opacity: badgeOpacity(state.intensity),
          transform: `scale(${badgeScale(state.intensity)})`,
          transformOrigin: EDGE_ORIGIN[spot.side],
        }}
        data-storm={i + 1}
        aria-hidden
      >
        {STORM_BADGE}
        {/* Backed, so it stays legible where a dense map leaves no spot clear of town names. */}
        <span className="mt-0.5 rounded bg-surface-950/75 px-1 text-[10px] text-fuchsia-200/90 light:bg-surface-900/85 light:text-fuchsia-800">
          {many && `${scenario.route_id ? `Route ${scenario.route_id}` : `Storm ${i + 1}`} · `}
          {compassPoint(scenario.bearing_deg)} {Math.round(scenario.speed_mph)} mph
        </span>
      </div>
    </MapMarker>
  ));
}
