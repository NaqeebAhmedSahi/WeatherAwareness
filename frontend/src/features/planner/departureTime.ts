/**
 * Departure picker maths on datetime-local values ("2026-12-09T11:30", local wall time): the
 * 15-minute times allowed on a day, and moving a choice to another day within the allowed window.
 */

const SLOT_MIN = 15;
const DAY_MS = 86_400_000;

export const parse = (value: string): Date | null => {
  const d = new Date(value);
  return value && !Number.isNaN(d.getTime()) ? d : null;
};
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const sameDay = (a: Date, b: Date) => startOfDay(a).getTime() === startOfDay(b).getTime();

/** "Today", "Tomorrow" or nothing, for the button text. */
export function relativeDay(d: Date, now: Date): string | null {
  const days = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / DAY_MS);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return null;
}

/** Every 15-minute time on `day` inside [min, max]. */
export function timeSlots(day: Date, min: Date, max: Date): Date[] {
  const slots: Date[] = [];
  for (let i = 0; i < (24 * 60) / SLOT_MIN; i += 1) {
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, i * SLOT_MIN);
    if (t >= min && t <= max && t.getDate() === day.getDate()) slots.push(t);
  }
  return slots;
}

/** `day` at the time of day of `time`, moved to the nearest allowed slot if outside [min, max]. */
export function withDay(day: Date, time: Date, min: Date, max: Date): Date {
  const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.getHours(), time.getMinutes());
  if (t >= min && t <= max) return t;
  const slots = timeSlots(day, min, max);
  if (slots.length === 0) return t < min ? min : max;
  return t < min ? slots[0] : slots[slots.length - 1];
}
