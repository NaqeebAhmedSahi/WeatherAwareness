import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTripStore } from '../../store/useTripStore';
import type { Route } from '../../types/api';
import { CheckpointRow, RestStopRow } from './CheckpointRow';
import { buildTimeline } from './routeModel';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Checkpoints of the selected route with rest stops interleaved. Hover/focus/click a row to
 * point the map at it; when the map points at a checkpoint, the row scrolls into view.
 * Mount with `key={route.id}` so expanded rows reset when the route changes.
 */
export function CheckpointList({ route }: { route: Route }) {
  const activeCheckpoint = useTripStore((s) => s.activeCheckpoint);
  const setActiveCheckpoint = useTripStore((s) => s.setActiveCheckpoint);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const listRef = useRef<HTMLOListElement>(null);

  const timeline = useMemo(() => buildTimeline(route), [route]);
  const activeIndex = activeCheckpoint?.routeId === route.id ? activeCheckpoint.index : null;

  useEffect(() => {
    if (!activeCheckpoint || activeCheckpoint.source !== 'map' || activeCheckpoint.routeId !== route.id) return;
    const row = listRef.current?.querySelector(`[data-cp-index="${activeCheckpoint.index}"]`);
    row?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
  }, [activeCheckpoint, route.id]);

  const activate = useCallback(
    (index: number) => {
      const current = useTripStore.getState().activeCheckpoint;
      if (current?.routeId === route.id && current.index === index && current.source === 'list') return;
      setActiveCheckpoint({ routeId: route.id, index, source: 'list' });
    },
    [route.id, setActiveCheckpoint],
  );

  const toggle = useCallback((index: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  return (
    <ol
      ref={listRef}
      aria-label={`Checkpoints on ${route.name}`}
      className="relative before:absolute before:bottom-4 before:left-[66.5px] before:top-4 before:w-px before:bg-line"
    >
      {timeline.map((item) =>
        item.kind === 'checkpoint' ? (
          <CheckpointRow
            key={item.key}
            checkpoint={item.checkpoint}
            routeId={route.id}
            active={activeIndex === item.checkpoint.index}
            expanded={expanded.has(item.checkpoint.index)}
            onActivate={activate}
            onToggle={toggle}
          />
        ) : (
          <RestStopRow key={item.key} stop={item.stop} />
        ),
      )}
    </ol>
  );
}
