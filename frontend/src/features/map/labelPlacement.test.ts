import { describe, expect, it } from 'vitest';
import { chipRect, chooseLabelSlots, overlapArea } from './labelPlacement';

const VIEW = { left: 0, top: 0, right: 1000, bottom: 800 };

describe('chip placement', () => {
  it('builds chip boxes above or below the anchor', () => {
    expect(chipRect({ x: 100, y: 100, side: 'above' }, 80, 20)).toEqual({ left: 60, right: 140, top: 68, bottom: 88 });
    expect(chipRect({ x: 100, y: 100, side: 'below' }, 80, 20)).toEqual({ left: 60, right: 140, top: 112, bottom: 132 });
    expect(overlapArea({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 5, top: 5, right: 20, bottom: 20 })).toBe(25);
    expect(overlapArea({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(0);
  });

  it('takes the best candidate when it is clear', () => {
    const slots = chooseLabelSlots(
      [{ id: 'A', width: 200, height: 26, candidates: [{ x: 400, y: 400, side: 'above' }, { x: 600, y: 400, side: 'above' }] }],
      VIEW,
      [],
    );
    expect(slots.A).toBe(0);
  });

  it('skips candidates hidden under an overlay or off screen', () => {
    const legend = { left: 760, top: 0, right: 1000, bottom: 400 };
    const slots = chooseLabelSlots(
      [
        {
          id: 'A',
          width: 200,
          height: 26,
          candidates: [
            { x: 850, y: 300, side: 'above' }, // under the legend
            { x: 20, y: 300, side: 'above' }, // half off screen
            { x: 500, y: 300, side: 'above' },
          ],
        },
      ],
      VIEW,
      [legend],
    );
    expect(slots.A).toBe(2);
  });

  it('keeps chips from stacking on each other, honouring priority order', () => {
    const shared = { x: 500, y: 300, side: 'above' as const };
    const slots = chooseLabelSlots(
      [
        { id: 'B', width: 200, height: 26, candidates: [shared, { x: 500, y: 600, side: 'below' }] },
        { id: 'C', width: 200, height: 26, candidates: [shared, { x: 200, y: 600, side: 'below' }] },
      ],
      VIEW,
      [],
    );
    expect(slots).toEqual({ B: 0, C: 1 });
  });

  it('falls back to the least-overlapping spot when nothing is clear', () => {
    const wall = { left: 0, top: 0, right: 1000, bottom: 790 };
    const slots = chooseLabelSlots(
      [
        {
          id: 'A',
          width: 100,
          height: 20,
          candidates: [
            { x: 500, y: 300, side: 'above' },
            { x: 500, y: 770, side: 'below' }, // mostly below the wall
          ],
        },
      ],
      { left: 0, top: 0, right: 1000, bottom: 1000 },
      [wall],
    );
    expect(slots.A).toBe(1);
  });
});
