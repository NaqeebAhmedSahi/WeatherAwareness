/**
 * When the truck meets the simulated storm. The storm sits on the fastest route's midpoint and is
 * fixed in real time (timed for a truck leaving now), so what a trip meets depends on its departure.
 */
import type { AnalyzeResponse, Route, StormScenario } from '../../types/api';
import { timeAtMile } from '../map/truck';
import { forecastOriginMs, hourOfTime } from './forecastTime';

const HOUR_MS = 3_600_000;

type EncounterRoute = Pick<Route, 'checkpoints' | 'rest_stops' | 'distance_mi' | 'total_duration_min'>;

export interface StormEncounter {
  /** When the fastest route's truck reaches the storm's centre (epoch ms). */
  reachedMs: number;
  /** Hours from the storm's peak to then: > 0 means the truck gets there after the peak. */
  lateH: number;
}

export function stormEncounter(scenario: StormScenario, routes: readonly EncounterRoute[]): StormEncounter | null {
  const fastest = routes.reduce<EncounterRoute | null>(
    (best, r) => (best == null || r.total_duration_min < best.total_duration_min ? r : best),
    null,
  );
  if (!fastest) return null;
  const reachedMs = timeAtMile(fastest, fastest.distance_mi / 2);
  if (!Number.isFinite(reachedMs)) return null;
  return { reachedMs, lateH: (reachedMs - Date.parse(scenario.peak_time)) / HOUR_MS };
}

/** Two time-sigmas after its peak the storm is under 2 % of its strength. */
export const stormHasPassed = (scenario: StormScenario, encounter: StormEncounter) =>
  encounter.lateH >= 2 * scenario.time_sigma_h;

/**
 * Forecast hour the timeline opens at: with the storm on, the whole hour the fastest route meets
 * it, so the heatmap shows the conditions that route's checkpoints were rated on. Otherwise (or
 * if the storm has passed, or falls outside the 48 h) the departure.
 */
export function openingForecastHour(result: Pick<AnalyzeResponse, 'scenario' | 'routes' | 'trip'>, maxHour: number): number {
  const { scenario } = result;
  if (!scenario) return 0;
  const encounter = stormEncounter(scenario, result.routes);
  if (!encounter || stormHasPassed(scenario, encounter)) return 0;
  const hour = Math.round(hourOfTime(forecastOriginMs(result.trip.departure_time), encounter.reachedMs));
  return hour >= 0 && hour <= maxHour ? hour : 0;
}
