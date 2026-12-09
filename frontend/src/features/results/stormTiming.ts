import { formatDayTime } from '../../lib/format';
import type { StormScenario } from '../../types/api';
import { type EncounterRoute, fastestRoute, stormEncounter, stormHasPassed, stormRoute } from '../forecast/stormEncounter';

/** Within this of the peak, the truck meets the storm at full strength. */
const NEAR_PEAK_H = 1.5;

/** When a simulated storm peaks against the moment the truck on its route reaches it. */
export function stormTiming(scenario: StormScenario, routes: readonly EncounterRoute[]): string {
  const when = formatDayTime(scenario.peak_time);
  const encounter = stormEncounter(scenario, routes);
  if (!encounter) return `It peaks ${when}.`;
  const route = stormRoute(scenario, routes);
  const who = !route || route === fastestRoute(routes) ? 'the fastest route' : (route.name ?? 'its route');
  const hours = Math.round(Math.abs(encounter.lateH));
  if (stormHasPassed(scenario, encounter)) return `It peaked ${when} and has passed before the truck gets there.`;
  if (encounter.lateH > NEAR_PEAK_H)
    return `It peaks ${when}, ${hours} h before ${who} reaches it, so the truck meets a weaker storm.`;
  if (encounter.lateH < -NEAR_PEAK_H) return `It peaks ${when}, ${hours} h after ${who} passes, so the truck meets its leading edge.`;
  return `It peaks ${when}, as ${who} reaches it.`;
}
