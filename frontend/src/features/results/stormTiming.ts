import { formatDayTime } from '../../lib/format';
import type { Route, StormScenario } from '../../types/api';
import { stormEncounter, stormHasPassed } from '../forecast/stormEncounter';

/** Within this of the peak, the truck meets the storm at full strength. */
const NEAR_PEAK_H = 1.5;

/** When the simulated storm peaks against the moment the fastest route's truck reaches it. */
export function stormTiming(
  scenario: StormScenario,
  routes: readonly Pick<Route, 'checkpoints' | 'rest_stops' | 'distance_mi' | 'total_duration_min'>[],
): string {
  const when = formatDayTime(scenario.peak_time);
  const encounter = stormEncounter(scenario, routes);
  if (!encounter) return `It peaks ${when}.`;
  const hours = Math.round(Math.abs(encounter.lateH));
  if (stormHasPassed(scenario, encounter)) return `It peaked ${when} and has passed before the truck gets there.`;
  if (encounter.lateH > NEAR_PEAK_H)
    return `It peaks ${when}, ${hours} h before the fastest route reaches it, so the truck meets a weaker storm.`;
  if (encounter.lateH < -NEAR_PEAK_H)
    return `It peaks ${when}, ${hours} h after the fastest route passes, so the truck meets its leading edge.`;
  return `It peaks ${when}, as the fastest route reaches it.`;
}
