import clsx from 'clsx';
import { MapPinCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { Spinner } from '../../components/ui/Spinner';
import { ApiError, geocode } from '../../lib/api';
import type { Place, PlaceQuery } from '../../types/api';

export const GEOCODE_DEBOUNCE_MS = 250;
const MIN_QUERY_LENGTH = 2;

type SearchStatus = 'idle' | 'loading' | 'done' | 'error';

interface PlaceInputProps {
  id: string;
  label: string;
  placeholder: string;
  value: PlaceQuery;
  onChange: (value: PlaceQuery) => void;
  /** Glyph in the left gutter (origin ring / destination dot). */
  marker: ReactNode;
  invalid?: boolean;
  describedBy?: string;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
}

/**
 * Place autocomplete following the WAI-ARIA combobox pattern (list autocomplete, manual
 * selection). Typing clears any chosen coordinates, so free text is geocoded by the backend;
 * picking a suggestion keeps its lat/lng so the backend skips geocoding.
 */
export function PlaceInput({
  id,
  label,
  placeholder,
  value,
  onChange,
  marker,
  invalid,
  describedBy,
  inputRef,
  className,
}: PlaceInputProps) {
  const listboxId = `${id}-listbox`;
  const optionId = (i: number) => `${id}-option-${i}`;

  /** Text to search for; `null` when the value was set by a selection (no search wanted). */
  const [query, setQuery] = useState<string | null>(null);
  const [results, setResults] = useState<Place[]>([]);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    if (query == null || query.trim().length < MIN_QUERY_LENGTH) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setStatus('loading');
      geocode(query, controller.signal).then(
        (res) => {
          if (controller.signal.aborted) return;
          setResults(res.results);
          setActiveIndex(-1);
          setStatus('done');
        },
        (err: unknown) => {
          if (controller.signal.aborted || (err instanceof ApiError && err.code === 'aborted')) return;
          setResults([]);
          setStatus('error');
        },
      );
    }, GEOCODE_DEBOUNCE_MS);
    // A newer keystroke cancels both the pending debounce and any in-flight request.
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const hasQuery = query != null && query.trim().length >= MIN_QUERY_LENGTH;
  const showPopup = open && hasQuery && (status !== 'idle' || results.length > 0);
  const showList = showPopup && results.length > 0;
  const pinned = value.lat != null && value.lng != null;

  const select = (place: Place) => {
    onChange({ label: place.label, lat: place.lat, lng: place.lng });
    setQuery(null);
    setResults([]);
    setStatus('idle');
    setOpen(false);
    setActiveIndex(-1);
  };

  const onInput = (text: string) => {
    onChange({ label: text, lat: null, lng: null });
    setQuery(text);
    setOpen(true);
    setActiveIndex(-1);
    if (text.trim().length < MIN_QUERY_LENGTH) {
      setResults([]);
      setStatus('idle');
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        if (!hasQuery || results.length === 0) return;
        event.preventDefault();
        if (!showList) {
          setOpen(true);
          setActiveIndex(0);
        } else {
          setActiveIndex((i) => (i + 1) % results.length);
        }
        break;
      case 'ArrowUp':
        if (!showList) return;
        event.preventDefault();
        setActiveIndex((i) => (i <= 0 ? results.length - 1 : i - 1));
        break;
      case 'Enter':
        if (showList && activeIndex >= 0) {
          event.preventDefault(); // pick the suggestion instead of submitting the form
          select(results[activeIndex]);
        }
        break;
      case 'Escape':
        if (showPopup) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          setActiveIndex(-1);
        }
        break;
      case 'Tab':
        setOpen(false);
        break;
    }
  };

  const liveMessage =
    !hasQuery || status === 'idle'
      ? ''
      : status === 'loading'
        ? 'Searching places'
        : status === 'error'
          ? 'Suggestions unavailable'
          : results.length === 0
            ? 'No matching places'
            : `${results.length} suggestion${results.length === 1 ? '' : 's'}. Use up and down arrows to choose.`;

  return (
    <div className={clsx('relative', className)}>
      <div className="flex items-center gap-3 py-2 pl-3 pr-12 transition-colors duration-150 focus-within:bg-surface-800/70">
        <span aria-hidden className="flex w-4 flex-none justify-center">
          {marker}
        </span>
        <div className="min-w-0 flex-1">
          <label
            htmlFor={id}
            className={clsx(
              'block text-[11px] font-medium uppercase tracking-[0.08em]',
              invalid ? 'text-risk-severe' : 'text-ink-faint',
            )}
          >
            {label}
          </label>
          <input
            ref={inputRef}
            id={id}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showList}
            aria-controls={listboxId}
            aria-activedescendant={showList && activeIndex >= 0 ? optionId(activeIndex) : undefined}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            value={value.label}
            onChange={(e) => onInput(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => hasQuery && setOpen(true)}
            onBlur={() => setOpen(false)}
            className="block h-6 w-full truncate bg-transparent text-[14px] text-ink placeholder:text-ink-faint focus-visible:outline-none"
          />
        </div>
        <span className="flex w-4 flex-none justify-center">
          {status === 'loading' ? (
            <Spinner className="size-3.5" />
          ) : pinned ? (
            <MapPinCheck aria-label="Location confirmed" role="img" className="size-3.5 text-ink-faint" />
          ) : null}
        </span>
      </div>

      <p className="sr-only" aria-live="polite">
        {liveMessage}
      </p>

      <div
        hidden={!showPopup}
        className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-line-strong bg-surface-800 p-1 shadow-[0_16px_40px_-12px_rgb(0_0_0/0.8)] light:shadow-[0_16px_40px_-12px_rgb(15_23_42/0.25)]"
      >
        <ul id={listboxId} role="listbox" aria-label={`${label} suggestions`}>
          {results.map((place, i) => {
            const [head, ...rest] = place.label.split(',');
            return (
              <li
                key={`${place.label}-${place.lat}-${place.lng}`}
                id={optionId(i)}
                role="option"
                aria-selected={i === activeIndex}
                onMouseDown={(e) => e.preventDefault()} // keep focus in the input
                onClick={() => select(place)}
                onMouseEnter={() => setActiveIndex(i)}
                className={clsx(
                  'flex cursor-pointer items-baseline gap-2 truncate rounded-lg px-2.5 py-2 text-[13px]',
                  i === activeIndex ? 'bg-surface-600 text-ink' : 'text-ink-muted',
                )}
              >
                <span className="font-medium text-ink">{head}</span>
                <span className="truncate text-[12px] text-ink-faint">{rest.join(',').trim()}</span>
              </li>
            );
          })}
        </ul>
        {results.length === 0 && (
          <p className="px-2.5 py-2 text-[12px] leading-snug text-ink-muted">
            {status === 'loading' ? (
              'Searching…'
            ) : status === 'error' ? (
              'Suggestions are unavailable right now — the trip planner will look up what you typed.'
            ) : (
              <>
                No matches for “{query?.trim()}”. The trip planner will still try to find it when you plan.
              </>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
