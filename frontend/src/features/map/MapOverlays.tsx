/** Small map chrome: fit/heatmap control buttons, empty-state hint and the "Updating…" pill. */
import clsx from 'clsx';
import { Layers, Maximize, Route as RouteIcon } from 'lucide-react';
import { Spinner } from '../../components/ui/Spinner';
import { useTripStore } from '../../store/useTripStore';
import { useMapApi } from './MapContext';
import { MapControl } from './MapPortals';

export function MapToolbar() {
  const { fitToRoutes } = useMapApi();
  const hasResult = useTripStore((s) => s.result != null);
  const hasHeatmap = useTripStore((s) => s.heatmap != null);
  const heatmapVisible = useTripStore((s) => s.heatmapVisible);
  const setHeatmapVisible = useTripStore((s) => s.setHeatmapVisible);

  return (
    <MapControl position="top-left">
      <button
        type="button"
        className="wx-ctrl-btn"
        onClick={fitToRoutes}
        disabled={!hasResult}
        title="Fit routes"
        aria-label="Fit all routes in view"
      >
        <Maximize aria-hidden className="size-4" />
      </button>
      <button
        type="button"
        className={clsx('wx-ctrl-btn wx-ctrl-btn--wide', heatmapVisible && hasHeatmap && 'wx-ctrl-btn--on')}
        onClick={() => setHeatmapVisible(!heatmapVisible)}
        disabled={!hasHeatmap}
        aria-pressed={heatmapVisible}
        title={heatmapVisible ? 'Hide weather heatmap' : 'Show weather heatmap'}
        aria-label="Weather heatmap"
      >
        <Layers aria-hidden className="size-4" />
      </button>
    </MapControl>
  );
}

export function MapStatus() {
  const hasResult = useTripStore((s) => s.result != null);
  const loading = useTripStore((s) => s.analyzeStatus === 'loading');

  if (hasResult) {
    return (
      <div
        aria-live="polite"
        className={clsx(
          'pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2 transition-all duration-200',
          loading ? 'translate-y-0 opacity-100' : '-translate-y-2 opacity-0',
        )}
      >
        {loading && (
          <span className="flex items-center gap-2 rounded-full border border-line bg-surface-900/92 px-3 py-1.5 text-[12px] font-medium text-ink shadow-panel backdrop-blur-md">
            <Spinner className="size-3.5 text-accent-400" />
            Updating routes…
          </span>
        )}
      </div>
    );
  }

  // Centred in the map left above the phone bottom sheet (all of it on desktop).
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 bottom-[var(--wx-sheet-cover,0px)] z-10 grid place-items-center p-6">
      <div
        aria-live="polite"
        className="max-w-[300px] rounded-panel border border-line bg-surface-900/85 px-5 py-4 text-center shadow-panel backdrop-blur-md"
      >
        {loading ? (
          <>
            <Spinner className="mx-auto size-5 text-accent-400" />
            <p className="mt-2 text-[13px] font-medium text-ink">Finding routes &amp; forecasting weather…</p>
            <p className="mt-1 text-[12px] text-ink-muted">Checking every checkpoint at the truck’s ETA.</p>
          </>
        ) : (
          <>
            <span className="mx-auto grid size-9 place-items-center rounded-full border border-line-strong bg-surface-800 text-accent-400">
              <RouteIcon aria-hidden className="size-4" />
            </span>
            <p className="mt-2.5 text-[13px] font-semibold text-ink">Plan a trip to compare 3 routes</p>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
              Enter origin, destination, departure and load <span className="lg:hidden">below</span>
              <span className="hidden lg:inline">on the left</span>. Weather risk along each route and a 48-hour
              forecast will appear here.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
