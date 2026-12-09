import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import catalogSample from '../../mocks/weather-providers.sample.json';
import { ApiError } from '../../lib/api';
import { WEATHER_SOURCE_STORAGE_KEY, useWeatherSourceStore } from '../../store/useWeatherSourceStore';
import type { WeatherProvidersResponse, WeatherTestResponse } from '../../types/api';
import { WeatherSourceDialog } from './WeatherSourceDialog';

const api = vi.hoisted(() => ({ fetchWeatherProviders: vi.fn(), testWeatherKey: vi.fn() }));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  ...api,
}));

const catalog = catalogSample as WeatherProvidersResponse;
const KEY = 'abcDEF0123456789abcdef0123456789';
const OTHER_KEY = 'vc_0123456789abcdefXYZ';
const testOk: WeatherTestResponse = {
  ok: true,
  provider: 'WeatherAPI.com',
  sample: { time: '2026-12-09T15:00:00Z', wind_mph: 7.2, temperature_f: 41, summary: 'Overcast' },
};

// jsdom has no scrollIntoView. Recent Chrome returns a promise from it, which must not end up
// as an effect's return value (React would call it as a cleanup and crash).
const scrollIntoView = vi.fn(() => Promise.resolve());
beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView'];
});
afterAll(() => {
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const initial = useWeatherSourceStore.getState();
const onClose = vi.fn();
const onSaved = vi.fn();

async function openDialog() {
  render(<WeatherSourceDialog open onClose={onClose} onSaved={onSaved} updatesTrip />);
  await act(async () => {}); // provider list arrives
}
const pick = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
const keyField = (label = 'WeatherAPI.com') => screen.getByLabelText(`${label} API key`) as HTMLInputElement;
const typeKey = (value: string, label?: string) => fireEvent.change(keyField(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

beforeEach(() => {
  localStorage.clear();
  useWeatherSourceStore.setState(initial, true);
  api.fetchWeatherProviders.mockReset().mockResolvedValue(catalog);
  api.testWeatherKey.mockReset();
  onClose.mockReset();
  onSaved.mockReset();
  scrollIntoView.mockClear();
});
afterEach(cleanup);

describe('WeatherSourceDialog', () => {
  it('lists the server’s providers with what each one needs', async () => {
    await openDialog();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(7);
    expect(screen.getByRole('radio', { name: /Automatic/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Automatic No key needed' })).toHaveAccessibleDescription(
      'Open-Meteo first, then backups when it is busy.',
    );
    expect(screen.getByRole('radio', { name: 'WeatherAPI.com Needs API key' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Pirate Weather Key set on server' })).toBeInTheDocument();
    expect(document.querySelector('input[type="password"]')).toBeNull(); // keyless choice: no key field
  });

  it('saves a keyless choice and reports the change', async () => {
    await openDialog();
    pick(/MET Norway/);
    save();
    expect(useWeatherSourceStore.getState().provider).toBe('met-norway');
    expect(onClose).toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('closes without re-running anything when nothing changed', async () => {
    await openDialog();
    save();
    expect(onClose).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('blocks saving a keyed provider without a key', async () => {
    await openDialog();
    pick(/WeatherAPI\.com/);
    const field = keyField();
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('autocomplete', 'off');
    expect(field).toHaveAttribute('spellcheck', 'false');
    expect(screen.getByRole('link', { name: /Get a free key/ })).toHaveAttribute(
      'href',
      'https://www.weatherapi.com/signup.aspx',
    );
    expect(screen.getByText('Stored only in this browser. Sent only to this app\'s server.')).toBeInTheDocument();

    save();
    const message = 'Enter your API key for WeatherAPI.com, or pick a source that needs no key.';
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(field).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(field).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    expect(useWeatherSourceStore.getState().provider).toBe('auto');

    typeKey('not a key!');
    save();
    expect(screen.getByText(/doesn't look like an API key/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    typeKey(` ${KEY} `);
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    save();
    expect(useWeatherSourceStore.getState()).toMatchObject({ provider: 'weatherapi', keys: { weatherapi: KEY } });
    expect(JSON.parse(localStorage.getItem(WEATHER_SOURCE_STORAGE_KEY)!).state.keys).toEqual({ weatherapi: KEY });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('lets a provider with a server key be saved without one', async () => {
    await openDialog();
    pick(/Pirate Weather/);
    expect(screen.getByLabelText('Pirate Weather API key (optional)')).not.toHaveAttribute('aria-required');
    expect(screen.getByText(/This server already has a Pirate Weather key/)).toBeInTheDocument();
    save();
    expect(useWeatherSourceStore.getState().provider).toBe('pirate-weather');
  });

  it('brings the key field and the test result into view (the list scrolls on phones)', async () => {
    api.testWeatherKey.mockResolvedValueOnce(testOk);
    const { unmount } = render(<WeatherSourceDialog open onClose={onClose} onSaved={onSaved} />);
    await act(async () => {});
    pick(/WeatherAPI\.com/);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    typeKey(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'Test key' }));
    await act(async () => {});
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    pick(/Automatic/); // the panel unmounts: its effects clean up without errors
    unmount();
  });

  it('shows and hides the key', async () => {
    await openDialog();
    pick(/WeatherAPI\.com/);
    typeKey(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
    expect(keyField()).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide key' }));
    expect(keyField()).toHaveAttribute('type', 'password');
  });

  it('tests the typed key and shows a forecast sample', async () => {
    let resolve!: (r: WeatherTestResponse) => void;
    api.testWeatherKey.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    await openDialog();
    pick(/WeatherAPI\.com/);
    typeKey(` ${KEY} `);
    fireEvent.click(screen.getByRole('button', { name: 'Test key' }));

    expect(api.testWeatherKey).toHaveBeenCalledWith('weatherapi', KEY, expect.any(AbortSignal));
    expect(screen.getByRole('button', { name: 'Testing…' })).toBeDisabled();
    await act(async () => resolve(testOk));

    const status = screen.getByRole('status');
    expect(within(status).getByText('Key works.')).toBeInTheDocument();
    expect(status).toHaveTextContent(/WeatherAPI\.com forecast for .*: Overcast, 41°F, wind 7 mph\./);
    // Testing doesn't save.
    expect(useWeatherSourceStore.getState().keys).toEqual({});

    typeKey(OTHER_KEY); // another key: the old result no longer applies
    expect(within(screen.getByRole('status')).queryByText('Key works.')).not.toBeInTheDocument();
  });

  it('shows why a key test failed, without the key', async () => {
    api.testWeatherKey.mockRejectedValueOnce(
      new ApiError('weather_unavailable', 'WeatherAPI.com rejected the API key. Check the key and try again.', 502),
    );
    await openDialog();
    pick(/WeatherAPI\.com/);
    typeKey(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'Test key' }));
    await act(async () => {});
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('WeatherAPI.com rejected the API key. Check the key and try again.');
    expect(status.textContent).not.toContain(KEY);
  });

  it('shows the field message of a validation error from the test', async () => {
    api.testWeatherKey.mockRejectedValueOnce(
      new ApiError('validation_error', 'Check the request.', 400, { weather_api_key: ['Enter your WeatherAPI.com API key.'] }),
    );
    await openDialog();
    pick(/WeatherAPI\.com/);
    typeKey(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'Test key' }));
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('Enter your WeatherAPI.com API key.');
  });

  it('does not test an empty key: it asks for one', async () => {
    await openDialog();
    pick(/WeatherAPI\.com/);
    fireEvent.click(screen.getByRole('button', { name: 'Test key' }));
    expect(api.testWeatherKey).not.toHaveBeenCalled();
    expect(screen.getByText(/Enter your API key for WeatherAPI\.com/)).toBeInTheDocument();
  });

  it('keeps a key per provider while switching, and saves them all', async () => {
    await openDialog();
    pick(/WeatherAPI\.com/);
    typeKey(KEY);
    pick(/Visual Crossing/);
    expect(keyField('Visual Crossing')).toHaveValue('');
    typeKey(OTHER_KEY, 'Visual Crossing');
    pick(/WeatherAPI\.com/);
    expect(keyField()).toHaveValue(KEY);
    pick(/Visual Crossing/);
    expect(keyField('Visual Crossing')).toHaveValue(OTHER_KEY);
    save();
    expect(useWeatherSourceStore.getState()).toMatchObject({
      provider: 'visual-crossing',
      keys: { weatherapi: KEY, 'visual-crossing': OTHER_KEY },
    });
  });

  it('removes a saved key', async () => {
    useWeatherSourceStore.setState({ provider: 'weatherapi', keys: { weatherapi: KEY, 'visual-crossing': OTHER_KEY } });
    await openDialog();
    expect(screen.getByRole('radio', { name: 'WeatherAPI.com Your key saved' })).toBeChecked();
    expect(keyField()).toHaveValue(KEY);

    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
    expect(keyField()).toHaveValue('');
    expect(screen.getByText('The saved key is deleted when you save.')).toBeInTheDocument();
    save(); // still the chosen provider: it can't be left without a key
    expect(useWeatherSourceStore.getState().keys.weatherapi).toBe(KEY);

    pick(/Automatic/);
    save();
    expect(useWeatherSourceStore.getState()).toMatchObject({ provider: 'auto', keys: { 'visual-crossing': OTHER_KEY } });
  });

  it('starts from what is saved each time it opens', async () => {
    const { rerender } = render(<WeatherSourceDialog open onClose={onClose} onSaved={onSaved} />);
    await act(async () => {});
    pick(/WeatherAPI\.com/);
    typeKey(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
    rerender(<WeatherSourceDialog open={false} onClose={onClose} onSaved={onSaved} />); // cancelled
    rerender(<WeatherSourceDialog open onClose={onClose} onSaved={onSaved} />);
    await act(async () => {});
    expect(screen.getByRole('radio', { name: /Automatic/ })).toBeChecked();
    pick(/WeatherAPI\.com/);
    expect(keyField()).toHaveValue('');
    expect(keyField()).toHaveAttribute('type', 'password');
  });

  it('offers a retry when the provider list fails to load', async () => {
    api.fetchWeatherProviders.mockRejectedValueOnce(new ApiError('network_error', "Can't reach the trip planner server."));
    await openDialog();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Can't reach the trip planner server.");
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await act(async () => {});
    expect(screen.getAllByRole('radio')).toHaveLength(7);
  });
});
