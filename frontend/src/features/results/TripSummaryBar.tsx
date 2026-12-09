import { ArrowRight, ChevronRight, CloudSun, Pencil, Plus } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Spinner } from '../../components/ui/Spinner';
import { formatLb, formatWeekdayDateTime, localZoneAbbr, shortPlaceLabel } from '../../lib/format';
import type { SampleInterval, TripEcho } from '../../types/api';
import { SAMPLE_INTERVALS } from '../planner/formModel';

const OPTIONS = SAMPLE_INTERVALS.map((mi) => ({ value: mi, label: String(mi), ariaLabel: `Every ${mi} miles` }));

interface TripSummaryBarProps {
  trip: TripEcho;
  /** Provider(s) that served the forecasts (`sources.weather`). */
  weatherSource: string;
  onOpenWeather: () => void;
  /** Interval currently shown (or being loaded). */
  interval: SampleInterval;
  busy: boolean;
  onIntervalChange: (mi: SampleInterval) => void;
  onEdit: () => void;
  onNewTrip: () => void;
}

export function TripSummaryBar({
  trip,
  weatherSource,
  onOpenWeather,
  interval,
  busy,
  onIntervalChange,
  onEdit,
  onNewTrip,
}: TripSummaryBarProps) {
  // Servers from before the weather source setting don't echo it, and always chose automatically.
  const automatic = (trip.weather_provider ?? 'auto') === 'auto';
  return (
    <div className="border-b border-line px-4 pb-2.5 pt-3 sm:px-5">
      <p
        className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold text-ink"
        title={`${trip.origin.label} → ${trip.destination.label}`}
      >
        <span className="truncate">{shortPlaceLabel(trip.origin.label)}</span>
        <ArrowRight aria-label="to" role="img" className="size-3.5 flex-none text-ink-faint" />
        <span className="truncate">{shortPlaceLabel(trip.destination.label)}</span>
      </p>
      <p className="tabular mt-0.5 flex flex-wrap gap-x-1.5 text-[12px] text-ink-muted">
        <span>
          Departs {formatWeekdayDateTime(trip.departure_time)} {localZoneAbbr(trip.departure_time)}
        </span>
        <span aria-hidden className="text-ink-faint">
          ·
        </span>
        <span>{formatLb(trip.load_lb)}</span>
        <span aria-hidden className="text-ink-faint">
          ·
        </span>
        <span>HOS {trip.apply_hos ? 'on' : 'off'}</span>
      </p>

      <button
        type="button"
        onClick={onOpenWeather}
        aria-haspopup="dialog"
        aria-label={`Weather from ${weatherSource}${automatic ? ', chosen automatically' : ''}. Change weather source`}
        className="group mt-2 inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-line bg-surface-800 pl-2 pr-1.5 text-[11.5px] transition-colors hover:border-line-strong hover:bg-surface-700"
      >
        <CloudSun aria-hidden className="size-3.5 flex-none text-accent-400" />
        <span className="flex-none text-ink-faint">Weather</span>
        <span className="truncate font-medium text-ink">{weatherSource}</span>
        {automatic && <span className="flex-none text-ink-faint">· Auto</span>}
        <ChevronRight aria-hidden className="size-3 flex-none text-ink-faint transition-colors group-hover:text-ink" />
      </button>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span aria-hidden className="text-[12px] text-ink-faint" title="Checkpoint spacing">
          Every
        </span>
        <SegmentedControl<SampleInterval>
          size="sm"
          aria-label="Checkpoint spacing"
          options={OPTIONS}
          value={interval}
          onChange={(mi) => mi !== interval && onIntervalChange(mi)}
          disabled={busy}
        />
        <span aria-hidden className="text-[12px] text-ink-faint">
          mi
        </span>
        <span role="status" className="flex items-center">
          {busy && (
            <>
              <Spinner className="size-3.5" />
              <span className="sr-only">Updating checkpoints…</span>
            </>
          )}
        </span>
        <span className="-mr-1.5 ml-auto flex flex-none items-center">
          <Button variant="ghost" size="sm" onClick={onEdit}>
            <Pencil aria-hidden className="size-3.5" />
            Edit trip
          </Button>
          <Button variant="ghost" size="sm" onClick={onNewTrip}>
            <Plus aria-hidden className="size-3.5" />
            New trip
          </Button>
        </span>
      </div>
    </div>
  );
}
