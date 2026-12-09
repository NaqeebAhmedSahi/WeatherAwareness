/**
 * The trip panel container. Desktop (≥ lg): docked left beside the map, exactly as before.
 * Phones and tablets: a bottom sheet over the full-bleed map with three snap points
 * (peek, half, full). Drag the handle or the panel header, tap the handle, or use the arrow
 * keys on it. The content keeps its own scrolling, only the drag area sets `touch-action: none`.
 *
 * The sheet's height and the `--wx-sheet-cover` CSS variable (how much of the map it covers,
 * used by the map overlays) are written straight to the DOM on every frame of a drag or
 * animation, so moving the sheet never re-renders the panel.
 */
import clsx from 'clsx';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react';
import { coverFor, nextOnTap, snapForRelease, stepSnap, useSheetStore } from '../store/useSheetStore';
import type { SheetHeights, SheetSnap } from '../store/useSheetStore';

const DESKTOP_QUERY = '(min-width: 1024px)';
/** Default snap point, as a share of the screen height (the old 52 / 48 split). */
const HALF_RATIO = 0.48;
/** Map left visible above the sheet when it is full. */
const FULL_TOP_GAP = 12;
/** Used when the header can't be measured (tests). */
const MIN_PEEK = 64;
/** Movement before a press on the drag area becomes a drag (a shorter press is a tap). */
const DRAG_SLOP = 6;
/** Spring stiffness for settling (critically damped, about 0.35 s). */
const SPRING_OMEGA = 0.019;

