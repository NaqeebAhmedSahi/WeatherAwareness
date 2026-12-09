/**
 * Pure raster maths for the corridor heatmap.
 *
 * The API sends a sparse lat/lng cell grid (only corridor cells). We turn one (metric, hour)
 * slice into a smooth RGBA image:
 *
 * 1. Image rows are laid out in **Web-Mercator Y**: MapLibre stretches an image source linearly
 *    between its corner coordinates in mercator space, so pixel row → latitude must go through
 *    the inverse mercator, otherwise the heat drifts north/south of the corridor by up to a cell.
 * 2. Each pixel is a **bilinear** blend of the four surrounding cell centres. Missing cells
 *    (outside the corridor, or NaN data) drop out and the remaining weights are renormalised
 *    ("normalised convolution"); the summed weight of the valid neighbours (the *coverage*) fades
 *    alpha, which gives the corridor a soft, feathered edge instead of a staircase.
 * 3. A small normalised blur (~0.45 cell) rounds off the kinks bilinear contours show at cell
 *    boundaries, so storm edges read as smooth curves rather than stair steps.
 * 4. The geometric part (which cells, which weights) is identical for every hour and metric, so
 *    it is computed once as a `SamplingPlan`; rendering a frame is then a tight loop of
 *    multiply-adds, two separable blurs and a colour LUT lookup.
 */
import type { HeatmapGrid } from '../../types/api';
import type { RampLut } from './colorRamps';
import { smoothstep } from './colorRamps';

const DEG = Math.PI / 180;

/** Web-Mercator Y (unitless, radians-based) for a latitude in degrees. Grows northwards. */
export const mercatorY = (lat: number): number => Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2));

/** Inverse of `mercatorY`. */
export const latFromMercatorY = (y: number): number => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / DEG;

/** Geographic frame of the raster: the grid bbox grown by `pad` cells on every side. */
export interface RasterGeo {
  rows: number;
  cols: number;
  cellLat: number;
  cellLng: number;
  /** Grid origin (south-west corner of cell [0, 0]). */
  minLat: number;
  minLng: number;
  /** Padding in cells around the grid, so the feathered edge fades out inside the image. */
  pad: number;
  /** Image bounds (grid bbox + padding). */
  west: number;
  east: number;
  south: number;
  north: number;
}

export function rasterGeo(grid: HeatmapGrid, pad = 1): RasterGeo {
  const west = grid.min_lng - pad * grid.cell_lng_deg;
  const east = grid.min_lng + (grid.cols + pad) * grid.cell_lng_deg;
  const south = grid.min_lat - pad * grid.cell_lat_deg;
  const north = grid.min_lat + (grid.rows + pad) * grid.cell_lat_deg;
  return {
    rows: grid.rows,
    cols: grid.cols,
    cellLat: grid.cell_lat_deg,
    cellLng: grid.cell_lng_deg,
    minLat: grid.min_lat,
    minLng: grid.min_lng,
    pad,
    west,
    east,
    south,
    north,
  };
}

export type Corners = [[number, number], [number, number], [number, number], [number, number]];

/** Image-source corners: top-left, top-right, bottom-right, bottom-left (MapLibre order). */
export const imageCorners = (geo: RasterGeo): Corners => [
  [geo.west, geo.north],
  [geo.east, geo.north],
  [geo.east, geo.south],
  [geo.west, geo.south],
];

export interface RasterSizeOptions {
  /** Target pixels per grid cell along the longitude axis. */
  pxPerCell?: number;
  /** Cap for the longer image side. */
  maxSide?: number;
}

/**
 * Image size with (near) square pixels in mercator space: width follows the cell count, height
 * follows the mercator aspect ratio of the bbox. Scaled down to respect `maxSide`.
 */
export function rasterSize(geo: RasterGeo, { pxPerCell = 10, maxSide = 1024 }: RasterSizeOptions = {}) {
  const spanX = (geo.east - geo.west) * DEG;
  const spanY = mercatorY(geo.north) - mercatorY(geo.south);
  let width = (geo.cols + 2 * geo.pad) * pxPerCell;
  let height = width * (spanY / spanX);
  const scale = Math.min(1, maxSide / Math.max(width, height));
  width = Math.max(2, Math.round(width * scale));
  height = Math.max(2, Math.round(height * scale));
  return { width, height };
}

/** Latitude at the centre of pixel row `y` (0 = top/north), via inverse mercator. */
export function pixelRowToLat(y: number, height: number, geo: RasterGeo): number {
  const top = mercatorY(geo.north);
  const bottom = mercatorY(geo.south);
  return latFromMercatorY(top + ((y + 0.5) / height) * (bottom - top));
}

