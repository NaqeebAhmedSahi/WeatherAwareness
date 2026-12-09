/**
 * Screen-space chip placement: given each route's ranked candidate spots (already projected to
 * pixels), pick the first whose chip box stays on screen and clear of overlays and other chips.
 */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ScreenCandidate {
  x: number;
  y: number;
  side: 'above' | 'below';
}

export interface LabelItem {
  id: string;
  width: number;
  height: number;
  candidates: ScreenCandidate[];
}

/** Gap between the anchor point and the chip (matches the marker offset). */
export const CHIP_GAP = 12;

export function chipRect(c: ScreenCandidate, width: number, height: number, gap = CHIP_GAP): Rect {
  const top = c.side === 'above' ? c.y - gap - height : c.y + gap;
  return { left: c.x - width / 2, right: c.x + width / 2, top, bottom: top + height };
}

export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

const grow = (r: Rect, m: number): Rect => ({ left: r.left - m, top: r.top - m, right: r.right + m, bottom: r.bottom + m });

/** Area of `r` outside `viewport`. */
function outsideArea(r: Rect, viewport: Rect): number {
  return (r.right - r.left) * (r.bottom - r.top) - overlapArea(r, viewport);
}

/**
 * Greedy, in priority order (callers put the selected route first). Returns the chosen candidate
 * index per id; when nothing is fully clear, the least-overlapping candidate wins.
 */
export function chooseLabelSlots(items: readonly LabelItem[], viewport: Rect, obstacles: readonly Rect[], margin = 6) {
  const inner: Rect = grow(viewport, -margin);
  const placed: Rect[] = [];
  const out: Record<string, number> = {};
  for (const item of items) {
    let best = 0;
    let bestCost = Infinity;
    let bestRect: Rect | null = null;
    item.candidates.forEach((c, i) => {
      if (bestCost === 0) return;
      const rect = chipRect(c, item.width, item.height);
      const padded = grow(rect, 4);
      let cost = outsideArea(rect, inner);
      for (const o of obstacles) cost += overlapArea(padded, o);
      for (const p of placed) cost += overlapArea(padded, p);
      // Tiny tie-break so earlier (better-scored) candidates win among equals.
      cost += cost > 0 ? i : 0;
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
        bestRect = rect;
      }
    });
    out[item.id] = best;
    if (bestRect) placed.push(bestRect);
  }
  return out;
}
