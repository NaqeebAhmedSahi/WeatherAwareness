import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeResponse } from '../../types/api';
import { MapStatus } from './MapOverlays';

const result = sample as unknown as AnalyzeResponse;
const realLoadHeatmap = useTripStore.getState().loadHeatmap;

describe('MapStatus heatmap pill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTripStore.setState({ result, analyzeStatus: 'success', heatmapStatus: 'loading', heatmapError: null });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useTripStore.setState({ loadHeatmap: realLoadHeatmap });
    useTripStore.getState().clearResult();
  });

  it('shows the heatmap loading with the time spent, and explains a slow load', () => {
    render(<MapStatus />);
    expect(screen.getByText('Loading weather heatmap…')).toBeInTheDocument();
    expect(screen.queryByText('5 s')).toBeNull();

    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.getByText('5 s')).toBeInTheDocument();
    expect(screen.queryByText(/first load of a new corridor/)).toBeNull();

    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.getByText(/first load of a new corridor/)).toBeInTheDocument();

    act(() => useTripStore.setState({ heatmapStatus: 'success' }));
    expect(screen.queryByText('Loading weather heatmap…')).toBeNull();
  });

  it('offers a retry when the heatmap fails', () => {
    const loadHeatmap = vi.fn(async () => {});
    useTripStore.setState({ heatmapStatus: 'error', loadHeatmap });
    render(<MapStatus />);
    expect(screen.getByText('Weather heatmap unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(loadHeatmap).toHaveBeenCalledOnce();
  });

  it('shows only "Updating routes…" while the routes themselves reload', () => {
    useTripStore.setState({ analyzeStatus: 'loading' });
    render(<MapStatus />);
    expect(screen.getByText('Updating routes…')).toBeInTheDocument();
    expect(screen.queryByText('Loading weather heatmap…')).toBeNull();
  });
});
