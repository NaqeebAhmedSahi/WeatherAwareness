/**
 * Departure date and time: a button showing the choice, opening a month calendar (react-day-picker,
 * loaded on first use) beside a 15-minute time list. Days and times outside the allowed window are disabled or left out.
 * Values use the datetime-local format ("2026-12-09T11:30", local wall time), so the form model and
 * its validation are the same as with a native input.
 */
import clsx from 'clsx';
import { CalendarClock, ChevronDown } from 'lucide-react';
import { Suspense, lazy, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { FieldControlProps } from '../../components/ui/Field';
import { defaultDepartureLocal, toDateTimeLocal } from '../../lib/format';
import { parse, relativeDay, sameDay, startOfDay, timeSlots, withDay } from './departureTime';

const loadCalendar = () => import('./DepartureCalendar');
const DepartureCalendar = lazy(loadCalendar);

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

interface DeparturePickerProps extends FieldControlProps {
  value: string;
  /** Earliest and latest allowed departure, in the same format as `value`. */
  min: string;
  max: string;
  onChange: (value: string) => void;
  /** The button that opens the picker (the form focuses it when the departure is invalid). */
  buttonRef?: RefObject<HTMLButtonElement | null>;
}

export function DeparturePicker({ value, min, max, onChange, buttonRef, ...control }: DeparturePickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const ownRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = buttonRef ?? ownRef;
  const listRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  // "Today" / "Tomorrow" are read against this, refreshed each time the picker opens.
  const [now, setNow] = useState(() => new Date());

  const minDate = useMemo(() => parse(min) ?? now, [min, now]);
  const maxDate = useMemo(() => parse(max) ?? now, [max, now]);
  const selected = parse(value);
  // The calendar day being browsed: the chosen one, else the first allowed day.
  const [day, setDay] = useState<Date>(() => startOfDay(selected ?? minDate));
  const slots = useMemo(() => timeSlots(day, minDate, maxDate), [day, minDate, maxDate]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const toggle = () => {
    if (!open) {
      setNow(new Date());
      setDay(startOfDay(selected ?? minDate));
    }
    setOpen(!open);
  };

  // Close on a click or tap outside.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  // Show the chosen time (or the first one) without scrolling the page.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!open || !list) return;
    const target = list.querySelector<HTMLElement>('[aria-pressed="true"]') ?? list.querySelector<HTMLElement>('button');
    if (target) list.scrollTop = target.offsetTop - list.clientHeight / 2 + target.offsetHeight / 2;
  }, [open, day]);

  const pickDay = (d: Date | undefined) => {
    if (!d) return;
    setDay(startOfDay(d));
    onChange(toDateTimeLocal(withDay(d, selected ?? d, minDate, maxDate)));
  };

  const pickTime = (t: Date) => {
    onChange(toDateTimeLocal(t));
    close();
  };

  const pickNow = () => {
    const now = parse(defaultDepartureLocal()) ?? new Date();
    setDay(startOfDay(now));
    onChange(toDateTimeLocal(now));
    close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    }
  };

  const rel = selected ? relativeDay(selected, now) : null;

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        {...control}
        ref={triggerRef}
        type="button"
        onClick={toggle}
        onPointerEnter={() => void loadCalendar()}
        onFocus={() => void loadCalendar()}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={clsx(
          'flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface-950/70 px-3 text-left text-[13px] text-ink',
          'transition-colors duration-150 hover:border-line-strong',
          'focus-visible:border-accent-500/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/25',
          'aria-[invalid=true]:border-risk-severe/70',
          open && 'border-accent-500/70 ring-2 ring-accent-500/25',
        )}
      >
        <CalendarClock aria-hidden className="size-4 flex-none text-ink-faint" />
        {selected ? (
          <span className="tabular min-w-0 flex-1 truncate">
            {rel && <span className="font-medium">{rel} · </span>}
            {dateFmt.format(selected)} · <span className="font-medium">{timeFmt.format(selected)}</span>
          </span>
        ) : (
          <span className="flex-1 text-ink-faint">Choose date and time</span>
        )}
        <ChevronDown aria-hidden className={clsx('size-4 flex-none text-ink-faint transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Choose departure date and time"
          className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-panel border border-line bg-surface-900 p-3 shadow-panel"
        >
          <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2.5">
            <Suspense fallback={<div aria-hidden className="h-[274px] w-[238px]" />}>
              <DepartureCalendar
                selected={selected ?? undefined}
                month={day}
                min={minDate}
                max={maxDate}
                onSelect={pickDay}
                onMonthChange={setDay}
              />
            </Suspense>

            <div className="flex min-w-0 flex-col">
              <p className="flex h-8 items-center px-1 text-[12px] font-medium text-ink-muted">
                {sameDay(day, now) ? 'Today' : dateFmt.format(day)}
              </p>
              <div
                ref={listRef}
                role="group"
                aria-label="Departure time"
                className="h-[236px] space-y-0.5 overflow-y-auto pr-0.5"
              >
                {slots.length === 0 && <p className="px-1 py-2 text-[12px] text-ink-faint">No times this day</p>}
                {slots.map((t) => {
                  const on = selected != null && t.getTime() === selected.getTime();
                  return (
                    <button
                      key={t.getTime()}
                      type="button"
                      aria-pressed={on}
                      onClick={() => pickTime(t)}
                      className={clsx(
                        'tabular block h-8 w-full rounded-lg px-2 text-left text-[12.5px] transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60',
                        on ? 'bg-accent-500 font-semibold text-on-accent' : 'text-ink hover:bg-surface-700',
                      )}
                    >
                      {timeFmt.format(t)}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line pt-2.5">
            <button
              type="button"
              onClick={pickNow}
              className="h-7 rounded-lg border border-line px-2.5 text-[12px] font-medium text-ink-muted transition-colors hover:border-line-strong hover:text-ink"
            >
              Now
            </button>
            <button
              type="button"
              onClick={() => close()}
              className="h-7 rounded-lg bg-surface-700 px-3 text-[12px] font-medium text-ink transition-colors hover:bg-surface-600"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
