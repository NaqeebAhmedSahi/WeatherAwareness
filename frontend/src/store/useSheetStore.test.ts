import { beforeEach, describe, expect, it } from 'vitest';
import { nextOnTap, selectSheetCover, snapForRelease, stepSnap, useSheetStore } from './useSheetStore';

const heights = { peek: 80, half: 400, full: 830 };

describe('useSheetStore', () => {
  beforeEach(() => useSheetStore.setState({ snap: 'half', heights: null, settledCover: 0 }));

  it('covers nothing while docked, and at most half the screen once it is a sheet', () => {
    expect(selectSheetCover(useSheetStore.getState())).toBe(0);
    useSheetStore.getState().setHeights(heights);
    expect(selectSheetCover(useSheetStore.getState())).toBe(400);
    useSheetStore.getState().setSnap('peek');
    expect(selectSheetCover(useSheetStore.getState())).toBe(80);
    useSheetStore.getState().setSnap('full');
    expect(selectSheetCover(useSheetStore.getState())).toBe(400);
  });

  it('ignores identical measurements (no re-render per resize callback)', () => {
    useSheetStore.getState().setHeights(heights);
    const first = useSheetStore.getState().heights;
    useSheetStore.getState().setHeights({ ...heights });
    expect(useSheetStore.getState().heights).toBe(first);
  });

  it('steps and taps between snap points', () => {
    expect(stepSnap('half', 1)).toBe('full');
    expect(stepSnap('full', 1)).toBe('full');
    expect(stepSnap('half', -1)).toBe('peek');
    expect(stepSnap('peek', -1)).toBe('peek');
    expect(nextOnTap('peek')).toBe('half');
    expect(nextOnTap('half')).toBe('full');
    expect(nextOnTap('full')).toBe('half');
  });

  it('settles a released drag on the nearest point, or one step on in the direction of a flick', () => {
    expect(snapForRelease(500, 0, heights)).toBe('half');
    expect(snapForRelease(700, 0, heights)).toBe('full');
    expect(snapForRelease(200, 0.2, heights)).toBe('peek'); // slow: nearest
    expect(snapForRelease(200, 1, heights)).toBe('half'); // flick up from below half
    expect(snapForRelease(420, 1, heights)).toBe('full');
    expect(snapForRelease(820, -1, heights)).toBe('half'); // flick down from near full
    expect(snapForRelease(390, -1, heights)).toBe('peek');
    expect(snapForRelease(60, -1, heights)).toBe('peek'); // already below the lowest point
    expect(snapForRelease(900, 2, heights)).toBe('full');
  });
});
