import { CircleAlert, CloudCog, RotateCw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Notice } from '../../components/ui/Notice';
import type { AppError } from '../../store/useTripStore';
import { isWeatherSourceError } from '../weather/weatherSourceModel';

const TITLES: Record<string, string> = {
  validation_error: 'Some trip details need a fix',
  geocode_not_found: 'We couldn’t find that place',
  same_location: 'Origin and destination are the same place',
  no_route: 'No drivable route between these places',
  routing_unavailable: 'The routing service didn’t respond',
  weather_unavailable: 'The weather service didn’t respond',
  geocoding_unavailable: 'The place search service didn’t respond',
  network_error: 'Can’t reach the trip planner',
  internal_error: 'The trip couldn’t be planned',
};

/** Failures worth retrying as-is; the others need the user to change the trip. */
const RETRYABLE = new Set([
  'routing_unavailable',
  'weather_unavailable',
  'geocoding_unavailable',
  'network_error',
  'internal_error',
]);

export function AnalyzeErrorCard({
  error,
  otherMessages = [],
  onRetry,
  retrying = false,
  onOpenWeather,
}: {
  error: AppError;
  /** Server validation messages that don't belong to a visible field. */
  otherMessages?: string[];
  onRetry?: () => void;
  retrying?: boolean;
  /** Opens the weather source settings, offered when they caused the error. */
  onOpenWeather?: () => void;
}) {
  const retryable = RETRYABLE.has(error.code) && onRetry;
  const weatherSettings = isWeatherSourceError(error) && onOpenWeather;
  // The summary message often repeats a field message already.
  const extra = otherMessages.filter((m) => !error.message.includes(m));
  return (
    <Notice
      role="alert"
      tone="danger"
      icon={<CircleAlert />}
      title={weatherSettings ? 'The weather source needs a fix' : (TITLES[error.code] ?? TITLES.internal_error)}
      action={
        weatherSettings ? (
          <Button size="sm" onClick={onOpenWeather}>
            <CloudCog aria-hidden className="size-3.5" />
            Weather source
          </Button>
        ) : retryable ? (
          <Button size="sm" onClick={onRetry} disabled={retrying}>
            <RotateCw className="size-3.5" />
            Retry
          </Button>
        ) : undefined
      }
    >
      <p>{error.message}</p>
      {extra.length > 0 && (
        <ul className="mt-1 list-disc pl-4">
          {extra.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
    </Notice>
  );
}
