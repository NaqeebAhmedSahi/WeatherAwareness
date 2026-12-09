import { ArrowUpDown } from 'lucide-react';
import type { Ref } from 'react';
import { FieldError } from '../../components/ui/Field';
import { errorId } from '../../components/ui/fieldIds';
import type { PlaceQuery } from '../../types/api';
import { PlaceInput } from './PlaceInput';

interface RouteFieldsProps {
  origin: PlaceQuery;
  destination: PlaceQuery;
  onOriginChange: (value: PlaceQuery) => void;
  onDestinationChange: (value: PlaceQuery) => void;
  onSwap: () => void;
  originError?: string;
  destinationError?: string;
  originRef?: Ref<HTMLInputElement>;
  destinationRef?: Ref<HTMLInputElement>;
}

/** Origin + destination as one grouped control with a dashed "road" between them and a swap button. */
export function RouteFields({
  origin,
  destination,
  onOriginChange,
  onDestinationChange,
  onSwap,
  originError,
  destinationError,
  originRef,
  destinationRef,
}: RouteFieldsProps) {
  return (
    <fieldset>
      <legend className="sr-only">Route</legend>
      <div className="relative rounded-xl border border-line bg-surface-950/70 transition-colors duration-150 focus-within:border-line-strong">
        <PlaceInput
          id="trip-origin"
          label="Origin"
          placeholder="City, address or depot"
          value={origin}
          onChange={onOriginChange}
          invalid={Boolean(originError)}
          describedBy={originError ? errorId('trip-origin') : undefined}
          inputRef={originRef}
          className="rounded-t-[11px] [&>div:first-child]:rounded-t-[11px]"
          marker={<span className="block size-2.5 rounded-full border-2 border-ink-muted" />}
        />
        <div aria-hidden className="ml-10 mr-12 border-t border-line" />
        <PlaceInput
          id="trip-destination"
          label="Destination"
          placeholder="Where the load is going"
          value={destination}
          onChange={onDestinationChange}
          invalid={Boolean(destinationError)}
          describedBy={destinationError ? errorId('trip-destination') : undefined}
          inputRef={destinationRef}
          className="[&>div:first-child]:rounded-b-[11px]"
          marker={<span className="block size-2.5 rounded-[3px] bg-ink" />}
        />
        {/* the dashed connector between the two markers */}
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-[30px] left-[19.5px] top-[30px] border-l border-dashed border-line-strong"
        />
        <button
          type="button"
          onClick={onSwap}
          aria-label="Swap origin and destination"
          title="Swap origin and destination"
          className="absolute right-2.5 top-1/2 z-10 grid size-8 -translate-y-1/2 place-items-center rounded-full border border-line-strong bg-surface-800 text-ink-muted transition-colors duration-150 hover:bg-surface-700 hover:text-ink"
        >
          <ArrowUpDown className="size-3.5" />
        </button>
      </div>
      {originError && <FieldError id={errorId('trip-origin')}>{originError}</FieldError>}
      {destinationError && <FieldError id={errorId('trip-destination')}>{destinationError}</FieldError>}
    </fieldset>
  );
}
