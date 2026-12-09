import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaceQuery } from '../../types/api';
import { GEOCODE_DEBOUNCE_MS, PlaceInput } from './PlaceInput';

const geocode = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  geocode,
}));

const PLACES = [
  { label: 'Denver, Colorado, United States', lat: 39.73924, lng: -104.98486 },
  { label: 'Denver City, Texas, United States', lat: 32.96455, lng: -102.82916 },
];

function Harness({ onChange }: { onChange: (v: PlaceQuery) => void }) {
  const [value, setValue] = useState<PlaceQuery>({ label: '', lat: null, lng: null });
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <PlaceInput
        id="origin"
        label="Origin"
        placeholder="City"
        marker={null}
        value={value}
        onChange={(v) => {
          setValue(v);
          onChange(v);
        }}
      />
    </form>
  );
}

/** Let the debounce fire and the mocked request resolve. */
async function flushSearch() {
  await act(async () => {
    vi.advanceTimersByTime(GEOCODE_DEBOUNCE_MS);
  });
  await act(async () => {});
}

describe('PlaceInput', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    geocode.mockReset();
    geocode.mockResolvedValue({ results: PLACES });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('debounces typing into a single geocode request', async () => {
    render(<Harness onChange={() => {}} />);
    const input = screen.getByRole('combobox', { name: 'Origin' });
    fireEvent.change(input, { target: { value: 'de' } });
    fireEvent.change(input, { target: { value: 'den' } });
    await flushSearch();
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(geocode.mock.calls[0][0]).toBe('den');
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('aborts the in-flight request when the user keeps typing', async () => {
    let firstSignal: AbortSignal | undefined;
    geocode.mockImplementationOnce((_q: string, signal: AbortSignal) => {
      firstSignal = signal;
      return new Promise(() => {}); // never resolves
    });
    render(<Harness onChange={() => {}} />);
    const input = screen.getByRole('combobox', { name: 'Origin' });
    fireEvent.change(input, { target: { value: 'den' } });
    await act(async () => {
      vi.advanceTimersByTime(GEOCODE_DEBOUNCE_MS);
    });
    fireEvent.change(input, { target: { value: 'denv' } });
    expect(firstSignal?.aborted).toBe(true);
    await flushSearch();
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('selects a suggestion with the keyboard and keeps its coordinates', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Origin' });
    fireEvent.change(input, { target: { value: 'den' } });
    await flushSearch();

    expect(input).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const first = screen.getAllByRole('option')[0];
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', first.id);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(PLACES[0]);
    expect(input).toHaveValue(PLACES[0].label);
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('img', { name: 'Location confirmed' })).toBeInTheDocument();
  });

  it('typing again clears the chosen coordinates so the backend geocodes the text', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Origin' });
    fireEvent.change(input, { target: { value: 'den' } });
    await flushSearch();
    fireEvent.click(screen.getAllByRole('option')[1]);
    expect(onChange).toHaveBeenLastCalledWith(PLACES[1]);

    fireEvent.change(input, { target: { value: 'Denver City, TX' } });
    expect(onChange).toHaveBeenLastCalledWith({ label: 'Denver City, TX', lat: null, lng: null });
  });

  it('Escape closes the list; no-match state explains the fallback', async () => {
    render(<Harness onChange={() => {}} />);
    const input = screen.getByRole('combobox', { name: 'Origin' });
    fireEvent.change(input, { target: { value: 'den' } });
    await flushSearch();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveAttribute('aria-expanded', 'false');

    geocode.mockResolvedValueOnce({ results: [] });
    fireEvent.change(input, { target: { value: 'atlantis' } });
    await flushSearch();
    expect(screen.getByText(/No matches for “atlantis”/)).toBeVisible();
  });
});
