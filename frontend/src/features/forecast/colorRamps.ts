/**
 * Heatmap colour ramps, one per metric, tied to the assignment's risk thresholds.
 *
 * Every ramp has one stop per risk level, placed at the value where that level starts
 * (e.g. wind 25 / 35 / 45 / 55 mph). At a stop the colour is exactly `RISK_COLOR[level]`, and
 * inside a band the colour *holds* the band's level colour and only blends towards the next one
 * over the last `COLOR_BLEND` of the band. That keeps the heatmap honest — a 30 mph cell reads as
 * "Moderate" just like a 30 mph checkpoint — while still giving smooth, seam-free gradients.
 * Alpha rises with intensity so calm areas stay quiet and dangerous ones pop.
 */
import { RISK_COLOR, RISK_LABEL } from '../../lib/risk';
import type { HeatmapMetric } from '../../store/useTripStore';
import type { RiskLevel } from '../../types/api';

export type RGB = readonly [number, number, number];
/** r, g, b in 0–255 and alpha in 0–1. */
export type RGBA = readonly [number, number, number, number];

export interface RampStop {
  /** Value where `level` starts (inclusive). */
  value: number;
  level: RiskLevel;
  /** Opacity at exactly this value (0–1). */
  alpha: number;
}

export interface ColorRamp {
  metric: HeatmapMetric;
  /** "Wind", "Risk score" … */
  label: string;
  /** Short unit for legends ("mph", "in/hr", "" for the unitless score). */
  unit: string;
  /** Ascending by value; one per risk level. */
  stops: readonly RampStop[];
  /** Upper end of the LUT domain; anything above renders like the last stop. */
  max: number;
  /** Tick label for a stop value. */
  formatTick: (value: number) => string;
}

/** Fraction of each band (at its upper end) over which the colour blends into the next level. */
export const COLOR_BLEND = 0.3;
/**
 * Share of a band's opacity rise spread gently across the band; the rest happens in the blend
 * zone with the colour change, so e.g. "Low" stays a faint tint until it nears "Moderate".
 */
export const ALPHA_GRADUAL = 0.35;

const RISK_STOP_ALPHA: Record<RiskLevel, number> = {
  low: 0.05,
  moderate: 0.42,
  high: 0.54,
  severe: 0.64,
  no_travel: 0.74,
};

const stopsAt = (values: readonly [number, number, number, number, number]): RampStop[] =>
  (['low', 'moderate', 'high', 'severe', 'no_travel'] as const).map((level, i) => ({
    value: values[i],
    level,
    alpha: RISK_STOP_ALPHA[level],
  }));

const fixed = (digits: number) => (v: number) => v.toFixed(digits);

/**
 * Rain and snow No Travel is strictly *greater than* 1.00 / 3.0 in/hr (exactly 1.00 is still
 * Severe), so their last stop starts a hair above the threshold.
 */
const ABOVE = 1e-6;

export const HEATMAP_RAMPS: Record<HeatmapMetric, ColorRamp> = {
  risk: {
    metric: 'risk',
    label: 'Risk score',
    unit: '',
    // Continuous load-aware score whose integer part is the discrete level.
    stops: stopsAt([0, 1, 2, 3, 4]).map((s) => (s.level === 'low' ? { ...s, alpha: 0.07 } : s)),
    max: 4,
    formatTick: (v) => String(v),
  },
  wind: {
    metric: 'wind',
    label: 'Wind',
    unit: 'mph',
    stops: stopsAt([0, 25, 35, 45, 55]),
    max: 70,
    formatTick: (v) => String(v),
  },
  rain: {
    metric: 'rain',
    label: 'Rain',
    unit: 'in/hr',
    stops: stopsAt([0, 0.1, 0.25, 0.5, 1.0 + ABOVE]),
    max: 1.25,
    formatTick: fixed(2),
  },
  snow: {
    metric: 'snow',
    label: 'Snow',
    unit: 'in/hr',
    stops: stopsAt([0, 0.5, 1.0, 2.0, 3.0 + ABOVE]),
    max: 3.5,
    formatTick: fixed(1),
  },
};