/** Fractional grid row for pixel row `y`; cell centres sit on integers (row 0 = southmost). */
export const pixelRowToGridRow = (y: number, height: number, geo: RasterGeo): number =>
  (pixelRowToLat(y, height, geo) - geo.minLat) / geo.cellLat - 0.5;

/** Fractional grid column for pixel column `x` (longitude is linear in mercator). */
export const pixelColToGridCol = (x: number, width: number, geo: RasterGeo): number =>
  (geo.west + ((x + 0.5) / width) * (geo.east - geo.west) - geo.minLng) / geo.cellLng - 0.5;

/** 1 for corridor cells, 0 elsewhere; row-major `[row * cols + col]`. */
export function corridorMask(grid: Pick<HeatmapGrid, 'rows' | 'cols'>, cells: readonly [number, number][]) {
  const mask = new Uint8Array(grid.rows * grid.cols);
  for (const [r, c] of cells) {
    if (r >= 0 && r < grid.rows && c >= 0 && c < grid.cols) mask[r * grid.cols + c] = 1;
  }
  return mask;
}

export interface Sample {
  /** Renormalised bilinear value; NaN when no valid neighbour. */
  value: number;
  /** Sum of the bilinear weights of the valid neighbours (0–1). */
  coverage: number;
}

/**
 * Reference bilinear sample at fractional grid position (`row`, `col`), skipping neighbours that
 * are out of the grid, masked out, or non-finite. The raster loop below is an optimised version
 * of exactly this.
 */
export function bilinearSample(
  values: ArrayLike<number>,
  mask: ArrayLike<number> | null,
  rows: number,
  cols: number,
  row: number,
  col: number,
): Sample {
  const r0 = Math.floor(row);
  const c0 = Math.floor(col);
  const fy = row - r0;
  const fx = col - c0;
  let sum = 0;
  let wsum = 0;
  for (let dr = 0; dr <= 1; dr += 1) {
    for (let dc = 0; dc <= 1; dc += 1) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= rows || c < 0 || c >= cols) continue;
      const i = r * cols + c;
      if (mask && !mask[i]) continue;
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      const w = (dr ? fy : 1 - fy) * (dc ? fx : 1 - fx);
      sum += w * v;
      wsum += w;
    }
  }
  return wsum > 1e-9 ? { value: sum / wsum, coverage: wsum } : { value: Number.NaN, coverage: 0 };
}

/**
 * Edge feather: alpha multiplier from coverage. Interior pixels (coverage 1) are untouched; the
 * fade spans one cell across the corridor boundary.
 */
export const featherAlpha = (coverage: number): number => smoothstep(0, 1, coverage);

/** Precomputed pixel → (4 cells, 4 weights) mapping, for pixels that touch the corridor. */
export interface SamplingPlan {
  width: number;
  height: number;
  /** Number of active pixels. */
  count: number;
  /** Pixel index (y * width + x) of each active pixel. */
  pixel: Uint32Array;
  /** 4 cell indices per active pixel (a valid cell index even when its weight is 0). */
  idx: Int32Array;
  /** 4 bilinear weights per active pixel (0 for neighbours outside grid/corridor). */
  weight: Float32Array;
}

export function buildSamplingPlan(geo: RasterGeo, mask: Uint8Array, width: number, height: number): SamplingPlan {
  const { rows, cols } = geo;
  // Separable geometry: per column (c0, fx) and per row (r0, fy).
  const colC0 = new Int32Array(width);
  const colFx = new Float32Array(width);
  for (let x = 0; x < width; x += 1) {
    const c = pixelColToGridCol(x, width, geo);
    colC0[x] = Math.floor(c);
    colFx[x] = c - colC0[x];
  }
  const rowR0 = new Int32Array(height);
  const rowFy = new Float32Array(height);
  for (let y = 0; y < height; y += 1) {
    const r = pixelRowToGridRow(y, height, geo);
    rowR0[y] = Math.floor(r);
    rowFy[y] = r - rowR0[y];
  }

  const maxActive = width * height;
  const pixel = new Uint32Array(maxActive);
  const idx = new Int32Array(maxActive * 4);
  const weight = new Float32Array(maxActive * 4);
  let count = 0;
  const cellIdx = [0, 0, 0, 0];
  const cellW = [0, 0, 0, 0];

  for (let y = 0; y < height; y += 1) {
    const r0 = rowR0[y];
    const fy = rowFy[y];
    for (let x = 0; x < width; x += 1) {
      const c0 = colC0[x];
      const fx = colFx[x];
      let any = -1;
      for (let k = 0; k < 4; k += 1) {
        const r = r0 + (k >> 1);
        const c = c0 + (k & 1);
        const inside = r >= 0 && r < rows && c >= 0 && c < cols && mask[r * cols + c] === 1;
        const w = ((k >> 1) ? fy : 1 - fy) * ((k & 1) ? fx : 1 - fx);
        cellIdx[k] = inside ? r * cols + c : -1;
        cellW[k] = inside ? w : 0;
        if (inside && w > 0) any = cellIdx[k];
      }
      if (any < 0) continue;
      pixel[count] = y * width + x;
      for (let k = 0; k < 4; k += 1) {
        // Point zero-weight slots at a real cell so the hot loop never branches on -1.
        idx[count * 4 + k] = cellIdx[k] >= 0 ? cellIdx[k] : any;
        weight[count * 4 + k] = cellW[k];
      }
      count += 1;
    }
  }
  return {
    width,
    height,
    count,
    pixel: pixel.slice(0, count),
    idx: idx.slice(0, count * 4),
    weight: weight.slice(0, count * 4),
  };
}

