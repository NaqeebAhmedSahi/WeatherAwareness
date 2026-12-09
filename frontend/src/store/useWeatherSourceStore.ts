/**
 * Weather source setting: which forecast provider the server uses, plus the user's own API key
 * for each provider that needs one. Saved in this browser's localStorage only. lib/api.ts sends
 * the chosen provider's key to this app's server in the X-Weather-Api-Key header, never in a
 * URL or a request body, and nothing here logs it.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { WeatherProviderId, WeatherProvidersResponse } from '../types/api';

export const WEATHER_SOURCE_STORAGE_KEY = 'wx-weather-source';
export const DEFAULT_WEATHER_PROVIDER: WeatherProviderId = 'auto';

/** What the server accepts as a key (it answers 400 otherwise). */
const API_KEY_FORMAT = /^[A-Za-z0-9_-]{8,128}$/;
export const isWellFormedApiKey = (key: string) => API_KEY_FORMAT.test(key.trim());
export const MALFORMED_KEY_MESSAGE = "That doesn't look like an API key. Paste it exactly as the provider shows it.";

/** Providers known to need no key, used until the provider list has been loaded. */
const KEYLESS_PROVIDERS: ReadonlySet<WeatherProviderId> = new Set(['auto', 'open-meteo', 'met-norway']);

interface PersistedWeatherSource {
  provider: WeatherProviderId;
  /** The user's key per provider id. Choosing another provider keeps the others. */
  keys: Record<WeatherProviderId, string>;
}

interface WeatherSourceState extends PersistedWeatherSource {
  /** Provider list from GET /api/weather/providers/ (not saved: `server_key` can change). */
  catalog: WeatherProvidersResponse | null;
  /**
   * Save the chosen provider and the keys (trimmed, empty ones dropped, so an empty key removes
   * it). Returns whether requests change: another provider, or another key for the chosen one.
   */
  save: (provider: WeatherProviderId, keys: Record<WeatherProviderId, string>) => boolean;
  setCatalog: (catalog: WeatherProvidersResponse) => void;
}

function cleanKeys(keys: unknown): Record<WeatherProviderId, string> {
  const out: Record<WeatherProviderId, string> = {};
  if (!keys || typeof keys !== 'object') return out;
  for (const [id, key] of Object.entries(keys)) {
    if (typeof key === 'string' && key.trim()) out[id] = key.trim();
  }
  return out;
}

/** Whether `provider` takes a user key, from the server's list or, before it loads, the known ids. */
export function providerNeedsKey(provider: WeatherProviderId, catalog: WeatherProvidersResponse | null): boolean {
  const meta = catalog?.providers.find((p) => p.id === provider);
  return meta ? meta.needs_key : !KEYLESS_PROVIDERS.has(provider);
}

/** The stored key to send for `provider`: only for a provider that needs one, and only if saved. */
export function weatherApiKeyFor(
  provider: WeatherProviderId,
  state: Pick<WeatherSourceState, 'keys' | 'catalog'> = useWeatherSourceStore.getState(),
): string | null {
  const key = state.keys[provider];
  return key && providerNeedsKey(provider, state.catalog) ? key : null;
}

export const useWeatherSourceStore = create<WeatherSourceState>()(
  persist(
    (set, get) => ({
      provider: DEFAULT_WEATHER_PROVIDER,
      keys: {},
      catalog: null,
      save: (provider, keys) => {
        const before = get();
        const next = cleanKeys(keys);
        set({ provider, keys: next });
        return before.provider !== provider || before.keys[provider] !== next[provider];
      },
      setCatalog: (catalog) => set({ catalog }),
    }),
    {
      name: WEATHER_SOURCE_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ provider, keys }): PersistedWeatherSource => ({ provider, keys }),
      // localStorage can hold anything (an old format, a hand edit): keep only well-formed values.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<PersistedWeatherSource>;
        return {
          ...current,
          provider: typeof saved.provider === 'string' && saved.provider ? saved.provider : current.provider,
          keys: cleanKeys(saved.keys),
        };
      },
    },
  ),
);
