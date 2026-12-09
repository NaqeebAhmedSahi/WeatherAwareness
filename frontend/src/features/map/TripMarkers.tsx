/** Origin / destination pins and the selected route's HOS rest stops. */
import clsx from 'clsx';
import { BedDouble, Coffee, Flag } from 'lucide-react';
import { formatTime } from '../../lib/format';
import { selectSelectedRoute, useTripStore } from '../../store/useTripStore';
import type { Place, RestStop } from '../../types/api';
import { MapMarker } from './MapPortals';
import { useEdgeSide } from './useEdgeSide';

const shortLabel = (place: Place) => place.label.split(',')[0];

/** Room a pin label needs to its right; closer to the edge than this, it opens to the left. */
const LABEL_ROOM_PX = 120;

function EndpointPin({
  place,
  kind,
  onOpen,
}: {
  place: Place;
  kind: 'origin' | 'destination';
  onOpen: () => void;
}) {
  const lngLat: [number, number] = [place.lng, place.lat];
  const side = useEdgeSide(lngLat, LABEL_ROOM_PX) === 'right' ? 'left' : 'right';
  return (
    <MapMarker lngLat={lngLat} zIndex={5}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={
          kind === 'origin'
            ? `Origin: ${place.label}. Show departure conditions`
            : `Destination: ${place.label}. Show arrival conditions`
        }
        className="relative grid place-items-center"
      >
        {kind === 'origin' ? (
          <span className="grid size-[18px] place-items-center rounded-full bg-ink shadow-[0_0_0_3px_rgb(7_10_14/0.85),0_4px_12px_rgb(0_0_0/0.6)]">
            <span className="size-[7px] rounded-full bg-surface-950" />
          </span>
        ) : (
          <span className="grid size-[22px] place-items-center rounded-full bg-accent-500 text-on-accent shadow-[0_0_0_3px_rgb(7_10_14/0.85),0_4px_12px_rgb(0_0_0/0.6)]">
            <Flag aria-hidden className="size-3 fill-current" strokeWidth={2.5} />
          </span>
        )}
        <span className={clsx('wx-pin-label absolute', side === 'right' ? 'left-full ml-2' : 'right-full mr-2')}>
          {shortLabel(place)}
        </span>
      </button>
    </MapMarker>
  );
}

export function EndpointMarkers() {
  const result = useTripStore((s) => s.result);
  const route = useTripStore(selectSelectedRoute);
  if (!result) return null;
  const { origin, destination } = result.trip;
  const openCheckpoint = (index: number) => {
    if (route) useTripStore.getState().setActiveCheckpoint({ routeId: route.id, index, source: 'map' });
  };
  const lastIndex = route ? route.checkpoints.length - 1 : 0;

  return (
    <>
      <EndpointPin key={`o-${result.generated_at}`} place={origin} kind="origin" onOpen={() => openCheckpoint(0)} />
      <EndpointPin
        key={`d-${result.generated_at}`}
        place={destination}
        kind="destination"
        onOpen={() => openCheckpoint(lastIndex)}
      />
    </>
  );
}

const restTitle = (r: RestStop) =>
  `${r.kind === 'rest_10h' ? '10-hour rest' : '30-minute break'} · mile ${Math.round(r.mile)} · ${formatTime(
    r.start_time,
  )}–${formatTime(r.end_time)}`;

export function RestStopMarkers() {
  const route = useTripStore(selectSelectedRoute);
  if (!route) return null;
  return route.rest_stops.map((rest) => {
    const Icon = rest.kind === 'rest_10h' ? BedDouble : Coffee;
    return (
      <MapMarker key={`${route.id}-${rest.start_time}`} lngLat={[rest.lng, rest.lat]} anchor="bottom" offset={[0, -6]} zIndex={3}>
        <div role="img" aria-label={restTitle(rest)} className="group relative flex flex-col items-center">
          <span className="grid size-6 place-items-center rounded-md border border-sky-300/50 bg-surface-900/95 text-sky-200 shadow-[0_4px_12px_rgb(0_0_0/0.55)] light:border-sky-600/40 light:text-sky-700">
            <Icon aria-hidden className="size-3.5" />
          </span>
          <span aria-hidden className="h-1.5 w-px bg-sky-300/60 light:bg-sky-600/60" />
          <span
            className="pointer-events-none absolute bottom-full mb-1.5 hidden whitespace-nowrap rounded-md border border-line bg-surface-900/95 px-2 py-1 text-[11px] text-ink-muted group-hover:block"
          >
            {restTitle(rest)}
          </span>
        </div>
      </MapMarker>
    );
  });
}
