/** Pure rules behind the weather source settings. */
import { ApiError } from '../../lib/api';
import { MALFORMED_KEY_MESSAGE, isWellFormedApiKey } from '../../store/useWeatherSourceStore';
import type { AppError } from '../../store/useTripStore';
import type { WeatherProvider } from '../../types/api';

/** The user must bring a key: the provider needs one and the server doesn't have its own. */
export const keyRequired = (p: WeatherProvider) => p.needs_key && !p.server_key;

/** Why `draft` can't be saved (or tested) for `p`, or null when it can. */
export function keyProblem(p: WeatherProvider, draft: string): string | null {
  const key = draft.trim();
  if (!key) {
    return keyRequired(p) ? `Enter your API key for ${p.label}, or pick a source that needs no key.` : null;
  }
  return isWellFormedApiKey(key) ? null : MALFORMED_KEY_MESSAGE;
}

export type KeyStatus = 'none-needed' | 'server' | 'saved' | 'needed';

export function keyStatus(p: WeatherProvider, hasSavedKey: boolean): KeyStatus {
  if (!p.needs_key) return 'none-needed';
  if (hasSavedKey) return 'saved';
  return p.server_key ? 'server' : 'needed';
}

export const KEY_STATUS_LABEL: Record<KeyStatus, string> = {
  'none-needed': 'No key needed',
  server: 'Key set on server',
  saved: 'Your key saved',
  needed: 'Needs API key',
};

/** A request was refused because of the weather settings (missing or malformed key, unknown id). */
export const isWeatherSourceError = (error: AppError) =>
  error.code === 'validation_error' && ['weather_api_key', 'weather_provider'].some((f) => f in (error.fields ?? {}));

/** A failed key test as one sentence for the user (the server never echoes the key). */
export function keyTestError(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Something unexpected went wrong. Please try again.';
  return err.fields?.weather_api_key?.[0] ?? err.message;
}
