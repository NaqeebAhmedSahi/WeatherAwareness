/** Risk palette, labels and thresholds — the single place UI code gets risk colours from. */
import type { LoadRule, RiskLevel } from '../types/api';

export const RISK_LEVELS: readonly RiskLevel[] = ['low', 'moderate', 'high', 'severe', 'no_travel'] as const;

export const RISK_LABEL: Record<RiskLevel, string> = {
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
  severe: 'Severe',
  no_travel: 'No Travel',
};

/** Hex colours tuned for a dark basemap; mirrored as CSS vars (--risk-*) in index.css. */
export const RISK_COLOR: Record<RiskLevel, string> = {
  low: '#22c55e',
  moderate: '#facc15',
  high: '#fb923c',
  severe: '#ef4444',
  no_travel: '#d946ef',
};

export const RISK_SCORE: Record<RiskLevel, number> = { low: 0, moderate: 1, high: 2, severe: 3, no_travel: 4 };

export const levelFromScore = (score: number): RiskLevel =>
  RISK_LEVELS[Math.max(0, Math.min(4, Math.floor(score)))];

/** The assignment's thresholds, for the "Risk rules" reference dialog and legends. */
export const RISK_THRESHOLDS: { condition: string; unit: string; bands: Record<RiskLevel, string> }[] = [
  {
    condition: 'Wind',
    unit: 'mph',
    bands: { low: '< 25', moderate: '25 – 34', high: '35 – 44', severe: '45 – 54', no_travel: '≥ 55' },
  },
  {
    condition: 'Rain',
    unit: 'in/hr',
    bands: { low: '< 0.10', moderate: '0.10 – 0.25', high: '0.25 – 0.50', severe: '0.50 – 1.00', no_travel: '> 1.00' },
  },
  {
    condition: 'Snow',
    unit: 'in/hr',
    bands: { low: '< 0.5', moderate: '0.5 – 1.0', high: '1.0 – 2.0', severe: '2.0 – 3.0', no_travel: '> 3.0' },
  },
];

export const LOAD_RULES: { id: LoadRule; text: string; result: RiskLevel }[] = [
  { id: 'wind_55_plus_any_load', text: 'Wind ≥ 55 mph, any load', result: 'no_travel' },
  { id: 'wind_45_54_over_30k_no_travel', text: 'Wind 45–54 mph and load > 30,000 lb', result: 'no_travel' },
  { id: 'wind_35_44_over_40k_severe', text: 'Wind 35–44 mph and load > 40,000 lb', result: 'severe' },
];

export const LOAD_RULE_SHORT: Record<LoadRule, string> = {
  wind_55_plus_any_load: '≥55 mph wind → No Travel',
  wind_45_54_over_30k_no_travel: '45–54 mph & >30k lb → No Travel',
  wind_35_44_over_40k_severe: '35–44 mph & >40k lb → Severe',
};

/** Load threshold (lb, exclusive) above which each load rule applies; `null` = any load. */
export const LOAD_RULE_MIN_LB: Record<LoadRule, number | null> = {
  wind_55_plus_any_load: null,
  wind_45_54_over_30k_no_travel: 30000,
  wind_35_44_over_40k_severe: 40000,
};

/** Whether a load rule is in force for a given load (the rules use a strict "> threshold"). */
export const loadRuleApplies = (rule: LoadRule, loadLb: number): boolean => {
  const min = LOAD_RULE_MIN_LB[rule];
  return min == null || loadLb > min;
};

/**
 * The recommendation's lexicographic ranking key, in order (mirrors README.md "Route recommendation").
 * `id` matches the `recommendation.criteria` values sent by the API.
 */
export const RANKING_CRITERIA: { id: string; label: string; detail: string }[] = [
  {
    id: 'no_travel_miles',
    label: 'Fewest No Travel miles',
    detail: 'No Travel is worse than Severe, so it is compared first.',
  },
  { id: 'severe_miles', label: 'Fewest Severe miles', detail: 'Miles nearest a Severe checkpoint.' },
  { id: 'high_miles', label: 'Fewest High miles', detail: 'Miles nearest a High checkpoint.' },
  {
    id: 'average_risk',
    label: 'Lowest average risk',
    detail: 'Distance-weighted mean of checkpoint scores, 0 (Low) to 4 (No Travel).',
  },
  {
    id: 'total_duration_min',
    label: 'Shortest travel time',
    detail: 'Driving plus HOS rest when rest breaks are applied.',
  },
];
