import { beforeEach, describe, expect, it } from 'vitest';
import catalogSample from '../mocks/weather-providers.sample.json';
import type { WeatherProvidersResponse } from '../types/api';
import {
  WEATHER_SOURCE_STORAGE_KEY,
  isWellFormedApiKey,
  providerNeedsKey,
  useWeatherSourceStore,
  weatherApiKeyFor,
} from './useWeatherSourceStore';

const catalog = catalogSample as WeatherProvidersResponse;
const KEY = 'abcDEF0123456789abcdef0123456789';
const OTHER_KEY = 'zyx9876543210_zyx-9876543210';

const initial = useWeatherSourceStore.getState();
beforeEach(() => {
  localStorage.clear();
  useWeatherSourceStore.setState(initial, true);
});
const saved = () => JSON.parse(localStorage.getItem(WEATHER_SOURCE_STORAGE_KEY) ?? '{}').state;

describe('weather source setting', () => {
  it('starts on the automatic source with no keys', () => {
    expect(useWeatherSourceStore.getState()).toMatchObject({ provider: 'auto', keys: {}, catalog: null });
  });

  it('saves the provider and trimmed keys in localStorage, but not the provider list', () => {
    useWeatherSourceStore.getState().setCatalog(catalog);
    useWeatherSourceStore.getState().save('weatherapi', { weatherapi: `  ${KEY}\n`, 'visual-crossing': '   ' });
    expect(saved()).toEqual({ provider: 'weatherapi', keys: { weatherapi: KEY } });
  });

  it('keeps each provider’s key when another provider is chosen', () => {
    const { save } = useWeatherSourceStore.getState();
    save('weatherapi', { weatherapi: KEY });
    save('visual-crossing', { weatherapi: KEY, 'visual-crossing': OTHER_KEY });
    save('auto', { weatherapi: KEY, 'visual-crossing': OTHER_KEY });
    expect(useWeatherSourceStore.getState()).toMatchObject({
      provider: 'auto',
      keys: { weatherapi: KEY, 'visual-crossing': OTHER_KEY },
    });
  });

  it('removes a key saved as empty', () => {
    const { save } = useWeatherSourceStore.getState();
    save('auto', { weatherapi: KEY, 'visual-crossing': OTHER_KEY });
    save('auto', { weatherapi: '', 'visual-crossing': OTHER_KEY });
    expect(useWeatherSourceStore.getState().keys).toEqual({ 'visual-crossing': OTHER_KEY });
    expect(saved().keys).toEqual({ 'visual-crossing': OTHER_KEY });
  });

  it('reports whether requests change: another provider, or another key for the chosen one', () => {
    const { save } = useWeatherSourceStore.getState();
    expect(save('auto', {})).toBe(false);
    expect(save('weatherapi', { weatherapi: KEY })).toBe(true);
    expect(save('weatherapi', { weatherapi: ` ${KEY} ` })).toBe(false);
    expect(save('weatherapi', { weatherapi: OTHER_KEY })).toBe(true);
    // A key for a provider that isn't chosen doesn't change any request.
    expect(save('weatherapi', { weatherapi: OTHER_KEY, openweathermap: KEY })).toBe(false);
  });

  it('ignores malformed saved data', async () => {
    localStorage.setItem(
      WEATHER_SOURCE_STORAGE_KEY,
      JSON.stringify({ state: { provider: 42, keys: { weatherapi: 7, 'pirate-weather': ` ${KEY} ` } }, version: 1 }),
    );
    await useWeatherSourceStore.persist.rehydrate();
    expect(useWeatherSourceStore.getState()).toMatchObject({ provider: 'auto', keys: { 'pirate-weather': KEY } });
  });

  it('restores a saved choice on the next visit', async () => {
    localStorage.setItem(
      WEATHER_SOURCE_STORAGE_KEY,
      JSON.stringify({ state: { provider: 'weatherapi', keys: { weatherapi: KEY } }, version: 1 }),
    );
    await useWeatherSourceStore.persist.rehydrate();
    expect(useWeatherSourceStore.getState()).toMatchObject({ provider: 'weatherapi', keys: { weatherapi: KEY } });
  });
});

describe('which key is sent', () => {
  it('sends the saved key only for a provider that needs one', () => {
    const state = { keys: { weatherapi: KEY, auto: KEY }, catalog: null };
    expect(weatherApiKeyFor('weatherapi', state)).toBe(KEY);
    expect(weatherApiKeyFor('auto', state)).toBeNull();
    expect(weatherApiKeyFor('met-norway', state)).toBeNull();
    expect(weatherApiKeyFor('visual-crossing', state)).toBeNull(); // nothing saved for it
  });

  it('follows the server’s provider list once it is loaded', () => {
    const keyless: WeatherProvidersResponse = {
      ...catalog,
      providers: catalog.providers.map((p) => (p.id === 'weatherapi' ? { ...p, needs_key: false } : p)),
    };
    expect(providerNeedsKey('weatherapi', keyless)).toBe(false);
    expect(weatherApiKeyFor('weatherapi', { keys: { weatherapi: KEY }, catalog: keyless })).toBeNull();
    expect(providerNeedsKey('openweathermap', catalog)).toBe(true);
  });

  it('accepts only key-shaped values', () => {
    expect(isWellFormedApiKey(KEY)).toBe(true);
    expect(isWellFormedApiKey(` ${OTHER_KEY} `)).toBe(true);
    expect(isWellFormedApiKey('short')).toBe(false);
    expect(isWellFormedApiKey('has spaces in the middle')).toBe(false);
    expect(isWellFormedApiKey('key=abc123456789')).toBe(false);
  });
});
