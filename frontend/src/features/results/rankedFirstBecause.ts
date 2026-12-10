import type { Route } from '../../types/api';

/** The ranking's mileage criteria, worst first, as the server ranks them (trips/services/recommend.py). */
const CRITERIA = [
  ['no_travel', 'No Travel'],
  ['severe', 'Severe'],
  ['high', 'High'],
] as const;

/** Rounded like the server's ranking keys, so the copy never cites a difference the ranking ignored. */
const miles = (route: Route, level: (typeof CRITERIA)[number][0]) =>
  Math.round(route.risk_summary.miles_by_level[level] * 10) / 10;
const average = (route: Route) => Math.round(route.risk_summary.average_risk * 100) / 100;

/**
 * Why `winner` is ranked first, for the "every route crosses No Travel" notice. Walks the ranking
 * order and names the criterion that settles it against the routes still tied with it.
 */
export function rankedFirstBecause(winner: Route, routes: readonly Route[]): string {
  let tiedWith = routes.filter((r) => r.id !== winner.id);
  if (tiedWith.length === 0) return 'it is the only route';
  const tiedOn: string[] = [];
  for (const [level, label] of CRITERIA) {
    const mine = miles(winner, level);
    const beaten = tiedWith.filter((r) => miles(r, level) > mine);
    if (beaten.length === tiedWith.length) {
      const fewest = `the fewest ${label} miles`;
      if (tiedOn.length === 0) return `it has ${fewest}`;
      const ties = tiedWith.length === routes.length - 1 ? 'all routes' : 'the closest routes';
      return `${ties} have the same ${tiedOn.join(' and ')} miles and it has ${fewest}`;
    }
    tiedWith = tiedWith.filter((r) => miles(r, level) === mine);
    tiedOn.push(label);
  }
  const lead = tiedWith.length === routes.length - 1 ? 'all routes' : 'the closest routes';
  if (tiedWith.every((r) => average(r) > average(winner)))
    return `${lead} have the same No Travel, Severe and High miles and its weather is calmer overall`;
  return `${lead} have the same weather risk and it is the fastest`;
}
