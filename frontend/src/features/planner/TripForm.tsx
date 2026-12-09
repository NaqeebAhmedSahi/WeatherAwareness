import { ArrowRight, CloudSnow, Timer } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Spinner } from '../../components/ui/Spinner';
import { SwitchRow } from '../../components/ui/Switch';
import { localZoneAbbr, shortPlaceLabel } from '../../lib/format';
import type { AppError } from '../../store/useTripStore';
import type { AnalyzeRequest, PlaceQuery, SampleInterval } from '../../types/api';
import { AnalyzeErrorCard } from './AnalyzeErrorCard';
import { DeparturePicker } from './DeparturePicker';
import { EXAMPLE_LOAD_LB, EXAMPLE_TRIPS } from './examples';
import type { ExampleTrip } from './examples';
import {
  FIELD_ORDER,
  SAMPLE_INTERVALS,
  STORM_COUNTS,
  departureBounds,
  formatLoadInput,
  mapServerFieldErrors,
  toAnalyzeRequest,
  validateTripForm,
} from './formModel';
import type { FormErrors, FormField, StormCount, TripFormValues } from './formModel';
import { LoadWeightField } from './LoadWeightField';
import { RouteFields } from './RouteFields';

const INTERVAL_OPTIONS = SAMPLE_INTERVALS.map((mi) => ({
  value: mi,
  label: `${mi} mi`,
  ariaLabel: `Every ${mi} miles`,
}));

const STORM_COUNT_OPTIONS = STORM_COUNTS.map((n) => ({
  value: n,
  label: String(n),
  ariaLabel: n === 1 ? '1 storm' : `${n} storms`,
}));

interface TripFormProps {
  initialValues: TripFormValues;
  onSubmit: (request: AnalyzeRequest) => void;
  /** Last analyze failure for this form (validation errors are mapped onto fields). */
  error?: AppError | null;
  onRetry?: () => void;
  /** Present when editing an existing result: returns to it without re-running. */
  onCancel?: () => void;
  submitting?: boolean;
  onOpenWeather?: () => void;
}

