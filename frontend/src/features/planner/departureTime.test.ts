import { describe, expect, it } from 'vitest';
import { relativeDay, timeSlots, withDay } from './departureTime';

const at = (s: string) => new Date(s);
const MIN = at('2027-03-10T10:23');
const MAX = at('2027-03-17T10:23');
const hm = (d: Date) => `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

describe('departure picker times', () => {
  it('lists 15-minute times inside the allowed window only', () => {
    const first = timeSlots(at('2027-03-10T00:00'), MIN, MAX);
    expect(hm(first[0])).toBe('10 10:30');
    expect(hm(first[first.length - 1])).toBe('10 23:45');
    expect(first).toHaveLength(54);
    const last = timeSlots(at('2027-03-17T00:00'), MIN, MAX);
    expect(hm(last[last.length - 1])).toBe('17 10:15');
    expect(timeSlots(at('2027-03-12T00:00'), MIN, MAX)).toHaveLength(96);
    expect(timeSlots(at('2027-03-20T00:00'), MIN, MAX)).toHaveLength(0);
  });

  it('keeps the time of day when the day changes, moved inside the window if needed', () => {
    expect(hm(withDay(at('2027-03-12T00:00'), at('2027-03-10T14:00'), MIN, MAX))).toBe('12 14:00');
    expect(hm(withDay(at('2027-03-10T00:00'), at('2027-03-12T08:00'), MIN, MAX))).toBe('10 10:30');
    expect(hm(withDay(at('2027-03-17T00:00'), at('2027-03-12T14:00'), MIN, MAX))).toBe('17 10:15');
  });

  it('names today and tomorrow', () => {
    const now = at('2027-03-10T23:50');
    expect(relativeDay(at('2027-03-10T08:00'), now)).toBe('Today');
    expect(relativeDay(at('2027-03-11T00:10'), now)).toBe('Tomorrow');
    expect(relativeDay(at('2027-03-13T08:00'), now)).toBeNull();
  });
});
