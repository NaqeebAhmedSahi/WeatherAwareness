import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSheetStore } from '../store/useSheetStore';
import { AppShell } from './AppShell';

// jsdom has no layout: the shell reports an 800 px tall screen and the header measures 0, so the
// snap points are peek 64 (minimum), half 384 (48 %) and full 788 (12 px gap at the top).
const SCREEN = 800;
const PEEK = 64;
const HALF = 384;
const FULL = 788;

let desktop = false;
let now = 0;

function mockMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      // Reduced motion on: the sheet jumps to its snap point, no animation frames to wait for.
      matches: query.includes('reduced-motion') || (desktop && query.includes('min-width: 1024px')),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function renderShell() {
  const utils = render(
    <AppShell
      panel={
        <div>
          <header data-sheet-drag>
            <h1>Trip planner header</h1>
            <button type="button">Risk rules</button>
          </header>
          <div data-testid="content">
            <label>
              Origin
              <input type="text" />
            </label>
            <button type="button">Edit trip</button>
          </div>
        </div>
      }
      stage={<div>map</div>}
    />,
  );
  const sheet = screen.getByRole('complementary', { name: 'Trip planner' });
  return { ...utils, sheet, root: sheet.parentElement as HTMLElement };
}

const handle = () => screen.getByRole('button', { name: /trip panel$/ });
const height = (sheet: HTMLElement) => parseFloat(sheet.style.height);
const cover = (root: HTMLElement) => root.style.getPropertyValue('--wx-sheet-cover');

/** Press on `el`, move by `steps` (px, + = down) `ms` apart, then release. */
function drag(el: Element, steps: number[], ms: number) {
  let y = 400;
  fireEvent.pointerDown(el, { pointerId: 1, isPrimary: true, button: 0, clientY: y });
  for (const dy of steps) {
    now += ms;
    y += dy;
    fireEvent.pointerMove(el, { pointerId: 1, isPrimary: true, clientY: y });
  }
  now += ms;
  fireEvent.pointerUp(el, { pointerId: 1, isPrimary: true, clientY: y });
}