export function TripForm({
  initialValues,
  onSubmit,
  error,
  onRetry,
  onCancel,
  submitting = false,
  onOpenWeather,
}: TripFormProps) {
  const [values, setValues] = useState(initialValues);
  const [attempted, setAttempted] = useState(false);
  // Server field errors stay until the user edits that field.
  const [editedSinceError, setEditedSinceError] = useState<ReadonlySet<FormField>>(new Set());
  const [trackedError, setTrackedError] = useState(error);
  if (trackedError !== error) {
    setTrackedError(error);
    setEditedSinceError(new Set());
  }

  const originRef = useRef<HTMLInputElement>(null);
  const destinationRef = useRef<HTMLInputElement>(null);
  const departureRef = useRef<HTMLButtonElement>(null);
  const loadRef = useRef<HTMLInputElement>(null);

  // Zone of the chosen departure (it can differ from today's across a DST change).
  const zone = localZoneAbbr(values.departure);
  const bounds = useMemo(() => departureBounds(), []);

  const server = useMemo(
    () => mapServerFieldErrors(error?.code === 'validation_error' ? error.fields : null),
    [error],
  );
  const clientErrors: FormErrors = attempted ? validateTripForm(values) : {};
  const errorFor = (field: FormField) =>
    clientErrors[field] ?? (editedSinceError.has(field) ? undefined : server.byField[field]);

  const update = <K extends keyof TripFormValues>(key: K, value: TripFormValues[K], field?: FormField) => {
    setValues((v) => ({ ...v, [key]: value }));
    if (field && !editedSinceError.has(field)) setEditedSinceError(new Set(editedSinceError).add(field));
  };

  const applyExample = (example: ExampleTrip) => {
    // Fill a typical load only if none was entered, so one click is enough to run an example.
    setValues((v) => ({
      ...v,
      origin: { ...example.origin },
      destination: { ...example.destination },
      load: v.load.trim() ? v.load : formatLoadInput(String(EXAMPLE_LOAD_LB)),
    }));
    setEditedSinceError(new Set(editedSinceError).add('origin').add('destination').add('load'));
  };

  const swap = () => {
    setValues((v) => ({ ...v, origin: v.destination, destination: v.origin }));
    setEditedSinceError(new Set(editedSinceError).add('origin').add('destination'));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    const errors = validateTripForm(values);
    const firstInvalid = FIELD_ORDER.find((f) => errors[f]);
    if (firstInvalid) {
      const target = { origin: originRef, destination: destinationRef, departure: departureRef, load: loadRef };
      target[firstInvalid].current?.focus();
      return;
    }
    onSubmit(toAnalyzeRequest(values));
  };

  const showErrorCard = error && !(error.code === 'validation_error' && server.other.length === 0 && error.fields);

  return (
    <form noValidate onSubmit={handleSubmit} aria-label="Plan a trip" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-6 pt-4 sm:px-5">
        {showErrorCard && (
          <AnalyzeErrorCard
            error={error}
            otherMessages={server.other}
            onRetry={onRetry}
            retrying={submitting}
            onOpenWeather={onOpenWeather}
          />
        )}

        <div className="space-y-2.5">
          <RouteFields
            origin={values.origin}
            destination={values.destination}
            onOriginChange={(v: PlaceQuery) => update('origin', v, 'origin')}
            onDestinationChange={(v: PlaceQuery) => update('destination', v, 'destination')}
            onSwap={swap}
            originError={errorFor('origin')}
            destinationError={errorFor('destination')}
            originRef={originRef}
            destinationRef={destinationRef}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-[11px] text-ink-faint">Examples</span>
            {EXAMPLE_TRIPS.map((example) => (
              <button
                key={example.id}
                type="button"
                onClick={() => applyExample(example)}
                className="h-6 rounded-full border border-line px-2.5 text-[11.5px] text-ink-muted transition-colors duration-150 hover:border-line-strong hover:text-ink"
              >
                {shortPlaceLabel(example.origin.label)} → {shortPlaceLabel(example.destination.label)}
              </button>
            ))}
          </div>
        </div>

        <Field
          id="trip-departure"
          label="Departure"
          aside={<span className="text-[11px] text-ink-faint">Your local time · {zone}</span>}
          hint="Weather is read for the hour the truck reaches each checkpoint, starting from this time."
          error={errorFor('departure')}
        >
          {(control) => (
            <DeparturePicker
              {...control}
              buttonRef={departureRef}
              min={bounds.min}
              max={bounds.max}
              value={values.departure}
              onChange={(v) => update('departure', v, 'departure')}
            />
          )}
        </Field>

        <LoadWeightField
          value={values.load}
          onChange={(v) => update('load', v, 'load')}
          error={errorFor('load')}
          inputRef={loadRef}
        />

        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <p id="trip-interval-label" className="text-[12px] font-medium text-ink-muted">
              Checkpoint spacing
            </p>
            <span className="text-[11px] text-ink-faint">Weather sampled every N miles</span>
          </div>
          <SegmentedControl<SampleInterval>
            aria-labelledby="trip-interval-label"
            options={INTERVAL_OPTIONS}
            value={values.interval}
            onChange={(v) => update('interval', v)}
            className="flex w-full"
          />
        </div>

        <div className="divide-y divide-line rounded-xl border border-line">
          <div className="p-3">
            <SwitchRow
              icon={<Timer className="size-4" />}
              label="Apply HOS rest breaks"
              description="30-min break after 8 h of driving, 10-h rest after 11 h. Shifts later ETAs."
              checked={values.applyHos}
              onChange={(v) => update('applyHos', v)}
            />
          </div>
          <div className="p-3">
            <SwitchRow
              icon={<CloudSnow className="size-4" />}
              label="Simulate storm (demo)"
              description="Adds a clearly labelled synthetic blizzard to the live forecast, to show how the risk rules react on a calm day. It peaks for a truck leaving now, so a later departure meets less of it."
              checked={values.stormDemo}
              onChange={(v) => update('stormDemo', v)}
            />
            {values.stormDemo && (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 pl-7">
                <div className="min-w-0">
                  <p id="trip-storms-label" className="text-[12.5px] font-medium text-ink">
                    Storms
                  </p>
                  <p id="trip-storms-desc" className="text-[11px] leading-snug text-ink-faint">
                    One per route, fastest route first. Each gets its own circle on the map.
                  </p>
                </div>
                <SegmentedControl<StormCount>
                  aria-labelledby="trip-storms-label"
                  aria-describedby="trip-storms-desc"
                  options={STORM_COUNT_OPTIONS}
                  value={values.stormCount}
                  onChange={(v) => update('stormCount', v)}
                  size="sm"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-none items-center gap-2 border-t border-line bg-surface-900 px-4 py-3 sm:px-5">
        {onCancel && (
          <Button variant="ghost" size="lg" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" size="lg" className="flex-1" disabled={submitting}>
          Find safest route
          {submitting ? <Spinner className="size-4 text-on-accent" /> : <ArrowRight aria-hidden className="size-4" />}
        </Button>
      </div>
    </form>
  );
}
