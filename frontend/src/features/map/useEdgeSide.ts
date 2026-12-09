import { useEffect, useState } from 'react';
import { useMapApi } from './MapContext';

/**
 * Which horizontal edge of the map a point is within `room` px of ('left' | 'right'), or null.
 * Re-evaluated after camera moves and resizes, so HTML labels can open away from the edge
 * instead of being clipped.
 */
export function useEdgeSide(lngLat: [number, number], room: number): 'left' | 'right' | null {
  const { map } = useMapApi();
  const [side, setSide] = useState<'left' | 'right' | null>(null);
  const [lng, lat] = lngLat;
  useEffect(() => {
    const update = () => {
      const x = map.project([lng, lat]).x;
      const width = map.getContainer().clientWidth;
      setSide(x > width - room ? 'right' : x < room ? 'left' : null);
    };
    update();
    map.on('moveend', update);
    map.on('resize', update);
    return () => {
      map.off('moveend', update);
      map.off('resize', update);
    };
  }, [map, lng, lat, room]);
  return side;
}