/**
 * Separable box blur (running sums, zero padding) of a `width`×`height` field, `passes` times in
 * each direction — two passes approximate a Gaussian of σ ≈ 0.82·radius. `tmp` is scratch space;
 * `acc` (≥ `width` floats) is optional scratch for the vertical pass.
 *
 * Both passes walk memory row by row and keep bounds checks out of the per-pixel loops: the
 * vertical pass carries one running sum per column instead of striding down each column.
 */
export function boxBlur(
  field: Float32Array,
  tmp: Float32Array,
  width: number,
  height: number,
  radius: number,
  passes = 2,
  acc: Float32Array = new Float32Array(width),
): void {
  if (radius <= 0) return;
  const norm = 1 / (2 * radius + 1);
  const rx = Math.min(radius, width);
  const ry = Math.min(radius, height);
  for (let pass = 0; pass < passes; pass += 1) {
    // Horizontal: field → tmp. Window [x - r, x + r]; out-of-range samples count as 0.
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = 0;
      for (let i = 0; i < rx; i += 1) sum += field[row + i];
      let x = 0;
      // Left edge: only add.
      for (; x <= radius && x < width; x += 1) {
        if (x + radius < width) sum += field[row + x + radius];
        tmp[row + x] = sum * norm;
      }
      // Middle: add right, drop left — no branches.
      for (const stop = width - radius; x < stop; x += 1) {
        sum += field[row + x + radius] - field[row + x - radius - 1];
        tmp[row + x] = sum * norm;
      }
      // Right edge: only drop.
      for (; x < width; x += 1) {
        sum -= field[row + x - radius - 1];
        tmp[row + x] = sum * norm;
      }
    }
    // Vertical: tmp → field, one running sum per column.
    acc.fill(0, 0, width);
    for (let i = 0; i < ry; i += 1) {
      const row = i * width;
      for (let x = 0; x < width; x += 1) acc[x] += tmp[row + x];
    }
    for (let y = 0; y < height; y += 1) {
      const addRow = y + radius < height ? (y + radius) * width : -1;
      const subRow = y - radius - 1 >= 0 ? (y - radius - 1) * width : -1;
      const out = y * width;
      if (addRow >= 0 && subRow >= 0) {
        for (let x = 0; x < width; x += 1) {
          const v = acc[x] + tmp[addRow + x] - tmp[subRow + x];
          acc[x] = v;
          field[out + x] = v * norm;
        }
      } else {
        if (addRow >= 0) for (let x = 0; x < width; x += 1) acc[x] += tmp[addRow + x];
        if (subRow >= 0) for (let x = 0; x < width; x += 1) acc[x] -= tmp[subRow + x];
        for (let x = 0; x < width; x += 1) field[out + x] = acc[x] * norm;
      }
    }
  }
}

/** Reusable float buffers for `renderRaster` (one set per raster size). */
export interface RasterScratch {
  weighted: Float32Array;
  coverage: Float32Array;
  tmp: Float32Array;
  acc: Float32Array;
}

export const createRasterScratch = (width: number, height: number): RasterScratch => ({
  weighted: new Float32Array(width * height),
  coverage: new Float32Array(width * height),
  tmp: new Float32Array(width * height),
  acc: new Float32Array(width),
});

/** True on little-endian platforms (all current browsers), where RGBA packs as 0xAABBGGRR. */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * Render one slice (`values[row * cols + col]`, NaN = no data) to straight-alpha RGBA.
 *
 * Stage 1 is the bilinear normalised convolution described above, kept as two fields
 * (value × weight, and weight = coverage). With `blurRadius > 0` both fields then get the same
 * small Gaussian-like blur before dividing, which rounds off the kinks bilinear contours have at
 * cell boundaries (most visible around clamped plateaus such as a No-Travel storm core) without
 * shifting values: a uniform field stays exactly uniform. Coverage drives the feathered edge.
 */
