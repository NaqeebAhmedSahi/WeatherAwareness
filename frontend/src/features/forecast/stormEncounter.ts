/**
 * When the truck meets a simulated storm. Storm 1 sits on the fastest route's midpoint, further
 * storms on the next fastest routes. Each is fixed in real time (timed for a truck leaving now on
 * its route), so what a trip meets depends on its departure.
 */
import type { AnalyzeResponse, Route, StormScenario } from '../../types/api';
import { timeAtMile } from '../map/truck';
import { forecastOriginMs, hourOfTime } from './forecastTime';

const HOUR_MS = 3_600_000;
const NO_STORMS: readonly StormScenario[] = Object.freeze([]);

export type EncounterRoute = Pick<Route, 'checkpoints' | 'rest_stops' | 'distance_mi' | 'total_duration_min'> &
  Partial<Pick<Route, 'id' | 'name'>>;

/** Every simulated storm of a result, first on the fastest route (older servers send only `scenario`). */
export function stormsOf(result: Pick<AnalyzeResponse, 'scenario' | 'storms'> | null | undefined): readonly StormScenario[] {
  if (!result) return NO_STORMS;
  return result.storms ?? (result.scenario ? [result.scenario] : NO_STORMS);
}

export function fastestRoute<R extends EncounterRoute>(routes: readonly R[]): R | null {
  return routes.reduce<R | null>((best, r) => (best == null || r.total_duration_min < best.total_duration_min ? r : best), null);
}

/** The route a storm was placed on (older servers: the fastest, where the only storm sat). */
export function stormRoute<R extends EncounterRoute>(scenario: StormScenario, routes: readonly R[]): R | null {
  return (scenario.route_id != null && routes.find((r) => r.id === scenario.route_id)) || fastestRoute(routes);
}

export interface StormEncounter {
  /** When the storm's route reaches the storm's centre (epoch ms). */
  reachedMs: number;
  /** Hours from the storm's peak to then: > 0 means the truck gets there after the peak. */
  lateH: number;
}

export function stormEncounter(scenario: StormScenario, routes: readonly EncounterRoute[]): StormEncounter | null {
  const route = stormRoute(scenario, routes);
  if (!route) return null;
  const reachedMs = timeAtMile(route, scenario.route_mile ?? route.distance_mi / 2);
  if (!Number.isFinite(reachedMs)) return null;
  return { reachedMs, lateH: (reachedMs - Date.parse(scenario.peak_time)) / HOUR_MS };
}

/** Two time-sigmas after its peak the storm is under 2 % of its strength. */
export const stormHasPassed = (scenario: StormScenario, encounter: StormEncounter) =>
  encounter.lateH >= 2 * scenario.time_sigma_h;

/**
 * Forecast hour the timeline opens at: with the storm on, the whole hour the fastest route meets
 * the first storm, so the heatmap shows the conditions that route's checkpoints were rated on.
 * Otherwise (or if the storm has passed, or falls outside the 48 h) the departure.
 */
export function openingForecastHour(
  result: Pick<AnalyzeResponse, 'scenario' | 'storms' | 'routes' | 'trip'>,
  maxHour: number,
): number {
  const scenario = stormsOf(result)[0];
  if (!scenario) return 0;
  const encounter = stormEncounter(scenario, result.routes);
  if (!encounter || stormHasPassed(scenario, encounter)) return 0;
  const hour = Math.round(hourOfTime(forecastOriginMs(result.trip.departure_time), encounter.reachedMs));
  return hour >= 0 && hour <= maxHour ? hour : 0;
}
