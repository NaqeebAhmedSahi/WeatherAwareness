/**
 * React ↔ MapLibre DOM bridges: markers and controls whose content is rendered by React through
 * a portal, while MapLibre owns positioning. The MapLibre objects are created once per mount and
 * moved imperatively, so prop changes never re-create them.
 */
import { Marker } from 'maplibre-gl';
import type { ControlPosition, IControl, PointLike, PositionAnchor } from 'maplibre-gl';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LngLat } from '../../types/api';
import { useMapApi } from './MapContext';

interface MapMarkerProps {
  lngLat: LngLat;
  anchor?: PositionAnchor;
  offset?: PointLike;
  /** Stacking order among markers (selected chip above the others). */
  zIndex?: number;
  hidden?: boolean;
  /** Decorative marker: clicks and taps go through it to the map and markers underneath. */
  passThrough?: boolean;
  children: ReactNode;
}

export function MapMarker({ lngLat, anchor = 'center', offset, zIndex, hidden, passThrough, children }: MapMarkerProps) {
  const { map } = useMapApi();
  // `anchor` / `offset` are fixed for a marker's lifetime (remount with a new `key` to change them).
  const [marker] = useState(() => {
    const element = document.createElement('div');
    element.className = 'wx-marker';
    return new Marker({ element, anchor, offset });
  });

  const [lng, lat] = lngLat;
  // Declared before the add effect so the position is set before the first `addTo`.
  useEffect(() => {
    marker.setLngLat([lng, lat]);
  }, [marker, lng, lat]);

  useEffect(() => {
    marker.addTo(map);
    return () => {
      marker.remove();
    };
  }, [marker, map]);

  // Only touch our own styles: MapLibre owns the element's classes (`maplibregl-marker` positions it).
  useEffect(() => {
    const { style } = marker.getElement();
    style.zIndex = zIndex == null ? '' : String(zIndex);
    style.visibility = hidden ? 'hidden' : '';
    style.pointerEvents = passThrough ? 'none' : '';
  }, [marker, zIndex, hidden, passThrough]);

  return createPortal(children, marker.getElement());
}

/** A MapLibre control slot (stacks with the built-in controls) rendered by React. */
export function MapControl({ position, children }: { position: ControlPosition; children: ReactNode }) {
  const { map } = useMapApi();
  const [element] = useState(() => {
    const el = document.createElement('div');
    el.className = 'maplibregl-ctrl maplibregl-ctrl-group wx-ctrl';
    return el;
  });
  useEffect(() => {
    const control: IControl = { onAdd: () => element, onRemove: () => element.remove() };
    map.addControl(control, position);
    return () => {
      map.removeControl(control);
    };
  }, [map, element, position]);
  return createPortal(children, element);
}
