import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeResponse } from '../../types/api';
import { DepartureSuggestion } from './DepartureSuggestion';

const initial = useTripStore.getState();
afterEach(() => {
  cleanup();
  useTripStore.setState(initial, true);
});

const at = '2026-12-10T23:30:00Z';
const result: AnalyzeResponse = {
  ...(sample as unknown as AnalyzeResponse),
  departure_suggestion: { departure_time: at, wait_min: 240, route_id: 'B', high_miles: 0, searched_hours: 24 },
};

describe('DepartureSuggestion', () => {
  it('re-plans at the suggested time when clicked', () => {
    const leaveAt = vi.fn(async () => {});
    useTripStore.setState({ leaveAt });
    render(<DepartureSuggestion result={result} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Show the trip leaving at/ }));
    expect(leaveAt).toHaveBeenCalledWith(at);
  });

  it('disables the button while a re-run is in flight', () => {
    render(<DepartureSuggestion result={result} busy />);
    expect(screen.getByRole('button', { name: /Show the trip leaving at/ })).toBeDisabled();
  });

  it('offers the way back after switching', () => {
    const back = vi.fn(async () => {});
    const from = new Date(Date.parse(result.trip.departure_time) - 4 * 3_600_000).toISOString();
    useTripStore.setState({ suggestedFrom: from, backToOriginalDeparture: back });
    render(<DepartureSuggestion result={{ ...result, departure_suggestion: null }} busy={false} />);
    expect(screen.getByText(/The suggested departure, 4h after the one you picked/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Back to/ }));
    expect(back).toHaveBeenCalled();
  });

  it('shows nothing while a route is clear', () => {
    const { container } = render(<DepartureSuggestion result={{ ...result, departure_suggestion: null }} busy={false} />);
    expect(container).toBeEmptyDOMElement();
  });
});