const canMatch = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';
const subscribeDesktop = (onChange: () => void) => {
  if (!canMatch()) return () => {};
  const mq = window.matchMedia(DESKTOP_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
};
const isDesktopNow = () => canMatch() && window.matchMedia(DESKTOP_QUERY).matches;
const reducedMotion = () => canMatch() && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const STATUS: Record<SheetSnap, string> = {
  peek: 'Trip panel minimised.',
  half: 'Trip panel at half height.',
  full: 'Trip panel at full height.',
};

/** Inputs that open the on-screen keyboard (or a picker): the sheet goes full so the form shows. */
const isTextEntry = (el: HTMLElement) =>
  el instanceof HTMLTextAreaElement ||
  el.isContentEditable ||
  (el instanceof HTMLInputElement &&
    !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image'].includes(el.type));

interface Drag {
  pointerId: number;
  startY: number;
  startHeight: number;
  moved: boolean;
  samples: { t: number; y: number }[];
}

/** Must be the direct child of the layout root: that element gets `--wx-sheet-cover`. */
export function TripSheet({ children }: { children: ReactNode }) {
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktopNow, () => false);
  const snap = useSheetStore((s) => s.snap);
  const heights = useSheetStore((s) => s.heights);
  const sheetRef = useRef<HTMLElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const live = useRef({ height: 0, velocity: 0, frame: 0, target: -1 });
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const shown = useRef<{ snap: SheetSnap; heights: SheetHeights } | null>(null);
  const panelId = useId();
  const statusId = useId();

  /** Draw the sheet at `height` px and tell the map overlays how much of the map it covers. */
  const apply = useCallback(
    (height: number) => {
      const sheet = sheetRef.current;
      const hs = useSheetStore.getState().heights;
      if (!sheet || !hs) return;
      live.current.height = height;
      sheet.style.height = `${height}px`;
      sheet.parentElement?.style.setProperty('--wx-sheet-cover', `${Math.round(coverFor(height, hs))}px`);
    },
    [],
  );

  const stop = useCallback(() => {
    cancelAnimationFrame(live.current.frame);
    live.current.frame = 0;
    live.current.target = -1;
  }, []);

  const settled = useCallback(() => {
    const hs = useSheetStore.getState().heights;
    if (hs) useSheetStore.getState().setSettledCover(Math.round(coverFor(live.current.height, hs)));
  }, []);

  /** Spring to `target` px, starting at the current height and `velocity` (px/ms, + = taller). */
  const animateTo = useCallback(
    (target: number, velocity = 0) => {
      const state = live.current;
      if (state.frame && state.target === target) return;
      stop();
      if (reducedMotion() || Math.abs(target - state.height) < 1) {
        apply(target);
        settled();
        return;
      }
      state.target = target;
      const x0 = state.height - target;
      const v0 = Math.max(-3, Math.min(3, velocity));
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.max(0, now - start); // a frame's timestamp can predate `start`
        const decay = Math.exp(-SPRING_OMEGA * t);
        const x = (x0 + (v0 + SPRING_OMEGA * x0) * t) * decay;
        const v = (v0 - SPRING_OMEGA * (v0 + SPRING_OMEGA * x0) * t) * decay;
        if (Math.abs(x) < 0.5 && Math.abs(v) < 0.02) {
          state.frame = 0;
          state.target = -1;
          apply(target);
          settled();
          return;
        }
        apply(target + x);
        state.frame = requestAnimationFrame(step);
      };
      state.frame = requestAnimationFrame(step);
    },
    [apply, settled, stop],
  );

  // Measure the snap points: on mount, when the screen size changes and when the header resizes.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    const root = sheet?.parentElement;
    const store = useSheetStore.getState();
    if (desktop || !root || !sheet) {
      store.setHeights(null);
      store.setSettledCover(0);
      root?.style.removeProperty('--wx-sheet-cover');
      if (sheet) sheet.style.height = '';
      shown.current = null;
      return;
    }
    const dragAreas = () => Array.from(sheet.querySelectorAll<HTMLElement>('[data-sheet-drag]'));
    const measure = () => {
      const screen = root.clientHeight;
      const probe = probeRef.current ? getComputedStyle(probeRef.current) : null;
      const safeTop = parseFloat(probe?.paddingTop ?? '') || 0;
      const safeBottom = parseFloat(probe?.paddingBottom ?? '') || 0;
      // Handle plus header, measured from the sheet's top edge (both are flex-none, so the
      // sheet's current height doesn't change where they end).
      const top = sheet.getBoundingClientRect().top;
      const header = Math.max(0, ...dragAreas().map((el) => el.getBoundingClientRect().bottom - top));
      const peek = Math.round(Math.max(MIN_PEEK, header) + safeBottom);
      const full = Math.round(Math.max(peek, screen - safeTop - FULL_TOP_GAP));
      const half = Math.round(Math.min(Math.max(screen * HALF_RATIO, peek + 96), full - 96));
      useSheetStore.getState().setHeights({ peek, half: Math.max(peek, half), full });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    for (const el of dragAreas()) ro.observe(el);
    return () => ro.disconnect();
  }, [desktop]);

  // Follow the snap point: animate when it changes, jump when only the sizes changed.
  useLayoutEffect(() => {
    if (!heights) return;
    const prev = shown.current;
    shown.current = { snap, heights };
    if (drag.current?.moved) return;
    if (prev && prev.snap !== snap) animateTo(heights[snap], live.current.velocity);
    else {
      stop();
      apply(heights[snap]);
      settled();
    }
    live.current.velocity = 0;
  }, [snap, heights, animateTo, apply, settled, stop]);

  useEffect(() => stop, [stop]);

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    suppressClick.current = false;
    if (!heights || !e.isPrimary || e.button !== 0 || !(e.target as Element).closest('[data-sheet-drag]')) return;
    drag.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: live.current.height,
      moved: false,
      samples: [{ t: performance.now(), y: e.clientY }],
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId || !heights) return;
    const dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.abs(dy) < DRAG_SLOP) return;
      d.moved = true;
      stop();
      d.startHeight = live.current.height;
      d.startY = e.clientY;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    const raw = d.startHeight - (e.clientY - d.startY);
    // Past the ends the sheet follows at a quarter of the finger's movement.
    const height =
      raw > heights.full
        ? heights.full + (raw - heights.full) * 0.25
        : raw < heights.peek
          ? Math.max(0, heights.peek - (heights.peek - raw) * 0.25)
          : raw;
    apply(height);
    const now = performance.now();
    d.samples.push({ t: now, y: e.clientY });
    while (d.samples.length > 2 && now - d.samples[0].t > 100) d.samples.shift();
  };

  const endDrag = (e: PointerEvent<HTMLElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    drag.current = null;
    if (!d.moved || !heights) return;
    // The click that follows a drag must not toggle the handle or press a header button.
    suppressClick.current = true;
    window.setTimeout(() => (suppressClick.current = false), 0);
    // Release speed over the last ~100 ms (zero if the finger rested before letting go).
    const first = d.samples[0];
    const elapsed = performance.now() - first.t;
    const velocity = cancelled || elapsed <= 0 || elapsed > 150 ? 0 : (first.y - e.clientY) / elapsed;
    const target = snapForRelease(live.current.height, velocity, heights);
    live.current.velocity = velocity;
    if (target === useSheetStore.getState().snap) {
      animateTo(heights[target], velocity);
      live.current.velocity = 0;
    } else useSheetStore.getState().setSnap(target);
  };

  const onClickCapture = (e: MouseEvent) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  // Something below the header got focus (Tab, a form field, a validation error): show it.
  const onFocus = (e: FocusEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (!heights || !e.currentTarget.contains(target) || target.closest('[data-sheet-drag], dialog')) return;
    const { snap: current, setSnap } = useSheetStore.getState();
    if (isTextEntry(target)) {
      if (current !== 'full') setSnap('full');
    } else if (current === 'peek') setSnap('half');
  };

  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const { snap: current, setSnap } = useSheetStore.getState();
    setSnap(stepSnap(current, e.key === 'ArrowUp' ? 1 : -1));
  };

  const sheetMode = !desktop;
  return (
    <aside
      ref={sheetRef}
      id={panelId}
      aria-label="Trip planner"
      data-sheet={sheetMode ? snap : undefined}
      onPointerDown={sheetMode ? onPointerDown : undefined}
      onPointerMove={sheetMode ? onPointerMove : undefined}
      onPointerUp={sheetMode ? (e) => endDrag(e, false) : undefined}
      onPointerCancel={sheetMode ? (e) => endDrag(e, true) : undefined}
      onClickCapture={sheetMode ? onClickCapture : undefined}
      onFocus={sheetMode ? onFocus : undefined}
      className={clsx(
        'relative z-10 flex min-h-0 flex-1 flex-col border-line bg-surface-900 lg:w-[420px] lg:flex-none lg:border-r',
        // Sheet: before the first measurement it sits at the default height.
        'max-lg:absolute max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-20 max-lg:h-[48dvh] max-lg:overflow-clip',
        'max-lg:rounded-t-2xl max-lg:border-t max-lg:border-line-strong max-lg:pb-[env(safe-area-inset-bottom)]',
        'max-lg:shadow-[0_-10px_30px_-12px_var(--wx-shadow)] light:max-lg:border-line',
      )}
    >
      {sheetMode && (
        <div data-sheet-drag className="flex-none touch-none select-none">
          <button
            type="button"
            onClick={() => useSheetStore.getState().setSnap(nextOnTap(useSheetStore.getState().snap))}
            onKeyDown={onHandleKey}
            aria-label={snap === 'full' ? 'Collapse trip panel' : 'Expand trip panel'}
            aria-expanded={snap === 'full'}
            aria-controls={panelId}
            aria-describedby={statusId}
            className="group flex h-6 w-full cursor-grab items-end justify-center pb-1 focus-visible:outline-none active:cursor-grabbing"
          >
            {/* The pill carries the focus ring: an outline round the full-width button would be clipped. */}
            <span
              aria-hidden
              className="h-1.5 w-11 rounded-full bg-ink-faint/60 transition-colors group-hover:bg-ink-muted group-focus-visible:bg-accent-400 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent-400"
            />
          </button>
          <span id={statusId} className="sr-only">
            {STATUS[snap]} Arrow keys move it up or down.
          </span>
          <span
            ref={probeRef}
            aria-hidden
            className="pointer-events-none absolute size-0"
            style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
          />
        </div>
      )}
      {children}
    </aside>
  );
}
