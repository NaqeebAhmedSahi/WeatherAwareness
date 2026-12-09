/**
 * Month calendar for the departure picker (react-day-picker, themed with the app's tokens).
 * Loaded on demand: DeparturePicker imports it lazily, so it stays out of the first bundle.
 */
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DayPicker } from 'react-day-picker';

interface DepartureCalendarProps {
  selected: Date | undefined;
  month: Date;
  /** First and last allowed day. */
  min: Date;
  max: Date;
  onSelect: (day: Date | undefined) => void;
  onMonthChange: (month: Date) => void;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export default function DepartureCalendar({ selected, month, min, max, onSelect, onMonthChange }: DepartureCalendarProps) {
  return (
    <DayPicker
      mode="single"
      required
      selected={selected}
      onSelect={onSelect}
      month={month}
      onMonthChange={onMonthChange}
      startMonth={min}
      endMonth={max}
      disabled={[{ before: startOfDay(min) }, { after: max }]}
      showOutsideDays
      fixedWeeks
      autoFocus
      components={{
        Chevron: ({ orientation }) =>
          orientation === 'left' ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />,
      }}
      classNames={{
        root: 'relative',
        months: 'flex',
        month: 'space-y-1',
        month_caption: 'flex h-8 items-center pl-1.5 text-[13px] font-semibold text-ink',
        caption_label: '',
        nav: 'absolute right-0 top-0 z-10 flex gap-0.5',
        button_previous:
          'grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-surface-700 hover:text-ink aria-disabled:pointer-events-none aria-disabled:opacity-30',
        button_next:
          'grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-surface-700 hover:text-ink aria-disabled:pointer-events-none aria-disabled:opacity-30',
        month_grid: 'border-collapse',
        weekdays: '',
        weekday: 'h-7 w-[34px] text-center text-[11px] font-medium text-ink-faint',
        week: '',
        day: 'p-0 text-center',
        day_button: clsx(
          'tabular grid size-[34px] place-items-center rounded-lg text-[13px] text-ink transition-colors',
          'hover:bg-surface-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60',
        ),
        today: '[&>button]:font-semibold [&>button]:text-accent-400',
        selected:
          '[&>button]:bg-accent-500 [&>button]:font-semibold [&>button]:text-on-accent! [&>button]:hover:bg-accent-hover',
        outside: '[&>button]:text-ink-faint/60',
        disabled: '[&>button]:cursor-not-allowed [&>button]:text-ink-faint/30! [&>button]:hover:bg-transparent',
        hidden: 'invisible',
      }}
    />
  );
}
