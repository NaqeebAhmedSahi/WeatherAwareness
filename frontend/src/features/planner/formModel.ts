/**
 * Trip form model: values as the user edits them, client-side validation, and the mapping to
 * and from the wire `AnalyzeRequest`. Pure functions — the React form is a thin shell over this.
 */
import { defaultDepartureLocal, localInputToIso, toDateTimeLocal } from '../../lib/format';
import type { AnalyzeRequest, PlaceQuery, SampleInterval } from '../../types/api';

export type FormField = 'origin' | 'destination' | 'departure' | 'load';
export type FormErrors = Partial<Record<FormField, string>>;

/** Fields in visual order — used to focus the first invalid one. */
export const FIELD_ORDER: readonly FormField[] = ['origin', 'destination', 'departure', 'load'];

export interface TripFormValues {
  origin: PlaceQuery;
  destination: PlaceQuery;
  /** `<input type="datetime-local">` value in the viewer's local time. */
  departure: string;
  /** Load as typed (may contain thousands separators). */
  load: string;
  interval: SampleInterval;
  applyHos: boolean;
  stormDemo: boolean;
  /** Simulated storms when `stormDemo` is on: one per route, fastest route first. */
  stormCount: StormCount;
}

export type StormCount = 1 | 2 | 3;
export const STORM_COUNTS: readonly StormCount[] = [1, 2, 3];
const toStormCount = (n: number | undefined): StormCount => (n === 2 || n === 3 ? n : 1);

export const LOAD_MIN_LB = 1;
export const LOAD_MAX_LB = 200_000;
export const DEPARTURE_PAST_MS = 60 * 60 * 1000;
export const DEPARTURE_FUTURE_MS = 7 * 24 * 60 * 60 * 1000;
export const SAMPLE_INTERVALS: readonly SampleInterval[] = [10, 25, 50];

export const emptyPlace = (): PlaceQuery => ({ label: '', lat: null, lng: null });

export function defaultFormValues(now = new Date()): TripFormValues {
  return {
    origin: emptyPlace(),
    destination: emptyPlace(),
    departure: defaultDepartureLocal(now),
    load: '',
    interval: 25,
    applyHos: true,
    stormDemo: true,
    stormCount: 1,
  };
}

/** Pre-fill the form from the last request ("Edit trip" / after a failed submit). */
export function formValuesFromRequest(req: AnalyzeRequest): TripFormValues {
  const departure = new Date(req.departure_time);
  return {
    origin: { ...req.origin },
    destination: { ...req.destination },
    departure: Number.isNaN(departure.getTime()) ? defaultDepartureLocal() : toDateTimeLocal(departure),
    load: formatLoadInput(String(req.load_lb)),
    interval: req.sample_interval_mi,
    applyHos: req.apply_hos,
    stormDemo: req.scenario === 'storm_demo',
    stormCount: toStormCount(req.storm_count),
  };
}

/** "38,000 lb" → 38000; blank or non-numeric → null. */
export function parseLoad(text: string): number | null {
  const cleaned = text.replace(/[,\s_]/g, '').replace(/lbs?\.?$/i, '');
  if (!cleaned) return null;
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

/** Normalise a typed load for display on blur: "38000" → "38,000". Leaves unparseable text alone. */
export function formatLoadInput(text: string): string {
  const value = parseLoad(text);
  if (value == null) return text.trim();
  return Math.round(value).toLocaleString('en-US');
}

/** min / max for the datetime-local input. */
export function departureBounds(now = new Date()): { min: string; max: string } {
  return {
    min: toDateTimeLocal(new Date(now.getTime() - DEPARTURE_PAST_MS)),
    max: toDateTimeLocal(new Date(now.getTime() + DEPARTURE_FUTURE_MS)),
  };
}

export function validateTripForm(values: TripFormValues, now = new Date()): FormErrors {
  const errors: FormErrors = {};
  const origin = values.origin.label.trim();
  const destination = values.destination.label.trim();

  if (!origin) errors.origin = 'Enter where the trip starts.';
  else if (origin.length > 200) errors.origin = 'Keep the origin under 200 characters.';

  if (!destination) errors.destination = 'Enter where the trip ends.';
  else if (destination.length > 200) errors.destination = 'Keep the destination under 200 characters.';
  else if (origin && origin.toLowerCase() === destination.toLowerCase())
    errors.destination = 'Destination is the same as the origin.';

  const departure = new Date(values.departure).getTime();
  if (!values.departure || Number.isNaN(departure)) {
    errors.departure = 'Choose a departure date and time.';
  } else if (departure < now.getTime() - DEPARTURE_PAST_MS) {
    errors.departure = 'Departure can be at most 1 hour in the past.';
  } else if (departure > now.getTime() + DEPARTURE_FUTURE_MS) {
    errors.departure = 'Forecasts reach 7 days ahead — pick an earlier departure.';
  }

  const load = parseLoad(values.load);
  if (!values.load.trim()) errors.load = 'Enter the load weight in pounds.';
  else if (load == null) errors.load = 'Use digits only, e.g. 38,000.';
  else if (load < LOAD_MIN_LB || load > LOAD_MAX_LB) errors.load = 'Load must be between 1 and 200,000 lb.';

  return errors;
}

export function toAnalyzeRequest(values: TripFormValues): AnalyzeRequest {
  const place = (p: PlaceQuery): PlaceQuery => ({ label: p.label.trim(), lat: p.lat, lng: p.lng });
  return {
    origin: place(values.origin),
    destination: place(values.destination),
    departure_time: localInputToIso(values.departure),
    load_lb: parseLoad(values.load) ?? 0,
    sample_interval_mi: values.interval,
    apply_hos: values.applyHos,
    scenario: values.stormDemo ? 'storm_demo' : 'live',
    ...(values.stormDemo ? { storm_count: values.stormCount } : {}),
  };
}

const SERVER_FIELD_MAP: Record<string, FormField> = {
  origin: 'origin',
  destination: 'destination',
  departure_time: 'departure',
  load_lb: 'load',
};

/**
 * Map a `validation_error.fields` object (e.g. `{ "origin.label": [...], "load_lb": [...] }`)
 * onto form fields; anything that doesn't belong to a visible field is returned in `other`.
 */
export function mapServerFieldErrors(fields: Record<string, string[]> | null | undefined): {
  byField: FormErrors;
  other: string[];
} {
  const byField: FormErrors = {};
  const other: string[] = [];
  for (const [key, messages] of Object.entries(fields ?? {})) {
    const text = messages.join(' ');
    const field = SERVER_FIELD_MAP[key.split(/[.[]/)[0]];
    if (field) byField[field] = byField[field] ? `${byField[field]} ${text}` : text;
    else other.push(text);
  }
  return { byField, other };
}
