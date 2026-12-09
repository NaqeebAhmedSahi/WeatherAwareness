import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TripForm } from './TripForm';
import { defaultFormValues } from './formModel';

vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  geocode: vi.fn().mockResolvedValue({ results: [] }),
}));

afterEach(cleanup);

const submitButton = () => screen.getByRole('button', { name: 'Find safest route' });

describe('TripForm', () => {
  it('blocks submit with inline errors and focuses the first invalid field', () => {
    const onSubmit = vi.fn();
    render(<TripForm initialValues={defaultFormValues()} onSubmit={onSubmit} />);
    fireEvent.click(submitButton());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Enter where the trip starts.')).toBeInTheDocument();
    expect(screen.getByText('Enter where the trip ends.')).toBeInTheDocument();
    expect(screen.getByText('Enter the load weight in pounds.')).toBeInTheDocument();
    const origin = screen.getByRole('combobox', { name: 'Origin' });
    expect(origin).toHaveFocus();
    expect(origin).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Load weight')).toHaveAttribute('aria-invalid', 'true');
  });

  it('submits the AnalyzeRequest built from the form', () => {
    const onSubmit = vi.fn();
    const initial = { ...defaultFormValues(), departure: '2026-12-10T08:15' };
    vi.useFakeTimers({ now: new Date('2026-12-10T07:00'), toFake: ['Date'] });
    render(<TripForm initialValues={initial} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /Denver, CO → Salt Lake City, UT/ }));
    const load = screen.getByLabelText('Load weight');
    fireEvent.change(load, { target: { value: '42000' } });
    fireEvent.blur(load);
    expect(load).toHaveValue('42,000');
    fireEvent.click(screen.getByRole('radio', { name: 'Every 50 miles' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Apply HOS rest breaks' }));
    const storm = screen.getByRole('switch', { name: 'Simulate storm (demo)' });
    expect(storm).toBeChecked(); // on by default
    fireEvent.click(storm);
    fireEvent.click(submitButton());
    vi.useRealTimers();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const req = onSubmit.mock.calls[0][0];
    expect(req).toMatchObject({
      origin: { label: 'Denver, Colorado, United States', lat: 39.73924, lng: -104.98486 },
      destination: { label: 'Salt Lake City, Utah, United States', lat: 40.76078, lng: -111.89105 },
      load_lb: 42000,
      sample_interval_mi: 50,
      apply_hos: false,
      scenario: 'live',
    });
    // The local wall time, sent as the UTC instant it names.
    expect(req.departure_time).toBe(new Date('2026-12-10T08:15').toISOString());
  });

  it('picks 1 to 3 simulated storms while the storm is on', () => {
    const onSubmit = vi.fn();
    render(<TripForm initialValues={{ ...defaultFormValues(), load: '38000' }} onSubmit={onSubmit} />);
    const storms = screen.getByRole('radiogroup', { name: 'Storms' });
    expect(within(storms).getByRole('radio', { name: '1 storm' })).toBeChecked();
    fireEvent.click(within(storms).getByRole('radio', { name: '3 storms' }));
    fireEvent.click(screen.getByRole('button', { name: /Denver, CO → Salt Lake City, UT/ }));
    fireEvent.click(submitButton());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ scenario: 'storm_demo', storm_count: 3 });

    fireEvent.click(screen.getByRole('switch', { name: 'Simulate storm (demo)' }));
    expect(screen.queryByRole('radiogroup', { name: 'Storms' })).toBeNull();
  });

  it('an example trip is runnable in one click: it fills a typical load only when none is entered', () => {
    const onSubmit = vi.fn();
    render(<TripForm initialValues={defaultFormValues()} onSubmit={onSubmit} />);
    const load = screen.getByLabelText('Load weight');

    fireEvent.click(screen.getByRole('button', { name: /Denver, CO → Salt Lake City, UT/ }));
    expect(load).toHaveValue('38,000');
    fireEvent.click(submitButton());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ load_lb: 38000, scenario: 'storm_demo' });

    // A weight the driver typed is never overwritten.
    fireEvent.change(load, { target: { value: '45000' } });
    fireEvent.click(screen.getByRole('button', { name: /Chicago, IL → St. Louis, MO/ }));
    expect(load).toHaveValue('45000');
  });

  it('swaps origin and destination', () => {
    render(<TripForm initialValues={defaultFormValues()} onSubmit={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Chicago, IL → St. Louis, MO/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Swap origin and destination' }));
    expect(screen.getByRole('combobox', { name: 'Origin' })).toHaveValue('St. Louis, Missouri, United States');
    expect(screen.getByRole('combobox', { name: 'Destination' })).toHaveValue('Chicago, Illinois, United States');
  });

  it('highlights the load rules that apply to the entered weight', () => {
    render(<TripForm initialValues={defaultFormValues()} onSubmit={() => {}} />);
    const activeRules = () =>
      Array.from(document.querySelectorAll('[data-rule][data-active="true"]')).map((el) =>
        el.getAttribute('data-rule'),
      );
    const load = screen.getByLabelText('Load weight');

    expect(activeRules()).toEqual(['wind_55_plus_any_load']);
    fireEvent.change(load, { target: { value: '30000' } });
    expect(activeRules()).toEqual(['wind_55_plus_any_load']); // rule is strictly > 30,000
    fireEvent.change(load, { target: { value: '35,000' } });
    expect(activeRules()).toEqual(['wind_55_plus_any_load', 'wind_45_54_over_30k_no_travel']);
    fireEvent.click(screen.getByRole('button', { name: '45,000 lb' }));
    expect(activeRules()).toEqual([
      'wind_55_plus_any_load',
      'wind_45_54_over_30k_no_travel',
      'wind_35_44_over_40k_severe',
    ]);
  });

  it('maps server validation errors onto fields until the field is edited', () => {
    render(
      <TripForm
        initialValues={{ ...defaultFormValues(), load: '38,000' }}
        onSubmit={() => {}}
        error={{
          code: 'validation_error',
          message: 'Check the trip details.',
          fields: { load_lb: ['Load is too heavy for this road.'] },
        }}
      />,
    );
    expect(screen.getByText('Load is too heavy for this road.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Load weight'), { target: { value: '30,000' } });
    expect(screen.queryByText('Load is too heavy for this road.')).not.toBeInTheDocument();
  });

  it('shows other server errors in a card with Retry when retrying can help', () => {
    const onRetry = vi.fn();
    render(
      <TripForm
        initialValues={defaultFormValues()}
        onSubmit={() => {}}
        onRetry={onRetry}
        error={{ code: 'weather_unavailable', message: 'Open-Meteo timed out.', fields: null }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Open-Meteo timed out.')).toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
