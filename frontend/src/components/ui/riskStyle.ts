/**
 * Inline-style helpers for risk colours. Risk hexes live in lib/risk.ts (shared with the map),
 * so tints are derived with color-mix instead of hand-picked shades.
 */
import type { CSSProperties } from 'react';
import { RISK_COLOR } from '../../lib/risk';
import type { RiskLevel } from '../../types/api';

/** `pct`% of the risk colour over `base` (default transparent). */
export const riskMix = (level: RiskLevel, pct: number, base = 'transparent') =>
  `color-mix(in srgb, ${RISK_COLOR[level]} ${pct}%, ${base})`;

/**
 * Risk colour for small text: lifted towards white on dark surfaces, pulled towards black on
 * light ones (`--risk-text-*` in index.css), so it stays readable in both themes.
 */
export const riskText = (level: RiskLevel) =>
  `color-mix(in srgb, ${RISK_COLOR[level]} var(--risk-text-mix, 72%), var(--risk-text-base, #ffffff))`;

/**
 * Diagonal hatch used for No Travel everywhere (badges, ribbons, legend) so it reads as
 * "blocked" without relying on colour alone.
 */
export const noTravelHatch = (alpha = 0.38) =>
  `repeating-linear-gradient(135deg, rgb(0 0 0 / ${alpha}) 0 2px, transparent 2px 5px)`;

/** Solid swatch (ribbon segment, legend chip, dot) for a level. */
export function riskSwatchStyle(level: RiskLevel): CSSProperties {
  return level === 'no_travel'
    ? { backgroundColor: RISK_COLOR[level], backgroundImage: noTravelHatch() }
    : { backgroundColor: RISK_COLOR[level] };
}

/** Tinted surface (badge, chip) for a level. */
export function riskTintStyle(level: RiskLevel, strength = 14): CSSProperties {
  const style: CSSProperties = {
    backgroundColor: riskMix(level, strength),
    borderColor: riskMix(level, strength + 18),
    color: riskText(level),
  };
  if (level === 'no_travel') {
    style.backgroundImage = `repeating-linear-gradient(135deg, ${riskMix(level, 22)} 0 3px, transparent 3px 7px)`;
  }
  return style;
}