describe('TripSheet (phone bottom sheet)', () => {
  beforeEach(() => {
    desktop = false;
    now = 1000;
    mockMedia();
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector(':scope > aside') ? SCREEN : 0;
    });
    useSheetStore.setState({ snap: 'half', heights: null, settledCover: 0 });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('stays a docked side panel on desktop: no handle, no sheet sizing', () => {
    desktop = true;
    const { sheet, root } = renderShell();
    expect(screen.queryByRole('button', { name: /trip panel$/ })).not.toBeInTheDocument();
    expect(sheet.style.height).toBe('');
    expect(cover(root)).toBe('');
    expect(sheet).not.toHaveAttribute('data-sheet');
    expect(useSheetStore.getState().heights).toBeNull();
  });

  it('opens at half height with a labelled grab handle and tells the map how much it covers', () => {
    const { sheet, root } = renderShell();
    expect(useSheetStore.getState().heights).toEqual({ peek: PEEK, half: HALF, full: FULL });
    expect(height(sheet)).toBe(HALF);
    expect(cover(root)).toBe(`${HALF}px`);
    expect(useSheetStore.getState().settledCover).toBe(HALF);
    expect(handle()).toHaveAttribute('aria-label', 'Expand trip panel');
    expect(handle()).toHaveAttribute('aria-expanded', 'false');
    expect(handle()).toHaveAttribute('aria-controls', sheet.id);
    expect(handle()).toHaveAccessibleDescription(/half height.*Arrow keys/);
  });

  it('tapping the handle goes half → full → half, and from peek back to half', () => {
    const { sheet, root } = renderShell();
    fireEvent.click(handle());
    expect(useSheetStore.getState().snap).toBe('full');
    expect(height(sheet)).toBe(FULL);
    expect(handle()).toHaveAttribute('aria-label', 'Collapse trip panel');
    expect(handle()).toHaveAttribute('aria-expanded', 'true');
    // Above half the sheet slides over the map overlays instead of pushing them up.
    expect(cover(root)).toBe(`${HALF}px`);

    fireEvent.click(handle());
    expect(height(sheet)).toBe(HALF);

    act(() => useSheetStore.getState().setSnap('peek'));
    expect(height(sheet)).toBe(PEEK);
    expect(cover(root)).toBe(`${PEEK}px`);
    fireEvent.click(handle());
    expect(useSheetStore.getState().snap).toBe('half');
  });

  it('arrow keys on the handle move one snap point and stop at the ends', () => {
    const { sheet } = renderShell();
    expect(fireEvent.keyDown(handle(), { key: 'ArrowUp' })).toBe(false); // page doesn't scroll
    expect(useSheetStore.getState().snap).toBe('full');
    fireEvent.keyDown(handle(), { key: 'ArrowUp' });
    expect(useSheetStore.getState().snap).toBe('full');
    fireEvent.keyDown(handle(), { key: 'ArrowDown' });
    fireEvent.keyDown(handle(), { key: 'ArrowDown' });
    expect(useSheetStore.getState().snap).toBe('peek');
    expect(height(sheet)).toBe(PEEK);
    fireEvent.keyDown(handle(), { key: 'ArrowDown' });
    expect(useSheetStore.getState().snap).toBe('peek');
    expect(handle()).toHaveAccessibleDescription(/minimised/);
  });

  it('follows a slow drag on the header and settles on the nearest snap point', () => {
    const { sheet } = renderShell();
    const header = screen.getByRole('heading', { name: 'Trip planner header' });
    fireEvent.pointerDown(header, { pointerId: 1, isPrimary: true, button: 0, clientY: 400 });
    now += 16;
    fireEvent.pointerMove(header, { pointerId: 1, isPrimary: true, clientY: 394 }); // past the slop: drag starts
    expect(height(sheet)).toBe(HALF);
    now += 16;
    fireEvent.pointerMove(header, { pointerId: 1, isPrimary: true, clientY: 294 });
    expect(height(sheet)).toBe(HALF + 100); // follows the finger
    now += 16;
    fireEvent.pointerMove(header, { pointerId: 1, isPrimary: true, clientY: 154 });
    expect(height(sheet)).toBe(HALF + 240);
    now += 400; // rests before letting go: no flick
    fireEvent.pointerUp(header, { pointerId: 1, isPrimary: true, clientY: 154 });
    expect(useSheetStore.getState().snap).toBe('full');
    expect(height(sheet)).toBe(FULL);

    // The click a browser sends after the drag must not also press the header button.
    const rules = vi.fn();
    screen.getByRole('button', { name: 'Risk rules' }).addEventListener('click', rules);
    fireEvent.click(screen.getByRole('button', { name: 'Risk rules' }));
    expect(rules).not.toHaveBeenCalled();
  });

  it('honours a flick: a short fast swipe moves to the next snap point in its direction', () => {
    renderShell();
    drag(handle(), [-12, -12, -12], 10); // 36 px up in 40 ms
    expect(useSheetStore.getState().snap).toBe('full');
    drag(handle(), [15, 15, 15], 10); // flick down from full: one step, to half
    expect(useSheetStore.getState().snap).toBe('half');
    drag(handle(), [15, 15, 15], 10);
    expect(useSheetStore.getState().snap).toBe('peek');
    // The click after a drag doesn't cycle the handle.
    fireEvent.click(handle());
    expect(useSheetStore.getState().snap).toBe('peek');
  });

  it('rubber-bands past the ends', () => {
    const { sheet } = renderShell();
    act(() => useSheetStore.getState().setSnap('full'));
    const header = screen.getByRole('heading', { name: 'Trip planner header' });
    fireEvent.pointerDown(header, { pointerId: 1, isPrimary: true, button: 0, clientY: 400 });
    fireEvent.pointerMove(header, { pointerId: 1, isPrimary: true, clientY: 390 });
    fireEvent.pointerMove(header, { pointerId: 1, isPrimary: true, clientY: 290 });
    expect(height(sheet)).toBe(FULL + 25); // a quarter of the 100 px past the top
    fireEvent.pointerCancel(header, { pointerId: 1, isPrimary: true, clientY: 290 });
    expect(height(sheet)).toBe(FULL);
  });

  it('treats a press that barely moves as a tap', () => {
    renderShell();
    const h = handle();
    fireEvent.pointerDown(h, { pointerId: 1, isPrimary: true, button: 0, clientY: 400 });
    fireEvent.pointerMove(h, { pointerId: 1, isPrimary: true, clientY: 397 });
    fireEvent.pointerUp(h, { pointerId: 1, isPrimary: true, clientY: 397 });
    fireEvent.click(h);
    expect(useSheetStore.getState().snap).toBe('full');
  });

  it('leaves scrolling content alone: only the handle and header drag the sheet', () => {
    const { sheet } = renderShell();
    const content = screen.getByTestId('content');
    fireEvent.pointerDown(content, { pointerId: 1, isPrimary: true, button: 0, clientY: 600 });
    fireEvent.pointerMove(content, { pointerId: 1, isPrimary: true, clientY: 300 });
    fireEvent.pointerUp(content, { pointerId: 1, isPrimary: true, clientY: 300 });
    expect(height(sheet)).toBe(HALF);
    expect(useSheetStore.getState().snap).toBe('half');
    // `touch-action: none` is set on the drag area only.
    expect(handle().parentElement).toHaveClass('touch-none');
    expect(content).not.toHaveClass('touch-none');
  });

  it('expands for a focused form field and rises from peek when focus moves into the content', () => {
    renderShell();
    act(() => useSheetStore.getState().setSnap('peek'));
    act(() => screen.getByRole('button', { name: 'Edit trip' }).focus());
    expect(useSheetStore.getState().snap).toBe('half');
    act(() => screen.getByRole('textbox', { name: 'Origin' }).focus());
    expect(useSheetStore.getState().snap).toBe('full');
    // Focus on the drag area (handle, header button) doesn't move it.
    act(() => useSheetStore.getState().setSnap('peek'));
    act(() => screen.getByRole('button', { name: 'Risk rules' }).focus());
    expect(useSheetStore.getState().snap).toBe('peek');
  });

  it('jumps instead of animating when the screen size changes', () => {
    const { sheet, root } = renderShell();
    act(() => useSheetStore.getState().setHeights({ peek: 70, half: 300, full: 600 }));
    expect(height(sheet)).toBe(300);
    expect(cover(root)).toBe('300px');
  });
});
