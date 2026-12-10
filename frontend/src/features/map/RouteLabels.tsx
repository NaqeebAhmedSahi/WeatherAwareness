/**
 * Route summary chips pinned on each route's most distinct, calmest stretch; click to select.
 * After every camera move the chips re-pick among their candidate spots so none hides under the
 * legend, timeline or controls, or on top of another chip.
 */
import clsx from 'clsx';
import { Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import { riskSwatchStyle, riskText } from '../../components/ui/riskStyle';
import { formatDuration } from '../../lib/format';
import { RISK_COLOR, RISK_LABEL } from '../../lib/risk';
import { useSheetStore } from '../../store/useSheetStore';
import { useTripStore } from '../../store/useTripStore';
import type { Route } from '../../types/api';
import { CHIP_GAP, chooseLabelSlots } from './labelPlacement';
import type { Rect } from './labelPlacement';
import { useMapApi } from './MapContext';
import { MapMarker } from './MapPortals';
import { routeModel } from './routeModel';

/** "75 mi No Travel" when any, else "12 Severe mi" — the first thing a dispatcher scans for. */
function worstMiles(route: Route): { text: string; danger: boolean } {
  const m = route.risk_summary.miles_by_level;
  if (m.no_travel > 0) return { text: `${Math.round(m.no_travel)} mi ${RISK_LABEL.no_travel}`, danger: true };
  return { text: `${Math.round(m.severe)} Severe mi`, danger: m.severe > 0 };
}

/** The truck marker's visible parts (icon, clock tag, hazard pill), empty when it is hidden. */
function truckElements(container: HTMLElement): Element[] {
  const truck = container.querySelector<HTMLElement>('.wx-truck');
  const marker = truck?.closest<HTMLElement>('.wx-marker');
  if (!truck || marker?.style.visibility === 'hidden') return [];
  return [truck, ...truck.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().width > 0);
}

const sameSlots = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(b).every((k) => a[k] === b[k]);

export function RouteLabels() {
  const { map, getObstacleElements } = useMapApi();
  const result = useTripStore((s) => s.result);
  const selectedRouteId = useTripStore((s) => s.selectedRouteId);
  const hoveredRouteId = useTripStore((s) => s.hoveredRouteId);
  const activeCheckpoint = useTripStore((s) => s.activeCheckpoint);
  // Phones: map hidden under the trip sheet. Re-placed whenever the sheet comes to rest.
  const sheetCover = useSheetStore((s) => s.settledCover);
  const [slots, setSlots] = useState<Record<string, number>>({});
  const chipEls = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (!result) return;
    const { labelSpots } = routeModel(result);
    const place = () => {
      const box = map.getContainer().getBoundingClientRect();
      const local = (r: DOMRect): Rect => ({
        left: r.left - box.left,
        top: r.top - box.top,
        right: r.right - box.left,
        bottom: r.bottom - box.top,
      });
      const obstacles = getObstacleElements()
        .map((el) => local(el.getBoundingClientRect()))
        .filter((r) => r.right > r.left && r.bottom > r.top);
      // The truck, its clock tag and hazard pill: a chip it drives onto moves aside (see below).
      for (const el of truckElements(map.getContainer())) obstacles.push(local(el.getBoundingClientRect()));
      if (sheetCover > 0) obstacles.push({ left: 0, top: box.height - sheetCover, right: box.width, bottom: box.height });
      // Never cover the checkpoint whose details are open.
      const cp = activeCheckpoint
        ? result.routes
            .find((r) => r.id === activeCheckpoint.routeId)
            ?.checkpoints.find((c) => c.index === activeCheckpoint.index)
        : undefined;
      if (cp) {
        const p = map.project([cp.lng, cp.lat]);
        obstacles.push({ left: p.x - 14, top: p.y - 14, right: p.x + 14, bottom: p.y + 14 });
      }
      // Selected chip first, then the recommended one, so they get the best spots.
      const order = [...result.routes].sort(
        (a, b) =>
          Number(b.id === selectedRouteId) - Number(a.id === selectedRouteId) ||
          Number(b.is_recommended) - Number(a.is_recommended),
      );
      const items = order.map((r) => {
        const el = chipEls.current.get(r.id);
        return {
          id: r.id,
          width: el?.offsetWidth || 220,
          height: el?.offsetHeight || 26,
          candidates: labelSpots[r.id].map((c) => ({ ...map.project(c.lngLat), side: c.side })),
        };
      });
      const next = chooseLabelSlots(items, { left: 0, top: 0, right: box.width, bottom: box.height }, obstacles);
      setSlots((prev) => (sameSlots(prev, next) ? prev : next));
    };
    place();
    map.on('moveend', place);
    map.on('resize', place);
    // The truck moves with the forecast slider: re-place only when it lands on a chip, so chips
    // stay put during playback until the truck actually reaches one.
    let frame = 0;
    const unsubscribe = useTripStore.subscribe((s, prev) => {
      if (s.forecastHour === prev.forecastHour && s.selectedRouteId === prev.selectedRouteId) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const truck = truckElements(map.getContainer()).map((el) => el.getBoundingClientRect());
        const covered = [...chipEls.current.values()].some((chip) => {
          const c = chip.getBoundingClientRect();
          return truck.some((t) => t.left < c.right && c.left < t.right && t.top < c.bottom && c.top < t.bottom);
        });
        if (covered) place();
      });
    });
    // Legend expand/collapse and timeline height changes move the obstacles.
    const ro = new ResizeObserver(place);
    for (const el of getObstacleElements()) ro.observe(el);
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
      map.off('moveend', place);
      map.off('resize', place);
      ro.disconnect();
    };
  }, [map, result, selectedRouteId, activeCheckpoint, getObstacleElements, sheetCover]);

  if (!result) return null;
  const { labelSpots } = routeModel(result);

  return result.routes.map((route) => {
    const selected = route.id === selectedRouteId;
    const hovered = route.id === hoveredRouteId;
    const spots = labelSpots[route.id];
    const { lngLat, side } = spots[Math.min(slots[route.id] ?? 0, spots.length - 1)];
    return (
      <MapMarker
        key={`${result.generated_at}-${route.id}-${side}`}
        lngLat={lngLat}
        anchor={side === 'above' ? 'bottom' : 'top'}
        offset={[0, side === 'above' ? -CHIP_GAP : CHIP_GAP]}
        zIndex={selected ? 4 : hovered ? 3 : 2}
      >
        <RouteChip
          ref={(el) => {
            if (el) chipEls.current.set(route.id, el);
            else chipEls.current.delete(route.id);
          }}
          route={route}
          selected={selected}
          hovered={hovered}
          side={side}
        />
      </MapMarker>
    );
  });
}

