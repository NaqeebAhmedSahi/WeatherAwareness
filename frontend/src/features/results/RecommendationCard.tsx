import { Check, ChevronRight, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card } from '../../components/ui/Card';
import { RiskSwatch } from '../../components/ui/RiskBadge';
import { formatDuration, formatMiles, formatTime, localZoneAbbr } from '../../lib/format';
import { RANKING_CRITERIA } from '../../lib/risk';
import type { Recommendation, RiskLevel, Route } from '../../types/api';
import { RiskRibbon } from './RiskRibbon';
import { describeMilesByLevel, restMinutes } from './routeModel';
import { ViaRefs } from './ViaRefs';

const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

interface RecommendationCardProps {
  recommendation: Recommendation;
  route: Route;
  routeCount: number;
}

/** The panel's hero: which route to drive, why, and its key numbers. */
export function RecommendationCard({ recommendation, route, routeCount }: RecommendationCardProps) {
  const rest = restMinutes(route);
  const miles = route.risk_summary.miles_by_level;
  const zone = localZoneAbbr(route.arrival_time);

  return (
    <section
      aria-labelledby="recommendation-title"
      className="transition-[opacity,translate] duration-[240ms] ease-out starting:translate-y-1.5 starting:opacity-0"
    >
      <Card raised className="overflow-hidden">
        <div className="px-4 pb-4 pt-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-accent-300">
              <ShieldCheck aria-hidden className="size-3.5" />
              {recommendation.all_routes_no_travel ? 'Least risky option' : 'Recommended'}
            </p>
            <p className="text-[11px] text-ink-faint">
              Safest of {routeCount} route{routeCount === 1 ? '' : 's'}
            </p>
          </div>

          <h2 id="recommendation-title" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[20px] font-semibold leading-tight tracking-tight text-ink">{route.name}</span>
            <ViaRefs via={route.via} />
          </h2>
          <p className="mt-1.5 text-[14px] leading-snug text-ink">{recommendation.headline}</p>

          {recommendation.reasons.length > 0 && (
            <ul aria-label="Why this route" className="mt-3 space-y-1.5">
              {recommendation.reasons.map((reason) => (
                <li key={reason} className="flex items-start gap-2 text-[12.5px] leading-snug text-ink-muted">
                  <Check aria-hidden className="mt-0.5 size-3.5 flex-none text-ink-faint" />
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          )}

          <RiskRibbon
            className="mt-4"
            size="lg"
            checkpoints={route.checkpoints}
            distanceMi={route.distance_mi}
            restStops={route.rest_stops}
            label={`Risk along ${route.name}: ${describeMilesByLevel(miles)}`}
          />
        </div>

        <dl className="grid grid-cols-4 border-t border-line bg-surface-850/60 [&>div:nth-child(4n)]:border-r-0 [&>div:nth-child(n+5)]:border-t">
          <Stat label="Distance" value={formatMiles(route.distance_mi)} />
          <Stat label="Driving" value={formatDuration(route.drive_duration_min)} />
          <Stat
            label="Total"
            value={formatDuration(route.total_duration_min)}
            sub={rest > 0 ? `incl. ${formatDuration(rest)} rest` : 'no rest added'}
          />
          <Stat
            label="Arrives"
            value={formatTime(route.arrival_time)}
            sub={`${weekdayFmt.format(new Date(route.arrival_time))} · ${zone}`}
          />
          <RiskMiles level="no_travel" label="No Travel" miles={miles.no_travel} />
          <RiskMiles level="severe" label="Severe" miles={miles.severe} />
          <RiskMiles level="high" label="High" miles={miles.high} />
          <Stat
            label="Avg risk"
            value={route.risk_summary.average_risk.toFixed(2)}
            sub="of 4.00"
          />
        </dl>

        <details className="group border-t border-line">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-2.5 text-[12px] text-ink-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-3.5 transition-transform duration-150 group-open:rotate-90" />
            How we choose
          </summary>
          <ol className="space-y-2 px-4 pb-4 pt-0.5">
            {RANKING_CRITERIA.map((c, i) => (
              <li key={c.id} className="flex gap-2.5 text-[12px] leading-snug">
                <span className="tabular grid size-5 flex-none place-items-center rounded-md bg-surface-700 font-mono text-[11px] text-ink-muted">
                  {i + 1}
                </span>
                <span>
                  <span className="text-ink">{c.label}</span>
                  <span className="block text-ink-faint">{c.detail}</span>
                </span>
              </li>
            ))}
          </ol>
        </details>
      </Card>
    </section>
  );
}

function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 border-r border-line px-3 py-2.5">
      <dt className="truncate text-[11px] text-ink-faint">{label}</dt>
      <dd className="tabular mt-0.5 truncate text-[13.5px] font-medium text-ink">{value}</dd>
      {sub && <dd className="truncate text-[10.5px] text-ink-faint">{sub}</dd>}
    </div>
  );
}

function RiskMiles({ level, label, miles }: { level: RiskLevel; label: string; miles: number }) {
  return (
    <Stat
      label={
        <span className="flex items-center gap-1.5">
          <RiskSwatch level={level} className="size-2" />
          {label}
        </span>
      }
      value={
        <span className={miles > 0 ? 'text-ink' : 'text-ink-muted'}>
          {formatMiles(miles, miles > 0 && miles < 10 ? 1 : 0)}
        </span>
      }
    />
  );
}
