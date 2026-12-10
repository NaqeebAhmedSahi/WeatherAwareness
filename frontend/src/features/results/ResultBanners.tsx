import { CloudSnow, OctagonAlert, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '../../components/ui/Badge';
import { Notice } from '../../components/ui/Notice';
import type { AnalyzeResponse } from '../../types/api';
import { stormsOf } from '../forecast/stormEncounter';
import { DepartureSuggestion } from './DepartureSuggestion';
import { rankedFirstBecause } from './rankedFirstBecause';
import { stormTiming } from './stormTiming';

const ALL_NO_TRAVEL_WARNING = /^Every route crosses No Travel/;

/** Urgent → informational: all-routes-No-Travel, when to leave instead, provider warnings, storm-demo
 * disclosure. `busy`: a re-run is in flight, so the suggestion's buttons wait. */
export function ResultBanners({ result, busy = false }: { result: AnalyzeResponse; busy?: boolean }) {
  const recommended = result.routes.find((r) => r.id === result.recommendation.route_id);
  const storms = stormsOf(result);
  // The danger notice below already says every route crosses No Travel: skip the API's copy of it.
  const warnings = result.recommendation.all_routes_no_travel
    ? result.warnings.filter((w) => !ALL_NO_TRAVEL_WARNING.test(w))
    : result.warnings;
  return (
    <>
      {result.recommendation.all_routes_no_travel && (
        <Notice role="alert" tone="danger" icon={<OctagonAlert />} title="Every route crosses No Travel conditions">
          Consider delaying departure or waiting the weather out.
          {recommended && ` ${recommended.name} is ranked first because ${rankedFirstBecause(recommended, result.routes)}.`}
        </Notice>
      )}
      <DepartureSuggestion result={result} busy={busy} />
      {warnings.map((warning) => (
        <Notice key={warning} tone="warning" icon={<TriangleAlert />} title={warning} />
      ))}
      {storms.length === 1 && (
        <Notice tone="demo" icon={<CloudSnow />} title={<StormTitle>Simulated storm active</StormTitle>}>
          <p>Live {result.sources.weather} forecast plus a synthetic blizzard for demonstration.</p>
          <p className="mt-0.5 text-ink-faint">{storms[0].description}</p>
          <p className="mt-0.5 text-ink-muted">{stormTiming(storms[0], result.routes)}</p>
        </Notice>
      )}
      {storms.length > 1 && (
        <Notice tone="demo" icon={<CloudSnow />} title={<StormTitle>{storms.length} simulated storms active</StormTitle>}>
          <p>
            Live {result.sources.weather} forecast plus {storms.length} synthetic blizzards for demonstration, one per
            route, fastest route first.
          </p>
          <p className="mt-0.5 text-ink-faint">
            Each is drawn as its own dashed circle and peaks when a truck leaving now on its route reaches it. Where two
            overlap, the stronger one counts.
          </p>
          <ol className="mt-1 space-y-0.5 text-ink-muted">
            {storms.map((storm, i) => (
              <li key={`${storm.route_id ?? ''}${storm.peak_time}`}>
                <span className="font-medium text-ink">
                  Storm {i + 1}
                  {storm.route_id ? ` on Route ${storm.route_id}` : ''}:
                </span>{' '}
                {stormTiming(storm, result.routes)}
              </li>
            ))}
          </ol>
        </Notice>
      )}
    </>
  );
}

function StormTitle({ children }: { children: ReactNode }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      {children}
      <Badge tone="outline">Demo</Badge>
    </span>
  );
}