export function renderRaster(
  plan: SamplingPlan,
  values: ArrayLike<number>,
  lut: RampLut,
  out: Uint8ClampedArray = new Uint8ClampedArray(plan.width * plan.height * 4),
  blurRadius = 0,
  scratch: RasterScratch = createRasterScratch(plan.width, plan.height),
): Uint8ClampedArray {
  const { count, pixel, idx, weight, width, height } = plan;
  const { weighted, coverage, tmp, acc } = scratch;
  weighted.fill(0);
  coverage.fill(0);
  for (let p = 0; p < count; p += 1) {
    const b = p * 4;
    // Four bilinear taps; a NaN cell (`v !== v`) drops out and the rest are renormalised.
    const w0 = weight[b];
    const w1 = weight[b + 1];
    const w2 = weight[b + 2];
    const w3 = weight[b + 3];
    const v0 = values[idx[b]];
    const v1 = values[idx[b + 1]];
    const v2 = values[idx[b + 2]];
    const v3 = values[idx[b + 3]];
    let sum = 0;
    let wsum = 0;
    if (w0 !== 0 && v0 === v0) { sum += w0 * v0; wsum += w0; }
    if (w1 !== 0 && v1 === v1) { sum += w1 * v1; wsum += w1; }
    if (w2 !== 0 && v2 === v2) { sum += w2 * v2; wsum += w2; }
    if (w3 !== 0 && v3 === v3) { sum += w3 * v3; wsum += w3; }
    weighted[pixel[p]] = sum;
    coverage[pixel[p]] = wsum;
  }
  if (blurRadius > 0) {
    boxBlur(weighted, tmp, width, height, blurRadius, 2, acc);
    boxBlur(coverage, tmp, width, height, blurRadius, 2, acc);
  }

  const { rgba, size, min, max } = lut;
  const scale = (size - 1) / (max - min);
  const last = size - 1;
  const n = width * height;
  if (LITTLE_ENDIAN && out.byteOffset % 4 === 0) {
    // One 32-bit store per pixel; fully covered pixels copy the LUT entry as is.
    const out32 = new Uint32Array(out.buffer, out.byteOffset, n);
    const lut32 = new Uint32Array(rgba.buffer, rgba.byteOffset, size);
    for (let i = 0; i < n; i += 1) {
      const c = coverage[i];
      if (c <= 1e-4) continue;
      let li = ((weighted[i] / c - min) * scale + 0.5) | 0;
      li = li < 0 ? 0 : li > last ? last : li;
      const px = lut32[li];
      if (c >= 1) {
        out32[i] = px;
      } else {
        // Feather: alpha × smoothstep(0, 1, coverage).
        const a = ((px >>> 24) * c * c * (3 - 2 * c) + 0.5) | 0;
        out32[i] = ((a << 24) | (px & 0xffffff)) >>> 0;
      }
    }
    return out;
  }
  for (let i = 0; i < n; i += 1) {
    const c = coverage[i];
    if (c <= 1e-4) continue;
    let li = ((weighted[i] / c - min) * scale + 0.5) | 0;
    li = li < 0 ? 0 : li > last ? last : li;
    const o = i * 4;
    const l = li * 4;
    const f = c >= 1 ? 1 : c * c * (3 - 2 * c);
    out[o] = rgba[l];
    out[o + 1] = rgba[l + 1];
    out[o + 2] = rgba[l + 2];
    out[o + 3] = rgba[l + 3] * f;
  }
  return out;
}

/**
 * Dense `[hour][row][col]` Float32 grid (NaN where the API sent no cell) for one metric array.
 * Hour-major so a frame reads one contiguous slice.
 */
export function denseHourGrid(
  grid: Pick<HeatmapGrid, 'rows' | 'cols'>,
  cells: readonly [number, number][],
  series: readonly (readonly number[])[],
  hourCount: number,
): Float32Array {
  const rc = grid.rows * grid.cols;
  const dense = new Float32Array(rc * hourCount).fill(Number.NaN);
  for (let i = 0; i < cells.length; i += 1) {
    const [r, c] = cells[i];
    if (r < 0 || r >= grid.rows || c < 0 || c >= grid.cols) continue;
    const cell = r * grid.cols + c;
    const s = series[i];
    if (!s) continue;
    for (let h = 0; h < hourCount; h += 1) {
      const v = s[h];
      dense[h * rc + cell] = v == null ? Number.NaN : v;
    }
  }
  return dense;
}