export const HEATMAP_METRICS: readonly HeatmapMetric[] = ['risk', 'wind', 'rain', 'snow'];

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  const n = Number.parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const LEVEL_RGB: Record<RiskLevel, RGB> = {
  low: hexToRgb(RISK_COLOR.low),
  moderate: hexToRgb(RISK_COLOR.moderate),
  high: hexToRgb(RISK_COLOR.high),
  severe: hexToRgb(RISK_COLOR.severe),
  no_travel: hexToRgb(RISK_COLOR.no_travel),
};

export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Colour + opacity for a value. Non-finite values are fully transparent. */
export function evaluateRamp(ramp: ColorRamp, value: number): RGBA {
  if (!Number.isFinite(value)) return [0, 0, 0, 0];
  const { stops } = ramp;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (value <= first.value) return [...LEVEL_RGB[first.level], first.alpha];
  if (value >= last.value) return [...LEVEL_RGB[last.level], last.alpha];

  let k = 0;
  while (value >= stops[k + 1].value) k += 1;
  const lo = stops[k];
  const hi = stops[k + 1];
  const u = (value - lo.value) / (hi.value - lo.value);
  // Colour holds the band's level and blends only near the next threshold.
  const t = smoothstep(1 - COLOR_BLEND, 1, u);
  const a = LEVEL_RGB[lo.level];
  const b = LEVEL_RGB[hi.level];
  const alpha = mix(lo.alpha, hi.alpha, ALPHA_GRADUAL * u * u + (1 - ALPHA_GRADUAL) * t);
  return [Math.round(mix(a[0], b[0], t)), Math.round(mix(a[1], b[1], t)), Math.round(mix(a[2], b[2], t)), alpha];
}

export interface RampLut {
  /** `size` RGBA entries, alpha scaled to 0–255. */
  rgba: Uint8ClampedArray;
  size: number;
  min: number;
  max: number;
}

/** Pre-sample a ramp so the raster loop is a single array lookup per pixel. */
export function buildRampLut(ramp: ColorRamp, size = 1024): RampLut {
  const min = ramp.stops[0].value;
  const max = ramp.max;
  const rgba = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i += 1) {
    const [r, g, b, a] = evaluateRamp(ramp, min + ((max - min) * i) / (size - 1));
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = Math.round(a * 255);
  }
  return { rgba, size, min, max };
}

/** LUT index for a value (clamped to the domain). */
export function lutIndex(lut: RampLut, value: number): number {
  const i = Math.round(((value - lut.min) / (lut.max - lut.min)) * (lut.size - 1));
  return i < 0 ? 0 : i >= lut.size ? lut.size - 1 : i;
}

export const rgbaCss = ([r, g, b, a]: RGBA) => `rgb(${r} ${g} ${b} / ${Math.round(a * 1000) / 1000})`;

export interface LegendBand {
  level: RiskLevel;
  label: string;
  /** Value where the band starts, formatted ("25"). */
  from: string;
  /** CSS gradient that reproduces the ramp across this band exactly. */
  background: string;
}

/**
 * The legend draws one equal-width segment per risk band (thresholds are not evenly spaced, so
 * a linear value axis would squash the low bands). Each segment samples the real ramp.
 */
export function legendBands(ramp: ColorRamp, samples = 8): LegendBand[] {
  const { stops } = ramp;
  return stops.map((stop, k) => {
    const end = k + 1 < stops.length ? stops[k + 1].value : ramp.max;
    const parts: string[] = [];
    for (let i = 0; i <= samples; i += 1) {
      // Sample just short of the next threshold so the segment ends in its own band.
      const v = stop.value + ((end - stop.value) * i * 0.999) / samples;
      parts.push(`${rgbaCss(evaluateRamp(ramp, v))} ${((i / samples) * 100).toFixed(1)}%`);
    }
    return {
      level: stop.level,
      label: RISK_LABEL[stop.level],
      from: ramp.formatTick(stop.value),
      background: `linear-gradient(90deg, ${parts.join(', ')})`,
    };
  });
}
