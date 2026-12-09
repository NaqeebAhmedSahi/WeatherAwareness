import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSheetStore } from '../../store/useSheetStore';
import type { ActiveCheckpoint } from '../../store/useTripStore';
import { useSheetRoom } from './useSheetRoom';

const fromMap: ActiveCheckpoint = { routeId: 'A', index: 4, source: 'map' };
const fromList: ActiveCheckpoint = { routeId: 'A', index: 4, source: 'list' };

function setup() {
  return renderHook(({ active }: { active: ActiveCheckpoint | null }) => useSheetRoom(active, active != null), {
    initialProps: { active: null as ActiveCheckpoint | null },
  });
}

describe('useSheetRoom (checkpoint details vs the phone bottom sheet)', () => {
  beforeEach(() => useSheetStore.setState({ snap: 'half', heights: { peek: 80, half: 400, full: 830 } }));

  it('lowers the sheet to peek for a checkpoint picked on the map and restores it on close', () => {
    const { rerender } = setup();
    rerender({ active: fromMap });
    expect(useSheetStore.getState().snap).toBe('peek');
    rerender({ active: { ...fromMap, index: 5 } }); // another map pick keeps it low
    expect(useSheetStore.getState().snap).toBe('peek');
    rerender({ active: null });
    expect(useSheetStore.getState().snap).toBe('half');
  });

  it('keeps a height the driver chose while the details were open', () => {
    const { rerender } = setup();
    rerender({ active: fromMap });
    act(() => useSheetStore.getState().setSnap('full'));
    rerender({ active: null });
    expect(useSheetStore.getState().snap).toBe('full');
  });

  it('leaves the sheet alone for picks from the list, and on desktop', () => {
    const { rerender } = setup();
    rerender({ active: fromList });
    expect(useSheetStore.getState().snap).toBe('half');
    rerender({ active: null });

    useSheetStore.setState({ heights: null });
    rerender({ active: fromMap });
    expect(useSheetStore.getState().snap).toBe('half');
  });
});
