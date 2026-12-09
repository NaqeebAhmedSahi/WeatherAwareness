import type { Place } from '../../types/api';

export interface ExampleTrip {
  id: string;
  origin: Place;
  destination: Place;
}

/** Typical loaded trailer; filled in by an example chip only when the load field is empty. */
export const EXAMPLE_LOAD_LB = 38000;

/** One-click demo trips. Coordinates are included so the backend skips geocoding. */
export const EXAMPLE_TRIPS: readonly ExampleTrip[] = [
  {
    id: 'den-slc',
    origin: { label: 'Denver, Colorado, United States', lat: 39.73924, lng: -104.98486 },
    destination: { label: 'Salt Lake City, Utah, United States', lat: 40.76078, lng: -111.89105 },
  },
  {
    id: 'chi-stl',
    origin: { label: 'Chicago, Illinois, United States', lat: 41.87556, lng: -87.62442 },
    destination: { label: 'St. Louis, Missouri, United States', lat: 38.62775, lng: -90.19956 },
  },
  {
    id: 'dal-hou',
    origin: { label: 'Dallas, Texas, United States', lat: 32.77627, lng: -96.79699 },
    destination: { label: 'Houston, Texas, United States', lat: 29.76043, lng: -95.3698 },
  },
];