function RouteChip({
  route,
  selected,
  hovered,
  side,
  ref,
}: {
  route: Route;
  selected: boolean;
  hovered: boolean;
  side: 'above' | 'below';
  ref?: Ref<HTMLButtonElement>;
}) {
  const { selectRoute, hoverRoute } = useTripStore.getState();
  const level = route.risk_summary.max_level;
  const worst = worstMiles(route);
  const label = `${route.name}${route.is_recommended ? ', recommended' : ''}: ${formatDuration(
    route.total_duration_min,
  )}, ${worst.text}, worst risk ${RISK_LABEL[level]}${selected ? ' (selected)' : ''}`;

  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-pressed={selected}
      onClick={() => selectRoute(route.id)}
      onMouseEnter={() => hoverRoute(route.id)}
      onMouseLeave={() => hoverRoute(null)}
      onFocus={() => hoverRoute(route.id)}
      onBlur={() => hoverRoute(null)}
      className={clsx(
        'wx-chip group relative flex items-center gap-1.5 whitespace-nowrap rounded-full border py-1 pl-1.5 pr-2.5',
        'text-[11.5px] leading-none shadow-[0_6px_18px_-6px_rgb(0_0_0/0.7)] light:shadow-[0_6px_18px_-6px_rgb(15_23_42/0.25)] backdrop-blur-md',
        'transition-[transform,background-color,border-color,opacity] duration-150 ease-out',
        selected
          ? 'bg-surface-900/95 text-ink'
          : 'border-line-strong bg-surface-900/80 text-ink-muted hover:text-ink',
        (selected || hovered) && 'scale-[1.04]',
        !selected && !hovered && 'opacity-90',
      )}
      style={
        selected
          ? { borderColor: `color-mix(in srgb, ${RISK_COLOR[level]} 70%, transparent)` }
          : undefined
      }
    >
      <span aria-hidden className="size-2.5 flex-none rounded-full ring-2 ring-surface-950/70" style={riskSwatchStyle(level)} />
      <span className={clsx('font-semibold', selected ? 'text-ink' : 'text-ink/90')}>{route.name}</span>
      {route.is_recommended && (
        <span className="inline-flex items-center gap-0.5 font-semibold text-accent-400">
          <Star aria-hidden className="size-3 fill-current" />
          <span className="hidden sm:inline">Recommended</span>
        </span>
      )}
      <span aria-hidden className="text-ink-faint">·</span>
      <span className="tabular">{formatDuration(route.total_duration_min)}</span>
      <span aria-hidden className="hidden text-ink-faint sm:inline">·</span>
      <span
        className="tabular hidden font-medium sm:inline"
        style={{ color: worst.danger ? riskText(level) : undefined }}
      >
        {worst.text}
      </span>
      {/* Pointer to the anchor point on the line. */}
      <span
        aria-hidden
        className={clsx(
          'absolute left-1/2 size-2.5 -translate-x-1/2 rotate-45',
          side === 'above' ? '-bottom-[5px] border-b border-r' : '-top-[5px] border-l border-t',
          selected ? 'bg-surface-900' : 'border-line-strong bg-surface-900/90',
        )}
        style={selected ? { borderColor: `color-mix(in srgb, ${RISK_COLOR[level]} 70%, transparent)` } : undefined}
      />
    </button>
  );
}
