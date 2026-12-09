/**
 * Display controls on the map toolbar: the map style picker (a menu of basemaps, each with a
 * bundled preview rendered from the real style) and the day/night theme switch.
 *
 * The menu is portalled into the map stage rather than the control box: MapLibre styles every
 * `button` inside a control group (fixed size, no padding or border), which would flatten the tiles.
 */
import clsx from 'clsx';
import { Check, Map as MapIcon, Moon, Sun } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import darkPreview from '../../assets/basemaps/dark.jpg';
import lightPreview from '../../assets/basemaps/light.jpg';
import satellitePreview from '../../assets/basemaps/satellite.jpg';
import streetsPreview from '../../assets/basemaps/streets.jpg';
import { usePrefsStore } from '../../store/usePrefsStore';
import type { BasemapId } from '../../store/usePrefsStore';
import { BASEMAP_ORDER, BASEMAPS } from './mapLayers';
import { MapControl } from './MapPortals';

/** Chicago and Lake Michigan in each style (160 × 100 at 2×; regenerate if a style changes). */
const PREVIEW: Record<BasemapId, string> = {
  dark: darkPreview,
  light: lightPreview,
  streets: streetsPreview,
  satellite: satellitePreview,
};

export function DisplayControls() {
  const basemap = usePrefsStore((s) => s.basemap);
  const setBasemap = usePrefsStore((s) => s.setBasemap);
  const theme = usePrefsStore((s) => s.theme);
  const toggleTheme = usePrefsStore((s) => s.toggleTheme);
  const themeLabel = theme === 'dark' ? 'Switch to day mode' : 'Switch to night mode';
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ stage: HTMLElement; top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // Place the menu beside the button, in the stage's coordinates.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const button = buttonRef.current;
      const stage = button?.closest<HTMLElement>('.wx-map');
      if (!button || !stage) return;
      const b = button.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      setAnchor({ stage, top: b.top - s.top, left: b.right - s.left + 8 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  // Close on Escape (focus back to the button) or a press anywhere else.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <>
      <MapControl position="top-left">
        <button
          ref={buttonRef}
          type="button"
          className={clsx('wx-ctrl-btn', open && 'wx-ctrl-btn--on')}
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          title="Map style"
          aria-label={`Map style: ${BASEMAPS[basemap].label}`}
        >
          <MapIcon aria-hidden className="size-4" />
        </button>
        <button type="button" className="wx-ctrl-btn" onClick={toggleTheme} title={themeLabel} aria-label={themeLabel}>
          {theme === 'dark' ? <Sun aria-hidden className="size-4" /> : <Moon aria-hidden className="size-4" />}
        </button>
      </MapControl>
      {open &&
        anchor &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            style={{ top: anchor.top, left: anchor.left }}
            className="absolute z-30 w-[212px] rounded-xl border border-line-strong bg-surface-900/95 p-2 shadow-panel backdrop-blur-md"
          >
            <p className="px-1 pb-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-faint">Map style</p>
            <div role="radiogroup" aria-label="Map style" className="grid grid-cols-2 gap-1.5">
              {BASEMAP_ORDER.map((id) => {
                const selected = id === basemap;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setBasemap(id)}
                    className={clsx(
                      'group rounded-lg border p-1 text-left transition-colors',
                      selected
                        ? 'border-accent-500/80 bg-accent-500/10'
                        : 'border-line hover:border-line-strong hover:bg-surface-800',
                    )}
                  >
                    <span className="relative block aspect-[16/10] overflow-hidden rounded-md bg-surface-700">
                      <img
                        src={PREVIEW[id]}
                        alt=""
                        draggable={false}
                        className="absolute inset-0 size-full object-cover"
                      />
                      {selected && (
                        <span className="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-accent-500 text-on-accent">
                          <Check aria-hidden className="size-3" strokeWidth={3} />
                        </span>
                      )}
                    </span>
                    <span
                      className={clsx(
                        'mt-1 block px-0.5 text-[12px] font-medium',
                        selected ? 'text-ink' : 'text-ink-muted group-hover:text-ink',
                      )}
                    >
                      {BASEMAPS[id].label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          anchor.stage,
        )}
    </>
  );
}
