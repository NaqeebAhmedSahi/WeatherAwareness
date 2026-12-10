import { formatDayTime, formatDuration, formatTime } from '../../lib/format';
import type { AnalyzeResponse } from '../../types/api';

export interface SuggestionCopy {
  title: string;
  body: string;
  /** The suggested departure (ISO) and its button label, or null when none was found. */
  departure: string | null;
  action: string | null;
}

/** "6:30 PM" on the same local day as `from`, else "Thu 6:30 PM". */
export function clockLabel(iso: string, from: string): string {
  return new Date(iso).toDateString() === new Date(from).toDateString() ? formatTime(iso) : formatDayTime(iso);
}

/** Copy for the "wait for a clear route" card, or null when a route is already clear. */
export function departureSuggestionCopy(result: AnalyzeResponse): SuggestionCopy | null {
  const suggestion = result.departure_suggestion;
  if (!suggestion) return null;
  const leaving = result.trip.departure_time;
  const now = clockLabel(leaving, leaving);
  const route = result.routes.find((r) => r.id === suggestion.route_id);
  if (!suggestion.departure_time || suggestion.wait_min == null || !route) {
    const least = result.routes.find((r) => r.id === result.recommendation.route_id);
    return {
      title: `No clear departure in the next ${suggestion.searched_hours} h`,
      body:
        `Every route crosses Severe or No Travel weather leaving at ${now}, and at every later departure ` +
        `tried (every 15 min for ${suggestion.searched_hours} h).` +
        (least ? ` ${least.name} is still the least risky.` : ''),
      departure: null,
      action: null,
    };
  }
  const when = clockLabel(suggestion.departure_time, leaving);
  const high = suggestion.high_miles ?? 0;
  const rest = high > 0 ? `, with ${high.toFixed(1)} mi of High risk left` : ' and has no High-risk weather';
  return {
    title: `Wait until ${when} for a safer route`,
    body:
      `Every route crosses Severe or No Travel weather leaving at ${now}. ` +
      `Leave ${formatDuration(suggestion.wait_min)} later, at ${when}, and ${route.name} avoids them${rest}.`,
    departure: suggestion.departure_time,
    action: `Show the trip leaving at ${when}`,
  };
}
