/**
 * Phones and tablets (< lg): the trip panel is a bottom sheet over a full-bleed map. This store
 * says where the sheet is going (`snap`) and how tall each snap point is, so the map can keep
 * routes, the forecast timeline and checkpoint details clear of it.
 * Desktop: `heights` is null and nothing covers the map.
 */
import { create } from 'zustand';

export type SheetSnap = 'peek' | 'half' | 'full';
/** Lowest to highest. */
export const SHEET_SNAPS: readonly SheetSnap[] = ['peek', 'half', 'full'];
export type SheetHeights = Record<SheetSnap, number>;

interface SheetState {
  snap: SheetSnap;
  /** Height in px of each snap point, or null while the panel is docked beside the map. */
  heights: SheetHeights | null;
  /** Map height the sheet covers once it has stopped moving (0 when docked). */
  settledCover: number;
  setSnap: (snap: SheetSnap) => void;
  setHeights: (heights: SheetHeights | null) => void;
  setSettledCover: (px: number) => void;
}

const sameHeights = (a: SheetHeights | null, b: SheetHeights | null) =>
  a === b || (!!a && !!b && SHEET_SNAPS.every((s) => a[s] === b[s]));

export const useSheetStore = create<SheetState>()((set, get) => ({
  snap: 'half',
  heights: null,
  settledCover: 0,
  setSnap: (snap) => set({ snap }),
  setHeights: (heights) => {
    if (!sameHeights(get().heights, heights)) set({ heights });
  },
  setSettledCover: (px) => set({ settledCover: px }),
}));

/** Cover for a sheet height: map overlays ride up with the sheet until half, then it slides over them. */
export const coverFor = (height: number, heights: SheetHeights): number => Math.min(height, heights.half);

/** Map height the sheet will cover once it reaches its snap point (0 when docked). */
export const selectSheetCover = (s: Pick<SheetState, 'snap' | 'heights'>): number =>
  s.heights ? coverFor(s.heights[s.snap], s.heights) : 0;

/** The neighbouring snap point above (+1) or below (-1), staying at the ends. */
export function stepSnap(snap: SheetSnap, dir: 1 | -1): SheetSnap {
  const i = SHEET_SNAPS.indexOf(snap) + dir;
  return SHEET_SNAPS[Math.max(0, Math.min(SHEET_SNAPS.length - 1, i))];
}

/** Tapping the handle: peek → half → full, and from full back to half. */
export const nextOnTap = (snap: SheetSnap): SheetSnap => (snap === 'half' ? 'full' : 'half');

/**
 * Where a drag released at `height` with `velocity` (px/ms, positive = upwards) should settle:
 * a flick goes to the next snap point in its direction, otherwise the nearest one wins.
 */
export function snapForRelease(height: number, velocity: number, heights: SheetHeights): SheetSnap {
  const FLICK = 0.45;
  if (velocity > FLICK) return SHEET_SNAPS.find((s) => heights[s] > height + 1) ?? 'full';
  if (velocity < -FLICK) return [...SHEET_SNAPS].reverse().find((s) => heights[s] < height - 1) ?? 'peek';
  let best: SheetSnap = 'half';
  for (const s of SHEET_SNAPS) if (Math.abs(heights[s] - height) < Math.abs(heights[best] - height)) best = s;
  return best;
}
