import { describe, expect, it } from 'vitest';
import { RISK_COLOR } from '../../lib/risk';
import type { RiskLevel } from '../../types/api';
import { COLOR_BLEND, HEATMAP_RAMPS, buildRampLut, evaluateRamp, hexToRgb, legendBands, lutIndex } from './colorRamps';

const rgbOf = (level: RiskLevel) => [...hexToRgb(RISK_COLOR[level])];
const rgb = (v: readonly number[]) => v.slice(0, 3);

describe('colour ramps', () => {
  it('hits the exact risk colour at every assignment threshold', () => {
    const cases: [keyof typeof HEATMAP_RAMPS, number, RiskLevel][] = [
      ['wind', 0, 'low'],
      ['wind', 25, 'moderate'],
      ['wind', 35, 'high'],
      ['wind', 45, 'severe'],
      ['wind', 55, 'no_travel'],
      ['rain', 0.1, 'moderate'],
      ['rain', 0.25, 'high'],
      ['rain', 0.5, 'severe'],
      ['rain', 1.01, 'no_travel'], // strictly > 1.00 in/hr
      ['snow', 0.5, 'moderate'],
      ['snow', 1.0, 'high'],
      ['snow', 2.0, 'severe'],
      ['snow', 3.01, 'no_travel'], // strictly > 3.0 in/hr
      ['risk', 1, 'moderate'],
      ['risk', 2, 'high'],
      ['risk', 3, 'severe'],
      ['risk', 4, 'no_travel'],
    ];
    for (const [metric, value, level] of cases) {
      expect(rgb(evaluateRamp(HEATMAP_RAMPS[metric], value)), `${metric} @ ${value}`).toEqual(rgbOf(level));
    }
  });

  it('holds the band colour until the blend zone just below the next threshold', () => {
    const wind = HEATMAP_RAMPS.wind;
    // 30 mph is Moderate: halfway through the 25–35 band, still pure yellow.
    expect(rgb(evaluateRamp(wind, 30))).toEqual(rgbOf('moderate'));
    // Start of the blend zone is still the band colour.
    expect(rgb(evaluateRamp(wind, 25 + 10 * (1 - COLOR_BLEND)))).toEqual(rgbOf('moderate'));
    // Inside the blend zone it moves towards orange.
    const nearHigh = evaluateRamp(wind, 34.5);
    expect(rgb(nearHigh)).not.toEqual(rgbOf('moderate'));
    expect(rgb(nearHigh)).not.toEqual(rgbOf('high'));
  });

  it('raises opacity with intensity and clamps outside the domain', () => {
    const snow = HEATMAP_RAMPS.snow;
    const alphas = [0, 0.25, 0.5, 1, 2, 3].map((v) => evaluateRamp(snow, v)[3]);
    for (let i = 1; i < alphas.length; i += 1) expect(alphas[i]).toBeGreaterThan(alphas[i - 1]);
    expect(evaluateRamp(snow, 10)).toEqual(evaluateRamp(snow, 3.01));
    expect(evaluateRamp(snow, -1)).toEqual(evaluateRamp(snow, 0));
    expect(evaluateRamp(snow, Number.NaN)).toEqual([0, 0, 0, 0]);
  });

  it('builds a LUT that agrees with the ramp', () => {
    const ramp = HEATMAP_RAMPS.wind;
    const lut = buildRampLut(ramp, 1024);
    for (const v of [0, 12, 25, 40, 55, 70]) {
      const i = lutIndex(lut, v);
      const [r, g, b, a] = evaluateRamp(ramp, lut.min + ((lut.max - lut.min) * i) / (lut.size - 1));
      expect([...lut.rgba.slice(i * 4, i * 4 + 4)]).toEqual([r, g, b, Math.round(a * 255)]);
    }
    expect(lutIndex(lut, -5)).toBe(0);
    expect(lutIndex(lut, 500)).toBe(1023);
  });

  it('describes one legend band per risk level with threshold labels', () => {
    const bands = legendBands(HEATMAP_RAMPS.rain);
    expect(bands.map((b) => b.from)).toEqual(['0.00', '0.10', '0.25', '0.50', '1.00']);
    expect(bands.map((b) => b.level)).toEqual(['low', 'moderate', 'high', 'severe', 'no_travel']);
    expect(bands[1].background).toContain('linear-gradient');
  });
});
