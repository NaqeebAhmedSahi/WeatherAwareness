import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import catalog from '../../mocks/weather-providers.sample.json';
import { ApiError } from '../../lib/api';
import { useSheetStore } from '../../store/useSheetStore';
import { useTripStore } from '../../store/useTripStore';
import { useWeatherSourceStore } from '../../store/useWeatherSourceStore';
import type { AnalyzeResponse } from '../../types/api';
import { SidePanel } from './SidePanel';

const api = vi.hoisted(() => ({
  analyzeTrip: vi.fn(),
  fetchHeatmap: vi.fn(),
  geocode: vi.fn(),
  fetchWeatherProviders: vi.fn(),
}));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  ...api,
}));

const result = sample as unknown as AnalyzeResponse;
const initialWeather = useWeatherSourceStore.getState();

function fillAndSubmit() {
  fireEvent.click(screen.getByRole('button', { name: /Denver, CO → Salt Lake City, UT/ }));
  fireEvent.change(screen.getByLabelText('Load weight'), { target: { value: '38000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find safest route' }));
}

describe('SidePanel', () => {
  beforeEach(() => {
    useTripStore.getState().clearResult();
    useTripStore.setState({ lastRequest: null });
    api.analyzeTrip.mockReset();
    api.fetchHeatmap.mockReset().mockReturnValue(new Promise(() => {}));
    api.geocode.mockReset().mockResolvedValue({ results: [] });
    api.fetchWeatherProviders.mockReset().mockResolvedValue(catalog);
    useWeatherSourceStore.setState(initialWeather, true);
    localStorage.clear();
  });
  afterEach(cleanup);

  it('goes form → planning → results, and wires route + checkpoint interactions to the store', async () => {
    let resolve!: (r: AnalyzeResponse) => void;
    api.analyzeTrip.mockReturnValue(new Promise<AnalyzeResponse>((r) => (resolve = r)));
    render(<SidePanel />);
    fillAndSubmit();

    expect(screen.getByText('Planning your trip…')).toBeInTheDocument();
    expect(api.analyzeTrip.mock.calls[0][0]).toMatchObject({ load_lb: 38000, sample_interval_mi: 25 });

    await act(async () => resolve(result));
    expect(screen.getByRole('heading', { name: /^Route B/ })).toBeInTheDocument();
    expect(screen.getByText(/Simulated storm active/)).toBeInTheDocument();

    // Route cards in safety order; clicking selects on the shared store.
    const ranked = screen.getAllByRole('button', { name: /, rank \d/ }).map((b) => b.getAttribute('aria-label'));
    const viaOf = (id: string) => result.routes.find((r) => r.id === id)!.via;
    expect(ranked).toEqual([
      `Route B, via ${viaOf('B')}, rank 1, recommended`,
      `Route C, via ${viaOf('C')}, rank 2`,
      `Route A, via ${viaOf('A')}, rank 3, fastest`,
    ]);
    const routeA = screen.getByRole('button', { name: /^Route A, .*rank 3/ });
    fireEvent.mouseEnter(routeA);
    expect(useTripStore.getState().hoveredRouteId).toBe('A');
    fireEvent.click(routeA);
    expect(useTripStore.getState().selectedRouteId).toBe('A');
    expect(routeA).toHaveAttribute('aria-pressed', 'true');

    // Checkpoints follow the selection; a row points the map at it and expands.
    const list = screen.getByRole('list', { name: 'Checkpoints on Route A' });
    const row = within(list).getAllByRole('button')[9];
    fireEvent.mouseEnter(row);
    expect(useTripStore.getState().activeCheckpoint).toEqual({ routeId: 'A', index: 9, source: 'list' });
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(within(list).getByText('Why No Travel')).toBeInTheDocument();
    expect(within(list).getByText('≥55 mph wind → No Travel')).toBeInTheDocument();
  });

  it('keeps results visible while a new sample interval loads', async () => {
    api.analyzeTrip.mockResolvedValueOnce(result);
    render(<SidePanel />);
    fillAndSubmit();
    await act(async () => {});
    expect(screen.getByRole('heading', { name: /^Route B/ })).toBeInTheDocument();

    api.analyzeTrip.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole('radio', { name: 'Every 10 miles' }));
    expect(api.analyzeTrip.mock.calls[1][0]).toMatchObject({
      sample_interval_mi: 10,
      origin: result.trip.origin, // resolved coordinates reused
    });
    expect(screen.queryByText('Planning your trip…')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Route B/ })).toBeInTheDocument();
    expect(screen.getByText('Updating checkpoints…')).toBeInTheDocument();
  });

  it('returns to the pre-filled form with an error card when analyze fails', async () => {
    api.analyzeTrip.mockRejectedValueOnce(new ApiError('routing_unavailable', 'OSRM timed out.', 502));
    render(<SidePanel />);
    fillAndSubmit();
    await act(async () => {});

    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('OSRM timed out.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Origin' })).toHaveValue('Denver, Colorado, United States');
    expect(screen.getByLabelText('Load weight')).toHaveValue('38,000');

    api.analyzeTrip.mockResolvedValueOnce(result);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await act(async () => {});
    expect(screen.getByRole('heading', { name: /^Route B/ })).toBeInTheDocument();
  });

  it('Edit trip pre-fills the form; New trip clears it', async () => {
    api.analyzeTrip.mockResolvedValueOnce(result);
    render(<SidePanel />);
    fillAndSubmit();
    await act(async () => {});

    fireEvent.click(screen.getByRole('button', { name: 'Edit trip' }));
    expect(screen.getByLabelText('Load weight')).toHaveValue('38,000');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'New trip' }));
    expect(useTripStore.getState().result).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Origin' })).toHaveValue('');
  });

  it('re-runs the trip on screen as soon as a new weather source is saved', async () => {
    api.analyzeTrip.mockResolvedValueOnce(result);
    render(<SidePanel />);
    fillAndSubmit();
    await act(async () => {});
    expect(
      screen.getByRole('button', { name: 'Weather from Open-Meteo, chosen automatically. Change weather source' }),
    ).toBeInTheDocument();

    // The source chip opens the same settings as the header button.
    fireEvent.click(screen.getByRole('button', { name: /^Weather from Open-Meteo/ }));
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: /MET Norway/ }));
    const served: AnalyzeResponse = {
      ...result,
      trip: { ...result.trip, weather_provider: 'met-norway' },
      sources: { ...result.sources, weather: 'MET Norway' },
    };
    let resolve!: (r: AnalyzeResponse) => void;
    api.analyzeTrip.mockReturnValueOnce(new Promise<AnalyzeResponse>((r) => (resolve = r)));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(api.analyzeTrip.mock.calls[1][0]).toMatchObject({ weather_provider: 'met-norway', origin: result.trip.origin });
    expect(screen.getByRole('heading', { name: /^Route B/ })).toBeInTheDocument(); // results stay while it runs
    expect(screen.getByText('Updating checkpoints…')).toBeInTheDocument();
    await act(async () => resolve(served));
    expect(screen.getByRole('button', { name: 'Weather from MET Norway. Change weather source' })).toBeInTheDocument();
    expect(screen.getByText(/Weather: MET Norway/)).toBeInTheDocument(); // footer
  });

  it('keeps the previous result with a notice when the new weather source fails', async () => {
    api.analyzeTrip.mockResolvedValueOnce(result);
    render(<SidePanel />);
    fillAndSubmit();
    await act(async () => {});

    fireEvent.click(screen.getByRole('button', { name: 'Weather source' }));
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: /MET Norway/ }));
    api.analyzeTrip.mockRejectedValueOnce(new ApiError('weather_unavailable', 'MET Norway did not answer.', 502));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {});

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t switch the weather source');
    expect(alert).toHaveTextContent('MET Norway did not answer. Showing the previous result.');
    expect(screen.getByRole('heading', { name: /^Route B/ })).toBeInTheDocument();

    api.analyzeTrip.mockResolvedValueOnce(result);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(api.analyzeTrip.mock.calls[2][0]).toMatchObject({ weather_provider: 'met-norway' });
  });

  it('sends the user to the weather settings when the server wants a key', async () => {
    api.analyzeTrip.mockRejectedValueOnce(
      new ApiError('validation_error', 'Weather API key: Enter your WeatherAPI.com API key.', 400, {
        weather_api_key: ['Enter your WeatherAPI.com API key.'],
      }),
    );
    render(<SidePanel />);
    fillAndSubmit();
    await act(async () => {});

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The weather source needs a fix');
    expect(within(alert).getAllByText(/Enter your WeatherAPI\.com API key\./)).toHaveLength(1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Weather source' }));
    await act(async () => {});
    expect(screen.getByRole('dialog', { name: 'Weather source' })).toBeInTheDocument();
  });

  it('moves the phone bottom sheet: half for a new trip and its results, full to edit, put for a new interval', async () => {
    useSheetStore.setState({ snap: 'full', heights: { peek: 80, half: 400, full: 830 } });
    let resolve!: (r: AnalyzeResponse) => void;
    api.analyzeTrip.mockReturnValueOnce(new Promise<AnalyzeResponse>((r) => (resolve = r)));
    render(<SidePanel />);
    fillAndSubmit();
    expect(useSheetStore.getState().snap).toBe('half'); // planning: the map shows its progress

    // The driver pulls it up while waiting; the results still bring it back to half.
    act(() => useSheetStore.getState().setSnap('full'));
    await act(async () => resolve(result));
    expect(useSheetStore.getState().snap).toBe('half');
    // The header line of the minimised sheet says what's on screen.
    expect(screen.getByText(/^Denver → Salt Lake City · Route [ABC] recommended$/)).toBeInTheDocument();

    // A new checkpoint interval keeps the sheet where the driver has it.
    act(() => useSheetStore.getState().setSnap('full'));
    api.analyzeTrip.mockResolvedValueOnce({ ...result, generated_at: '2031-01-01T00:00:00Z' });
    fireEvent.click(screen.getByRole('radio', { name: 'Every 10 miles' }));
    await act(async () => {});
    expect(useTripStore.getState().result?.generated_at).toBe('2031-01-01T00:00:00Z');
    expect(useSheetStore.getState().snap).toBe('full');

    act(() => useSheetStore.getState().setSnap('half'));
    fireEvent.click(screen.getByRole('button', { name: 'Edit trip' }));
    expect(useSheetStore.getState().snap).toBe('full');
  });
});
