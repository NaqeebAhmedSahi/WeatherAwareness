import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeparturePicker } from './DeparturePicker';

const MIN = '2027-03-10T10:23';
const MAX = '2027-03-17T10:23';

function Harness({ onChange }: { onChange: (v: string) => void }) {
  const [value, setValue] = useState('2027-03-12T14:00');
  return (
    <DeparturePicker
      id="dep"
      aria-invalid={undefined}
      aria-describedby={undefined}
      value={value}
      min={MIN}
      max={MAX}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

const trigger = () => screen.getByRole('button', { expanded: false });
/** Open the picker and wait for the calendar (it loads lazily). */
const open = async () => {
  fireEvent.click(trigger());
  await screen.findByRole('grid', undefined, { timeout: 5_000 });
};
const dayButton = (day: string) => within(screen.getByRole('grid')).getByText(day).closest('button')!;

describe('DeparturePicker', () => {
  // The calendar is lazy-loaded: fetch it once up front so each test only waits for React.
  beforeAll(() => import('./DepartureCalendar'));
  afterEach(cleanup);

  it('shows the chosen date and time on its button', () => {
    render(<Harness onChange={vi.fn()} />);
    expect(trigger()).toHaveTextContent(/Fri, Mar 12 · 2:00\sPM/);
  });

  it('picks a day, keeping the time, then a time, and closes', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await open();
    expect(screen.getByRole('dialog', { name: 'Choose departure date and time' })).toBeInTheDocument();

    fireEvent.click(dayButton('15'));
    expect(onChange).toHaveBeenLastCalledWith('2027-03-15T14:00');

    const times = within(screen.getByRole('group', { name: 'Departure time' }));
    fireEvent.click(times.getByRole('button', { name: /^4:30\sPM$/ }));
    expect(onChange).toHaveBeenLastCalledWith('2027-03-15T16:30');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger()).toHaveTextContent(/Mon, Mar 15 · 4:30\sPM/);
  });

  it('disables days outside the forecast window', async () => {
    render(<Harness onChange={vi.fn()} />);
    await open();
    expect(dayButton('9')).toBeDisabled();
    expect(dayButton('18')).toBeDisabled();
    expect(dayButton('17')).toBeEnabled();
  });

  it('offers only allowed times on the first day', async () => {
    render(<Harness onChange={vi.fn()} />);
    await open();
    fireEvent.click(dayButton('10'));
    const times = within(screen.getByRole('group', { name: 'Departure time' })).getAllByRole('button');
    expect(times[0]).toHaveTextContent(/^10:30\sAM$/);
  });

  it('closes on Escape and gives focus back to its button', () => {
    render(<Harness onChange={vi.fn()} />);
    fireEvent.click(trigger());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger()).toHaveFocus();
  });
});
