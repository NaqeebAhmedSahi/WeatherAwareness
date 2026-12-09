import { useEffect, useState } from 'react';
import { ApiError, fetchWeatherProviders } from '../../lib/api';
import { useWeatherSourceStore } from '../../store/useWeatherSourceStore';

/**
 * The server's weather sources, fetched each time the settings open (whether the server holds
 * a key can change) and kept in the store, so a reopened dialog shows the last list at once.
 * `error` is set only while there is nothing to show yet or the last attempt failed.
 */
export function useWeatherProviders(active: boolean) {
  const catalog = useWeatherSourceStore((s) => s.catalog);
  const [error, setError] = useState<string | null>(null);
  const [wasActive, setWasActive] = useState(active);
  const [attempt, setAttempt] = useState(0);
  // A new opening starts clean instead of showing the last opening's failure.
  if (active !== wasActive) {
    setWasActive(active);
    if (active) setError(null);
  }

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    fetchWeatherProviders(controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        useWeatherSourceStore.getState().setCatalog(next);
        setError(null);
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Something unexpected went wrong. Please try again.');
      },
    );
    return () => controller.abort();
  }, [active, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  return { catalog, error, retry };
}
