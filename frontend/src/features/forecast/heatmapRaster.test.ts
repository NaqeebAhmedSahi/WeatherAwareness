import { describe, expect, it } from 'vitest';
import type { HeatmapGrid } from '../../types/api';
import { buildRampLut, HEATMAP_RAMPS } from './colorRamps';
import {
  bilinearSample,
  boxBlur,
  buildSamplingPlan,
  corridorMask,
  denseHourGrid,
  featherAlpha,
  imageCorners,
  latFromMercatorY,
  mercatorY,
  pixelColToGridCol,
  pixelRowToGridRow,
  pixelRowToLat,
  rasterGeo,
  rasterSize,
  renderRaster,
} from './heatmapRaster';

const GRID: HeatmapGrid = { min_lng: -112, min_lat: 38, cell_lat_deg: 0.2, cell_lng_deg: 0.25, rows: 10, cols: 16 };

describe('bilinear sampling', () => {
  const values = [0, 10, 20, 30]; // 2×2: row 0 = [0, 10], row 1 = [20, 30]

  it('interpolates between cell centres', () => {
    expect(bilinearSample(values, null, 2, 2, 0, 0)).toEqual({ value: 0, coverage: 1 });
    expect(bilinearSample(values, null, 2, 2, 0.5, 0.5).value).toBeCloseTo(15);
    expect(bilinearSample(values, null, 2, 2, 0, 0.25).value).toBeCloseTo(2.5);
    expect(bilinearSample(values, null, 2, 2, 1, 0.5).value).toBeCloseTo(25);
  });

  it('drops NaN / masked neighbours and renormalises', () => {
    const withNaN = [0, Number.NaN, 20, 30];
    const s = bilinearSample(withNaN, null, 2, 2, 0, 0.5);
    expect(s.value).toBeCloseTo(0);
    expect(s.coverage).toBeCloseTo(0.5);

    const mask = [1, 1, 0, 1];
    const m = bilinearSample(values, mask, 2, 2, 0.5, 0.5);
    expect(m.value).toBeCloseTo((0 + 10 + 30) / 3);
    expect(m.coverage).toBeCloseTo(0.75);
  });

  it('returns NaN with zero coverage when nothing valid is near', () => {
    const s = bilinearSample([Number.NaN, Number.NaN, Number.NaN, Number.NaN], null, 2, 2, 0.5, 0.5);
    expect(s.coverage).toBe(0);
    expect(Number.isNaN(s.value)).toBe(true);
    // Outside the grid entirely.
    expect(bilinearSample(values, null, 2, 2, -3, -3).coverage).toBe(0);
  });

  it('feathers alpha smoothly from 0 to 1 with coverage', () => {
    expect(featherAlpha(0)).toBe(0);
    expect(featherAlpha(1)).toBe(1);
    expect(featherAlpha(0.5)).toBeCloseTo(0.5);
    expect(featherAlpha(0.25)).toBeLessThan(0.25);
  });
});

describe('mercator row mapping', () => {
  it('round-trips latitude through mercator Y', () => {
    for (const lat of [-60, -10, 0, 25.5, 40, 49.9]) expect(latFromMercatorY(mercatorY(lat))).toBeCloseTo(lat, 9);
  });

  it('maps the image edges to the padded bbox and rows non-linearly in latitude', () => {
    const geo = rasterGeo(GRID, 1);
    expect(geo.north).toBeCloseTo(38 + 11 * 0.2);
    expect(geo.south).toBeCloseTo(38 - 0.2);
    expect(imageCorners(geo)).toEqual([
      [geo.west, geo.north],
      [geo.east, geo.north],
      [geo.east, geo.south],
      [geo.west, geo.south],
    ]);
    const H = 1000;
    // Pixel edges land on the bbox.
    expect(pixelRowToLat(-0.5, H, geo)).toBeCloseTo(geo.north, 9);
    expect(pixelRowToLat(H - 0.5, H, geo)).toBeCloseTo(geo.south, 9);
    // The middle row is the mercator midpoint, which is north of the plain latitude midpoint.
    const mid = pixelRowToLat(H / 2 - 0.5, H, geo);
    const mercMid = latFromMercatorY((mercatorY(geo.north) + mercatorY(geo.south)) / 2);
    expect(mid).toBeCloseTo(mercMid, 9);
    expect(mid).toBeGreaterThan((geo.north + geo.south) / 2);
  });

  it('places cell centres on integer grid coordinates', () => {
    const geo = rasterGeo(GRID, 1);
    const { width, height } = rasterSize(geo, { pxPerCell: 10 });
    expect(width).toBe((16 + 2) * 10);
    // Pixel column at the centre of col 0 → 0; rows grow northwards while pixel y grows south.
    const xCentre0 = ((GRID.min_lng + 0.5 * GRID.cell_lng_deg - geo.west) / (geo.east - geo.west)) * width - 0.5;
    expect(pixelColToGridCol(xCentre0, width, geo)).toBeCloseTo(0, 9);
    expect(pixelRowToGridRow(0, height, geo)).toBeGreaterThan(pixelRowToGridRow(height - 1, height, geo));
    expect(pixelRowToGridRow(height - 1, height, geo)).toBeLessThan(-0.5);
  });

  it('keeps pixels square in mercator space and respects the size cap', () => {
    const geo = rasterGeo(GRID, 1);
    const { width, height } = rasterSize(geo, { pxPerCell: 10 });
    const aspect = (mercatorY(geo.north) - mercatorY(geo.south)) / ((geo.east - geo.west) * (Math.PI / 180));
    expect(height / width).toBeCloseTo(aspect, 2);
    const capped = rasterSize(rasterGeo({ ...GRID, cols: 400, rows: 120 }), { pxPerCell: 10, maxSide: 1024 });
    expect(Math.max(capped.width, capped.height)).toBeLessThanOrEqual(1024);
  });
});

