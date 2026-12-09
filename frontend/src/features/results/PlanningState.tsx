import { CloudSun, Gauge, Route as RouteIcon } from 'lucide-react';
import { Skeleton } from '../../components/ui/Spinner';
import { formatLb, shortPlaceLabel } from '../../lib/format';
import type { AnalyzeRequest } from '../../types/api';

/**
 * Shown while /api/analyze runs. The three steps describe what's happening; they are not ticked
 * off, because the API reports no per-step progress.
 */
export function PlanningState({ request }: { request: AnalyzeRequest | null }) {
  const steps = [
    { icon: RouteIcon, text: 'Finding up to 3 truck routes' },
    { icon: CloudSun, text: 'Sampling the forecast at each checkpoint’s ETA' },
    {
      icon: Gauge,
      text: request ? `Scoring wind, rain and snow risk for ${formatLb(request.load_lb)}` : 'Scoring wind, rain and snow risk',
    },
  ];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" aria-busy="true">
      <div className="relative h-0.5 overflow-hidden bg-surface-800">
        <span className="absolute inset-y-0 left-0 w-2/5 animate-[panel-sweep_1.5s_cubic-bezier(0.65,0,0.35,1)_infinite] rounded-full bg-accent-500/80" />
      </div>
      <div className="space-y-5 px-4 py-4 sm:px-5">
        <div role="status" aria-live="polite">
          <p className="text-[15px] font-semibold text-ink">Planning your trip…</p>
          {request && (
            <p className="mt-0.5 truncate text-[12.5px] text-ink-muted">
              {shortPlaceLabel(request.origin.label)} → {shortPlaceLabel(request.destination.label)}
            </p>
          )}
        </div>

        <ul className="space-y-2">
          {steps.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-2.5 text-[12.5px] text-ink-muted">
              <Icon aria-hidden className="size-3.5 flex-none text-ink-faint" />
              {text}
            </li>
          ))}
        </ul>

        <div className="space-y-2" aria-hidden>
          <div className="rounded-xl border border-line bg-surface-850 p-4">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-3 h-5 w-40" />
            <Skeleton className="mt-2 h-3.5 w-full" />
            <Skeleton className="mt-1.5 h-3.5 w-3/4" />
            <Skeleton className="mt-4 h-2.5 w-full rounded-full" />
          </div>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-xl border border-line bg-surface-850 px-3.5 py-3">
              <div className="flex items-center gap-2">
                <Skeleton className="size-5" />
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="ml-auto h-4 w-16 rounded-full" />
              </div>
              <Skeleton className="mt-2.5 h-3 w-2/3" />
              <Skeleton className="mt-2.5 h-2 w-full rounded-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
