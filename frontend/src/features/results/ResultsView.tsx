import clsx from 'clsx';
import { CloudCog, RotateCw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Notice } from '../../components/ui/Notice';
import { RiskSwatch } from '../../components/ui/RiskBadge';
import { formatTime, localZoneAbbr } from '../../lib/format';
import { RISK_LABEL, RISK_LEVELS } from '../../lib/risk';
import { selectSelectedRoute, useTripStore } from '../../store/useTripStore';
import type { AppError } from '../../store/useTripStore';
import type { AnalyzeResponse, SampleInterval } from '../../types/api';
import { isWeatherSourceError } from '../weather/weatherSourceModel';
import { CheckpointList } from './CheckpointList';
import { RecommendationCard } from './RecommendationCard';
import { ResultBanners } from './ResultBanners';
import { RouteList } from './RouteList';
import { TripSummaryBar } from './TripSummaryBar';

interface ResultsViewProps {
  result: AnalyzeResponse;
  /** Interval being shown or re-requested. */
  interval: SampleInterval;
  /** A re-run (new interval) is in flight: keep showing the old result, dimmed. */
  busy: boolean;
  /** The last re-run failed; the previous result is still shown. */
  rerunError: AppError | null;
  rerunErrorTitle?: string;
  onRetry: () => void;
  onOpenWeather: () => void;
  onIntervalChange: (mi: SampleInterval) => void;
  onEdit: () => void;
  onNewTrip: () => void;
}

export function ResultsView({
  result,
  interval,
  busy,
  rerunError,
  rerunErrorTitle = 'Couldn’t update the checkpoints',
  onRetry,
  onOpenWeather,
  onIntervalChange,
  onEdit,
  onNewTrip,
}: ResultsViewProps) {
  const selectedRoute = useTripStore(selectSelectedRoute);
  const recommended = result.routes.find((r) => r.id === result.recommendation.route_id) ?? result.routes[0];
  const shownRoute = selectedRoute ?? recommended;
  const zone = localZoneAbbr(result.trip.departure_time);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <TripSummaryBar
        trip={result.trip}
        weatherSource={result.sources.weather}
        onOpenWeather={onOpenWeather}
        interval={interval}
        busy={busy}
        onIntervalChange={onIntervalChange}
        onEdit={onEdit}
        onNewTrip={onNewTrip}
      />

      <div
        aria-busy={busy || undefined}
        className={clsx('space-y-5 px-4 pb-6 pt-4 transition-opacity duration-200 sm:px-5', busy && 'opacity-55')}
      >
        <div className="space-y-2.5 empty:hidden">
          {rerunError && (
            <Notice
              role="alert"
              tone="danger"
              title={rerunErrorTitle}
              action={
                isWeatherSourceError(rerunError) ? (
                  <Button size="sm" onClick={onOpenWeather}>
                    <CloudCog aria-hidden className="size-3.5" />
                    Weather source
                  </Button>
                ) : (
                  <Button size="sm" onClick={onRetry}>
                    <RotateCw aria-hidden className="size-3.5" />
                    Retry
                  </Button>
                )
              }
            >
              {rerunError.message} Showing the previous result.
            </Notice>
          )}
          <ResultBanners result={result} busy={busy} />
        </div>

        {recommended && (
          <RecommendationCard
            recommendation={result.recommendation}
            route={recommended}
            routeCount={result.routes.length}
          />
        )}

        <section aria-labelledby="routes-heading">
          <h2 id="routes-heading" className="mb-2 text-[13px] font-semibold text-ink">
            Routes <span className="font-normal text-ink-faint">· safest first</span>
          </h2>
          <RouteList result={result} />
          <RiskLegend />
        </section>

        {shownRoute && (
          <section aria-labelledby="checkpoints-heading">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <h2 id="checkpoints-heading" className="text-[13px] font-semibold text-ink">
                Checkpoints <span className="font-normal text-ink-faint">· {shownRoute.name}</span>
              </h2>
              <p className="tabular text-[11.5px] text-ink-faint">
                {shownRoute.checkpoints.length} checkpoints
                {shownRoute.rest_stops.length > 0 &&
                  ` · ${shownRoute.rest_stops.length} rest ${shownRoute.rest_stops.length === 1 ? 'stop' : 'stops'}`}
              </p>
            </div>
            <CheckpointList key={`${shownRoute.id}-${result.generated_at}`} route={shownRoute} />
          </section>
        )}

        <footer className="space-y-1 border-t border-line pt-4 text-[11.5px] leading-relaxed text-ink-faint">
          <p>
            Routing: {result.sources.routing} · Places: {result.sources.geocoding} · Weather: {result.sources.weather}
          </p>
          <p>
            Times shown in {zone} · Planned at {formatTime(result.generated_at)}
          </p>
        </footer>
      </div>
    </div>
  );
}

function RiskLegend() {
  return (
    <ul aria-label="Risk colours" className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5">
      {RISK_LEVELS.map((level) => (
        <li key={level} className="flex items-center gap-1.5 text-[11px] text-ink-faint">
          <RiskSwatch level={level} />
          {RISK_LABEL[level]}
        </li>
      ))}
    </ul>
  );
}
