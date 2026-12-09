/**
 * Small map chrome: fit/heatmap control buttons, the empty-state hint, and a status pill for
 * "Updating routes…", the weather heatmap loading (with elapsed time) or failing (with Retry).
 */
import clsx from 'clsx';
import { CircleAlert, Layers, Maximize, Route as RouteIcon } from 'lucide-react';
import { Spinner } from '../../components/ui/Spinner';
import { useElapsedSeconds } from '../../lib/useElapsedSeconds';
import { useTripStore } from '../../store/useTripStore';
import { useMapApi } from './MapContext';
import { MapControl } from './MapPortals';

export function MapToolbar() {
  const { fitToRoutes } = useMapApi();
  const hasResult = useTripStore((s) => s.result != null);
  const hasHeatmap = useTripStore((s) => s.heatmap != null);
  const heatmapLoading = useTripStore((s) => s.heatmapStatus === 'loading');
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
        aria-busy={heatmapLoading || undefined}
        title={heatmapLoading ? 'Loading weather heatmap…' : heatmapVisible ? 'Hide weather heatmap' : 'Show weather heatmap'}
        aria-label="Weather heatmap"
      >
        {heatmapLoading ? <Spinner className="size-4 text-accent-400" /> : <Layers aria-hidden className="size-4" />}
      </button>
    </MapControl>
  );
}

/** After this long, the heatmap pill explains why it is slow. */
const SLOW_HEATMAP_S = 10;

const pillClass =
  'flex items-center gap-2 rounded-full border border-line bg-surface-900/92 px-3 py-1.5 text-[12px] font-medium text-ink shadow-panel backdrop-blur-md';

export function MapStatus() {
  const hasResult = useTripStore((s) => s.result != null);
  const loading = useTripStore((s) => s.analyzeStatus === 'loading');
  const heatmapStatus = useTripStore((s) => s.heatmapStatus);
  const loadHeatmap = useTripStore((s) => s.loadHeatmap);
  const heatLoading = hasResult && !loading && heatmapStatus === 'loading';
  const heatFailed = hasResult && !loading && heatmapStatus === 'error';
  const elapsed = useElapsedSeconds(heatLoading);

  if (hasResult) {
    const show = loading || heatLoading || heatFailed;
    return (
      <div
        aria-live="polite"
        className={clsx(
          'absolute left-1/2 top-3 z-10 flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-col items-center gap-1 transition-all duration-200',
          show ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-2 opacity-0',
        )}
      >
        {loading && (
          <span className={clsx(pillClass, 'pointer-events-none')}>
            <Spinner className="size-3.5 text-accent-400" />
            Updating routes…
          </span>
        )}
        {heatLoading && (
          <>
            <span className={clsx(pillClass, 'pointer-events-none')}>
              <Spinner className="size-3.5 text-accent-400" />
              Loading weather heatmap…
              {/* Hidden from screen readers: a counter in a live region would be read every second. */}
              {elapsed >= 2 && (
                <span aria-hidden className="tabular text-ink-muted">
                  {elapsed} s
                </span>
              )}
            </span>
            {elapsed >= SLOW_HEATMAP_S && (
              <span className="pointer-events-none rounded-full bg-surface-900/80 px-2.5 py-0.5 text-[11px] text-ink-muted backdrop-blur-md">
                The first load of a new corridor takes longer. Routes are ready to use.
              </span>
            )}
          </>
        )}
        {heatFailed && (
          <span className={clsx(pillClass, 'pointer-events-auto')}>
            <CircleAlert aria-hidden className="size-3.5 text-risk-high" />
            Weather heatmap unavailable
            <button
              type="button"
              onClick={() => void loadHeatmap()}
              className="rounded px-1 font-semibold text-accent-400 underline-offset-2 hover:underline"
            >
              Retry
            </button>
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