describe('raster rendering', () => {
  const cells: [number, number][] = [];
  for (let r = 3; r <= 6; r += 1) for (let c = 4; c <= 11; c += 1) cells.push([r, c]);

  it('paints the corridor, fades its edge and leaves the rest transparent', () => {
    const geo = rasterGeo(GRID, 1);
    const { width, height } = rasterSize(geo, { pxPerCell: 8 });
    const mask = corridorMask(GRID, cells);
    const plan = buildSamplingPlan(geo, mask, width, height);
    const values = new Float32Array(GRID.rows * GRID.cols).fill(Number.NaN);
    for (const [r, c] of cells) values[r * GRID.cols + c] = 40; // High wind everywhere in the corridor
    const lut = buildRampLut(HEATMAP_RAMPS.wind);
    const out = renderRaster(plan, values, lut);

    const alphaAt = (x: number, y: number) => out[(y * width + x) * 4 + 3];
    // Find the pixel at the centre of cell (4, 7).
    const lngC = GRID.min_lng + 7.5 * GRID.cell_lng_deg;
    const latC = GRID.min_lat + 4.5 * GRID.cell_lat_deg;
    const x = Math.round(((lngC - geo.west) / (geo.east - geo.west)) * width - 0.5);
    const y = Math.round(
      ((mercatorY(geo.north) - mercatorY(latC)) / (mercatorY(geo.north) - mercatorY(geo.south))) * height - 0.5,
    );
    const inside = (y * width + x) * 4;
    const i40 = Math.round(((40 - lut.min) / (lut.max - lut.min)) * (lut.size - 1)) * 4;
    expect([...out.slice(inside, inside + 3)]).toEqual([...lut.rgba.slice(i40, i40 + 3)]);
    expect(alphaAt(x, y)).toBe(lut.rgba[i40 + 3]);
    // Image corners are far from the corridor.
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(width - 1, height - 1)).toBe(0);
    // Walking west from the corridor centre, alpha never increases (soft edge, no ring).
    let prev = 255;
    for (let xx = x; xx >= 0; xx -= 1) {
      const a = alphaAt(xx, y);
      expect(a).toBeLessThanOrEqual(prev);
      prev = a;
    }
    expect(prev).toBe(0);
  });

  it('smooths with a normalised blur without shifting uniform values', () => {
    const geo = rasterGeo(GRID, 1);
    const { width, height } = rasterSize(geo, { pxPerCell: 8 });
    const plan = buildSamplingPlan(geo, corridorMask(GRID, cells), width, height);
    const values = new Float32Array(GRID.rows * GRID.cols).fill(Number.NaN);
    for (const [r, c] of cells) values[r * GRID.cols + c] = 30;
    const lut = buildRampLut(HEATMAP_RAMPS.wind);
    const sharp = renderRaster(plan, values, lut);
    const soft = renderRaster(plan, values, lut, undefined, 4);
    const i30 = Math.round(((30 - lut.min) / (lut.max - lut.min)) * (lut.size - 1)) * 4;
    // Every painted pixel keeps the exact colour of 30 mph (only alpha feathers).
    let painted = 0;
    for (let i = 0; i < soft.length; i += 4) {
      if (soft[i + 3] === 0) continue;
      painted += 1;
      expect([soft[i], soft[i + 1], soft[i + 2]]).toEqual([...lut.rgba.slice(i30, i30 + 3)]);
    }
    expect(painted).toBeGreaterThan(0);
    // The blurred edge is wider (more partially transparent pixels) but corners stay empty.
    const partial = (img: Uint8ClampedArray) => {
      let n = 0;
      for (let i = 3; i < img.length; i += 4) if (img[i] > 0 && img[i] < lut.rgba[i30 + 3]) n += 1;
      return n;
    };
    expect(partial(soft)).toBeGreaterThan(partial(sharp));
    expect(soft[3]).toBe(0);
  });

  it('box blur conserves mass away from the edges and is a no-op at radius 0', () => {
    const w = 21;
    const h = 21;
    const field = new Float32Array(w * h);
    field[10 * w + 10] = 1;
    const tmp = new Float32Array(w * h);
    boxBlur(field, tmp, w, h, 0);
    expect(field[10 * w + 10]).toBe(1);
    boxBlur(field, tmp, w, h, 2);
    const total = field.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 5);
    expect(field[10 * w + 10]).toBeLessThan(1);
    expect(field[10 * w + 10]).toBeGreaterThan(field[10 * w + 13]);
    expect(field[0]).toBe(0);
  });

  it('box blur matches a direct zero-padded convolution, including fields narrower than the kernel', () => {
    const reference = (src: Float32Array, w: number, h: number, r: number, passes: number) => {
      let f = Float64Array.from(src);
      for (let p = 0; p < passes; p += 1) {
        const t = new Float64Array(w * h);
        for (let y = 0; y < h; y += 1)
          for (let x = 0; x < w; x += 1) {
            let s = 0;
            for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k += 1) s += f[y * w + k];
            t[y * w + x] = s / (2 * r + 1);
          }
        const o = new Float64Array(w * h);
        for (let y = 0; y < h; y += 1)
          for (let x = 0; x < w; x += 1) {
            let s = 0;
            for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k += 1) s += t[k * w + x];
            o[y * w + x] = s / (2 * r + 1);
          }
        f = o;
      }
      return f;
    };
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const [w, h, r] of [[17, 11, 3], [5, 9, 4], [3, 2, 5], [9, 9, 4], [1, 6, 2]]) {
      const field = Float32Array.from({ length: w * h }, rand);
      const expected = reference(field, w, h, r, 2);
      boxBlur(field, new Float32Array(w * h), w, h, r, 2);
      for (let i = 0; i < w * h; i += 1) expect(field[i]).toBeCloseTo(expected[i], 5);
    }
  });

  it('writes identical pixels on the packed 32-bit path and the byte-wise fallback', () => {
    const geo = rasterGeo(GRID, 1);
    const { width, height } = rasterSize(geo, { pxPerCell: 8 });
    const plan = buildSamplingPlan(geo, corridorMask(GRID, cells), width, height);
    const values = new Float32Array(GRID.rows * GRID.cols).fill(Number.NaN);
    cells.forEach(([r, c], i) => (values[r * GRID.cols + c] = (i * 7) % 60));
    const lut = buildRampLut(HEATMAP_RAMPS.wind);
    const packed = renderRaster(plan, values, lut, undefined, 3);
    // A buffer view at an odd byte offset can't be viewed as Uint32, forcing the byte path.
    const bytes = new Uint8ClampedArray(new ArrayBuffer(packed.length + 1), 1, packed.length);
    renderRaster(plan, values, lut, bytes, 3);
    let maxDiff = 0;
    for (let i = 0; i < packed.length; i += 1) maxDiff = Math.max(maxDiff, Math.abs(packed[i] - bytes[i]));
    expect(maxDiff).toBeLessThanOrEqual(1); // alpha rounding only
  });

  it('builds dense hour-major grids with NaN for missing cells', () => {
    const grid = { rows: 2, cols: 2 };
    const dense = denseHourGrid(grid, [[0, 1], [1, 0]], [[1, 2, 3], [4, 5, 6]], 3);
    expect(dense.length).toBe(12);
    expect(Number.isNaN(dense[0])).toBe(true);
    expect(dense[1]).toBe(1); // hour 0, cell (0,1)
    expect(dense[2]).toBe(4); // hour 0, cell (1,0)
    expect(dense[4 + 1]).toBe(2); // hour 1, cell (0,1)
    expect(dense[8 + 2]).toBe(6); // hour 2, cell (1,0)
  });
});
