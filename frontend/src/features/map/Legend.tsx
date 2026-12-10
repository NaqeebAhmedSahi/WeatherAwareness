/** Map legend (top-right): checkpoint risk colours, the active heatmap scale, map symbols. */
import clsx from 'clsx';
import { ChevronDown, Coffee, Map as MapIcon, Star, Truck } from 'lucide-react';
import { useState } from 'react';
import { riskSwatchStyle } from '../../components/ui/riskStyle';
import { Spinner } from '../../components/ui/Spinner';
import { RISK_COLOR, RISK_LABEL, RISK_LEVELS } from '../../lib/risk';
import { useTripStore } from '../../store/useTripStore';
import { HEATMAP_RAMPS, legendBands } from '../forecast/colorRamps';
import { usePrefsStore } from '../../store/usePrefsStore';
import { BASEMAPS, MAP_PALETTE } from './mapLayers';

const isDesktop = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;

function SectionTitle({ children }: { children: string }) {
  return <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-faint">{children}</p>;
}

function HeatScale() {
  const metric = useTripStore((s) => s.heatmapMetric);
  const visible = useTripStore((s) => s.heatmapVisible);
  const loading = useTripStore((s) => s.heatmapStatus === 'loading');
  const ramp = HEATMAP_RAMPS[metric];
  const bands = legendBands(ramp);
  return (
    <div className={clsx('transition-opacity', !visible && 'opacity-45')}>
      <SectionTitle>Forecast at selected hour</SectionTitle>
      <p className="mb-1.5 text-[11.5px] text-ink">
        {ramp.label}
        {ramp.unit && <span className="text-ink-muted"> · {ramp.unit}</span>}
        {!visible && <span className="text-ink-faint"> (hidden)</span>}
        {loading && (
          <span className="ml-1.5 inline-flex items-center gap-1 align-middle text-[10.5px] text-ink-faint">
            <Spinner className="size-3 text-accent-400" />
            loading
          </span>
        )}
      </p>
      {/* Dark backing so translucent low-end colours read as they do over the basemap. */}
      <div className="flex h-2.5 overflow-hidden rounded-full bg-surface-950 ring-1 ring-line">
        {bands.map((b) => (
          <span key={b.level} className="h-full flex-1" style={{ background: b.background }} title={b.label} />
        ))}
      </div>
      <div className="tabular mt-1 flex text-[10px] text-ink-muted">
        {bands.map((b, i) => (
          <span key={b.level} className="flex-1">
            {b.from}
            {i === bands.length - 1 && '+'}
          </span>
        ))}
      </div>
      {metric === 'risk' && <p className="mt-0.5 text-[10.5px] text-ink-faint">Load-aware 0–4, same colours as checkpoints</p>}
    </div>
  );
}

export function Legend() {
  const [open, setOpen] = useState(isDesktop);
  const hasResult = useTripStore((s) => s.result != null);
  const hasStorm = useTripStore((s) => s.result?.scenario != null);
  const routeOther = usePrefsStore((s) => MAP_PALETTE[BASEMAPS[s.basemap].tone].routeOther);

  return (
    <div
      data-wx-overlay="legend"
      className="pointer-events-auto absolute right-3 top-3 z-10 flex max-h-[calc(100%_-_var(--wx-bottom-inset,0px)_-_var(--wx-sheet-cover,0px)_-_12px)] w-[min(236px,calc(100%-24px))] flex-col max-lg:w-auto"
    >
      <div className="flex min-h-0 flex-col overflow-hidden rounded-panel border border-line bg-surface-900/88 shadow-panel backdrop-blur-md">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="wx-legend-body"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] font-medium text-ink hover:bg-surface-800/60"
        >
          <MapIcon aria-hidden className="size-3.5 text-ink-faint" />
          <span className="flex-1">Legend</span>
          <ChevronDown aria-hidden className={clsx('size-3.5 text-ink-faint transition-transform', open && 'rotate-180')} />
        </button>
        {open && (
          <div
            id="wx-legend-body"
            className="min-h-0 space-y-3 overflow-y-auto overscroll-contain border-t border-line px-3 pb-3 pt-2.5 lg:w-[236px] max-lg:w-[220px]"
          >
            <div>
              <SectionTitle>Checkpoint risk at truck ETA</SectionTitle>
              <ul className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11.5px] text-ink-muted">
                {RISK_LEVELS.map((level) => (
                  <li key={level} className="flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className="size-2.5 flex-none rounded-full ring-1 ring-black/60"
                      style={riskSwatchStyle(level)}
                    />
                    {RISK_LABEL[level]}
                  </li>
                ))}
              </ul>
            </div>

            {hasResult && <HeatScale />}

            <ul className="space-y-1 border-t border-line pt-2.5 text-[11.5px] text-ink-muted">
              <li className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="h-1 w-5 flex-none rounded-full"
                  style={{
                    background: `linear-gradient(90deg, ${RISK_COLOR.low} 0 40%, ${RISK_COLOR.severe} 40% 70%, ${RISK_COLOR.low} 70%)`,
                  }}
                />
                Selected route, by risk
              </li>
              <li className="flex items-center gap-2">
                <span aria-hidden className="h-1 w-5 flex-none rounded-full" style={{ background: routeOther }} />
                Alternative
                <Star aria-hidden className="ml-1 size-3 flex-none fill-accent-400 text-accent-400" />
                Recommended
              </li>
              <li className="flex items-center gap-2">
                <span aria-hidden className="grid size-4 flex-none place-items-center rounded-full bg-accent-500 text-on-accent">
                  <Truck className="size-2.5" strokeWidth={2.5} />
                </span>
                Truck
                <span aria-hidden className="ml-1 grid size-4 flex-none place-items-center rounded border border-sky-300/50 text-sky-200 light:border-sky-600/40 light:text-sky-700">
                  <Coffee className="size-2.5" />
                </span>
                Rest stop
              </li>
              {hasStorm && (
                <li className="flex items-center gap-2">
                  <span aria-hidden className="size-4 flex-none rounded-full border border-dashed border-fuchsia-200/80 light:border-fuchsia-600/80" />
                  <span>
                    Simulated storm (demo)
                    <span className="block text-ink-faint">Dashed: core, High or worse. Dotted: outer edge.</span>
                  </span>
                </li>
              )}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
