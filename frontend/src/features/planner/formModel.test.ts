import { describe, expect, it } from 'vitest';
import { toDateTimeLocal } from '../../lib/format';
import {
  defaultFormValues,
  formValuesFromRequest,
  formatLoadInput,
  mapServerFieldErrors,
  parseLoad,
  toAnalyzeRequest,
  validateTripForm,
} from './formModel';
import type { TripFormValues } from './formModel';

const NOW = new Date('2026-12-09T15:00:00');

function validValues(overrides: Partial<TripFormValues> = {}): TripFormValues {
  return {
    ...defaultFormValues(NOW),
    origin: { label: 'Denver, CO', lat: 39.74, lng: -104.98 },
    destination: { label: 'Salt Lake City, UT', lat: null, lng: null },
    departure: toDateTimeLocal(new Date(NOW.getTime() + 60 * 60 * 1000)),
    load: '38,000',
    ...overrides,
  };
}

describe('parseLoad / formatLoadInput', () => {
  it('accepts separators and a trailing unit', () => {
    expect(parseLoad('38,000')).toBe(38000);
    expect(parseLoad(' 45 000 lb')).toBe(45000);
    expect(parseLoad('80000lbs')).toBe(80000);
  });

  it('rejects blanks and non-numeric text', () => {
    expect(parseLoad('')).toBeNull();
    expect(parseLoad('heavy')).toBeNull();
    expect(parseLoad('-5')).toBeNull();
  });

  it('formats with thousands separators and leaves junk untouched', () => {
    expect(formatLoadInput('38000')).toBe('38,000');
    expect(formatLoadInput('abc')).toBe('abc');
  });
});

describe('validateTripForm', () => {
  it('passes a complete trip', () => {
    expect(validateTripForm(validValues(), NOW)).toEqual({});
  });

  it('requires both places and a load', () => {
    const errors = validateTripForm(defaultFormValues(NOW), NOW);
    expect(Object.keys(errors).sort()).toEqual(['destination', 'load', 'origin']);
  });

  it('rejects identical origin and destination', () => {
    const errors = validateTripForm(
      validValues({ destination: { label: ' denver, co ', lat: null, lng: null } }),
      NOW,
    );
    expect(errors.destination).toMatch(/same as the origin/);
  });

  it('enforces the 1–200,000 lb load range', () => {
    expect(validateTripForm(validValues({ load: '0' }), NOW).load).toMatch(/between 1 and 200,000/);
    expect(validateTripForm(validValues({ load: '200,001' }), NOW).load).toMatch(/between 1 and 200,000/);
    expect(validateTripForm(validValues({ load: '200,000' }), NOW).load).toBeUndefined();
    expect(validateTripForm(validValues({ load: '1' }), NOW).load).toBeUndefined();
  });

  it('keeps departure within now − 1 h … now + 7 days', () => {
    const at = (ms: number) => toDateTimeLocal(new Date(NOW.getTime() + ms));
    const hour = 60 * 60 * 1000;
    expect(validateTripForm(validValues({ departure: at(-2 * hour) }), NOW).departure).toMatch(/1 hour/);
    expect(validateTripForm(validValues({ departure: at(-30 * 60 * 1000) }), NOW).departure).toBeUndefined();
    expect(validateTripForm(validValues({ departure: at(8 * 24 * hour) }), NOW).departure).toMatch(/7 days/);
    expect(validateTripForm(validValues({ departure: '' }), NOW).departure).toMatch(/Choose/);
  });
});

describe('toAnalyzeRequest', () => {
  it('builds the wire request with coordinates, ISO departure and scenario', () => {
    const values = validValues({ interval: 10, applyHos: false, stormDemo: true, departure: '2026-12-09T16:30' });
    const req = toAnalyzeRequest(values);
    expect(req).toMatchObject({
      origin: { label: 'Denver, CO', lat: 39.74, lng: -104.98 },
      destination: { label: 'Salt Lake City, UT', lat: null, lng: null },
      load_lb: 38000,
      sample_interval_mi: 10,
      apply_hos: false,
      scenario: 'storm_demo',
    });
    // The local wall time, sent as the UTC instant it names (DST-safe).
    expect(req.departure_time).toBe(new Date('2026-12-09T16:30').toISOString());
  });

  it('sends the storm count only with the storm on, one storm by default', () => {
    expect(defaultFormValues().stormCount).toBe(1);
    expect(toAnalyzeRequest(validValues({ stormDemo: true, stormCount: 3 })).storm_count).toBe(3);
    expect(toAnalyzeRequest(validValues({ stormDemo: false, stormCount: 3 }))).not.toHaveProperty('storm_count');
    const back = formValuesFromRequest(toAnalyzeRequest(validValues({ stormDemo: true, stormCount: 2 })));
    expect(back.stormCount).toBe(2);
    expect(formValuesFromRequest({ ...toAnalyzeRequest(validValues()), storm_count: undefined }).stormCount).toBe(1);
  });

  it('round-trips through formValuesFromRequest', () => {
    const req = toAnalyzeRequest(validValues({ stormDemo: true }));
    const back = formValuesFromRequest(req);
    expect(toAnalyzeRequest(back)).toEqual(req);
    expect(back.load).toBe('38,000');
  });
});

describe('mapServerFieldErrors', () => {
  it('maps API field names (including nested keys) onto form fields', () => {
    const { byField, other } = mapServerFieldErrors({
      'origin.label': ['Too long.'],
      departure_time: ['Must be within 7 days.'],
      load_lb: ['Ensure this value is less than or equal to 200000.'],
      non_field_errors: ['Something else.'],
    });
    expect(byField).toEqual({
      origin: 'Too long.',
      departure: 'Must be within 7 days.',
      load: 'Ensure this value is less than or equal to 200000.',
    });
    expect(other).toEqual(['Something else.']);
  });

  it('handles null', () => {
    expect(mapServerFieldErrors(null)).toEqual({ byField: {}, other: [] });
  });
});
