import { CloudSnow, OctagonAlert, TriangleAlert } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Notice } from '../../components/ui/Notice';
import type { AnalyzeResponse } from '../../types/api';
import { stormTiming } from './stormTiming';

/** Urgent → informational: all-routes-No-Travel, provider warnings, storm-demo disclosure. */
export function ResultBanners({ result }: { result: AnalyzeResponse }) {
  const recommended = result.routes.find((r) => r.id === result.recommendation.route_id);
  return (
    <>
      {result.recommendation.all_routes_no_travel && (
        <Notice role="alert" tone="danger" icon={<OctagonAlert />} title="Every route crosses No Travel conditions">
          Consider delaying departure or waiting the weather out.
          {recommended && ` ${recommended.name} is ranked first because it has the fewest No Travel miles.`}
        </Notice>
      )}
      {result.warnings.map((warning) => (
        <Notice key={warning} tone="warning" icon={<TriangleAlert />} title={warning} />
      ))}
      {result.scenario && (
        <Notice
          tone="demo"
          icon={<CloudSnow />}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Simulated storm active
              <Badge tone="outline">Demo</Badge>
            </span>
          }
        >
          <p>Live {result.sources.weather} forecast plus a synthetic blizzard for demonstration.</p>
          <p className="mt-0.5 text-ink-faint">{result.scenario.description}</p>
          <p className="mt-0.5 text-ink-muted">{stormTiming(result.scenario, result.routes)}</p>
        </Notice>
      )}
    </>
  );
}
