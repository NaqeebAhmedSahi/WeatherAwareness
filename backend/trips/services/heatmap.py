"""Corridor weather grid for the 0–48 h forecast slider (``POST /api/heatmap/``).

* Corridor radius = clamp(6 % of the longest route, 20, 60) mi around every route.
* Grid = the routes' bounding box padded by the radius, with square-ish cells
  (``cell_lng_deg = cell_lat_deg / cos(mid_lat)``); the finest size from ``CELL_SIZES_DEG``
  that keeps the corridor at ≤ ``MAX_CELLS`` cells is used.
* A cell belongs to the corridor when its centre is within the radius of a route
  (segment-by-segment rasterisation over simplified routes — no full-grid scan).
* Every corridor cell gets 49 hourly values (hour 0 = departure floored to the hour): the
  load-aware continuous risk score (0–4, integer part = discrete level) plus wind/rain/snow,
  with the storm-demo overlay applied when storms are given.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import time
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone

from django.core.cache import cache

from . import geo, risk, weather
from .domain import HeatmapGrid, HeatmapResult, LngLat, StormScenario, WeatherChoice
from .scenario import apply_storm, strongest_intensity

logger = logging.getLogger(__name__)

HOURS_AHEAD = 48
CELL_SIZES_DEG = (0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.75, 1.0)
# Each corridor cell is one Open-Meteo "call" against a 5,000/hour free quota; ~360 keeps a
# typical regional trip at a 0.2–0.25° grid (≈14–17 mi), finer than the visual smoothing needs.
MAX_CELLS = 360
RADIUS_SHARE_OF_ROUTE = 0.06
MIN_RADIUS_MI = 20.0
MAX_RADIUS_MI = 60.0
# Membership is tested against routes simplified to ~1 mi; irrelevant next to a ≥ 20 mi radius.
SIMPLIFY_TOLERANCE_DEG = 0.015
# Skip cell sizes whose estimated corridor (2·r·L + πr² of the longest route) is far over
# budget without rasterising them; the factor leaves room for curvy, self-overlapping routes.
ESTIMATE_SLACK = 1.6
# The storm's time factor exp(-(Δt/σ)²) is < 1e-7 beyond 4σ: skip the overlay there.
STORM_CUTOFF_SIGMAS = 4.0
CACHE_TTL_S = 30 * 60


def build_heatmap(
    routes: Sequence[Sequence[LngLat]],
    departure: datetime,
    load_lb: float,
    storms: Sequence[StormScenario] = (),
    choice: WeatherChoice | None = None,
) -> HeatmapResult:
    start = departure.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    key = _cache_key(routes, start, load_lb, storms, choice)
    cached = cache.get(key)
    if cached is not None:
        logger.info("heatmap: cache hit")
        return cached

    t0 = time.perf_counter()
    times = [start + timedelta(hours=k) for k in range(HOURS_AHEAD + 1)]
    grid, cells, radius = corridor_grid(routes)
    t_grid = time.perf_counter()

    centers = [grid.cell_center(row, col) for row, col in cells]  # (lat, lng)
    series_by_key = weather.fetch_hourly(
        [(lng, lat) for lat, lng in centers], times[0], times[-1], choice
    )
    t_weather = time.perf_counter()

    score, wind, rain, snow = _cell_values(centers, series_by_key, times, load_lb, storms)
    t_done = time.perf_counter()

    logger.info(
        "heatmap: %d corridor cells of %.2f° (grid %d×%d, radius %.0f mi); grid %.0f ms, "
        "weather %.0f ms, scoring %.0f ms, total %.0f ms",
        len(cells),
        grid.cell_lat_deg,
        grid.rows,
        grid.cols,
        radius,
        (t_grid - t0) * 1000,
        (t_weather - t_grid) * 1000,
        (t_done - t_weather) * 1000,
        (t_done - t0) * 1000,
    )
    result = HeatmapResult(
        start_time=start,
        times=times,
        grid=grid,
        cells=cells,
        score=score,
        wind_mph=wind,
        rain_in_hr=rain,
        snow_in_hr=snow,
    )
    cache.set(key, result, CACHE_TTL_S)
    return result


def _cell_values(
    centers: Sequence[tuple[float, float]],
    series_by_key: dict[weather.GridKey, weather.HourlySeries],
    times: Sequence[datetime],
    load_lb: float,
    storms: Sequence[StormScenario],
) -> tuple[list[list[float]], list[list[float]], list[list[float]], list[list[float]]]:
    """Per-cell rows of 49 hourly (score, wind, rain, snow) values (~20k cell-hours).

    Hot loop: the hour → series index mapping is computed once per distinct time axis, raw
    series values are read directly unless the storm overlay applies, and scores are memoised
    on exact (wind, rain, snow) inputs (forecasts repeat values a lot; the result is identical).
    """
    # Per hour, the storms close enough in time to matter (most hours: none).
    storm_hours = [[s for s in storms if _storm_may_reach(s, t)] for t in times]
    indices_by_axis: dict[tuple[int, ...], list[int]] = {}
    scores: dict[tuple[float, float, float], float] = {}
    score, wind, rain, snow = [], [], [], []
    for lat, lng in centers:
        series = weather.series_for(series_by_key, (lng, lat))
        indices = indices_by_axis.get(series.times)
        if indices is None:
            indices = indices_by_axis[series.times] = [series.index_at(t) for t in times]
        row_score, row_wind, row_rain, row_snow = [], [], [], []
        for k, i in enumerate(indices):
            w, r, s = series.wind_mph[i], series.rain_in_hr[i], series.snow_in_hr[i]
            if storm_hours[k]:
                boosted = apply_storm(
                    series.sample(i), strongest_intensity(storm_hours[k], lat, lng, times[k])
                )
                w, r, s = boosted.wind_mph, boosted.rain_in_hr, boosted.snow_in_hr
            # Score the values exactly as reported, like checkpoints do (weather.at_report_precision).
            w = round(w, weather.WIND_DECIMALS)
            r = round(r, weather.PRECIP_DECIMALS)
            s = round(s, weather.PRECIP_DECIMALS)
            value = scores.get((w, r, s))
            if value is None:
                value = scores[(w, r, s)] = risk.continuous_score(w, r, s, load_lb)
            row_score.append(value)
            row_wind.append(w)
            row_rain.append(r)
            row_snow.append(s)
        score.append(row_score)
        wind.append(row_wind)
        rain.append(row_rain)
        snow.append(row_snow)
    return score, wind, rain, snow


def corridor_radius_mi(longest_route_mi: float) -> float:
    return min(max(RADIUS_SHARE_OF_ROUTE * longest_route_mi, MIN_RADIUS_MI), MAX_RADIUS_MI)


def corridor_grid(
    routes: Sequence[Sequence[LngLat]],
) -> tuple[HeatmapGrid, list[tuple[int, int]], float]:
    """Choose the grid and its corridor cells; returns ``(grid, cells, radius_mi)``."""
    longest = max(geo.cumulative_miles(r)[-1] for r in routes)
    radius = corridor_radius_mi(longest)
    min_lng, min_lat, max_lng, max_lat = geo.bounds(routes)
    mid_lat = (min_lat + max_lat) / 2
    cos_mid = max(math.cos(math.radians(mid_lat)), 0.05)
    pad_lat = radius / geo.MI_PER_DEG_LAT
    pad_lng = radius / (geo.MI_PER_DEG_LAT * cos_mid)
    lo_lng, lo_lat = min_lng - pad_lng, min_lat - pad_lat
    hi_lng, hi_lat = max_lng + pad_lng, max_lat + pad_lat
    lines = [geo.simplify(r, SIMPLIFY_TOLERANCE_DEG) for r in routes]
    corridor_area = 2 * radius * longest + math.pi * radius**2

    choice = None
    for i, cell_lat in enumerate(CELL_SIZES_DEG):
        cell_mi = cell_lat * geo.MI_PER_DEG_LAT
        is_last = i == len(CELL_SIZES_DEG) - 1
        if not is_last and corridor_area / cell_mi**2 > ESTIMATE_SLACK * MAX_CELLS:
            continue
        # Grid parameters are rounded to what the API sends, so the cell centres used here
        # are exactly the ones the client computes.
        grid_lng, grid_lat = round(lo_lng, 5), round(lo_lat, 5)
        cell_lng = round(cell_lat / cos_mid, 5)
        grid = HeatmapGrid(
            min_lng=grid_lng,
            min_lat=grid_lat,
            cell_lat_deg=cell_lat,
            cell_lng_deg=cell_lng,
            rows=max(1, math.ceil((hi_lat - grid_lat) / cell_lat)),
            cols=max(1, math.ceil((hi_lng - grid_lng) / cell_lng)),
        )
        cells = corridor_cells(grid, lines, radius)
        choice = (grid, cells)
        if len(cells) <= MAX_CELLS:
            break
    assert choice is not None
    return choice[0], choice[1], radius


def corridor_cells(
    grid: HeatmapGrid, lines: Sequence[Sequence[LngLat]], radius_mi: float
) -> list[tuple[int, int]]:
    """Cells whose centre lies within ``radius_mi`` of any polyline, sorted by (row, col).

    Each segment only visits the cells in its own bbox grown by the radius; distances use a
    local equirectangular projection at the segment's latitude.
    """
    cells: set[tuple[int, int]] = set()
    ky = geo.MI_PER_DEG_LAT
    r2 = radius_mi * radius_mi
    for line in lines:
        points = line if len(line) > 1 else [line[0], line[0]]
        for (alng, alat), (blng, blat) in zip(points, points[1:]):
            kx = ky * max(math.cos(math.radians((alat + blat) / 2)), 0.05)
            dlat, dlng = radius_mi / ky, radius_mi / kx
            row_lo = max(0, _cell_index(min(alat, blat) - dlat, grid.min_lat, grid.cell_lat_deg))
            row_hi = min(
                grid.rows - 1, _cell_index(max(alat, blat) + dlat, grid.min_lat, grid.cell_lat_deg)
            )
            col_lo = max(0, _cell_index(min(alng, blng) - dlng, grid.min_lng, grid.cell_lng_deg))
            col_hi = min(
                grid.cols - 1, _cell_index(max(alng, blng) + dlng, grid.min_lng, grid.cell_lng_deg)
            )
            # Segment in local miles relative to its start point.
            bx, by = (blng - alng) * kx, (blat - alat) * ky
            seg2 = bx * bx + by * by
            for row in range(row_lo, row_hi + 1):
                py = (grid.min_lat + (row + 0.5) * grid.cell_lat_deg - alat) * ky
                for col in range(col_lo, col_hi + 1):
                    if (row, col) in cells:
                        continue
                    px = (grid.min_lng + (col + 0.5) * grid.cell_lng_deg - alng) * kx
                    t = 0.0 if seg2 == 0 else max(0.0, min(1.0, (px * bx + py * by) / seg2))
                    dx, dy = px - t * bx, py - t * by
                    if dx * dx + dy * dy <= r2:
                        cells.add((row, col))
    return sorted(cells)


def _cell_index(value: float, origin: float, size: float) -> int:
    return math.floor((value - origin) / size)


def _storm_may_reach(scenario: StormScenario, when: datetime) -> bool:
    hours = abs((when - scenario.peak_time).total_seconds()) / 3600
    return hours <= STORM_CUTOFF_SIGMAS * scenario.time_sigma_h


def _cache_key(
    routes: Sequence[Sequence[LngLat]],
    start: datetime,
    load_lb: float,
    storms: Sequence[StormScenario],
    choice: WeatherChoice | None = None,
) -> str:
    payload = {
        "weather": weather.cache_scope(choice or WeatherChoice()),
        "routes": [[(round(lng, 4), round(lat, 4)) for lng, lat in r] for r in routes],
        "start": start.isoformat(),
        "load": load_lb,  # exact: the load rules are strict (> 30,000 lb), so no rounding
        "storms": [
            [
                round(s.center[0], 4),
                round(s.center[1], 4),
                s.peak_time.isoformat(),
                round(s.radius_mi, 2),
                s.speed_mph,
                s.bearing_deg,
                s.time_sigma_h,
            ]
            for s in storms
        ],
    }
    digest = hashlib.sha1(json.dumps(payload, separators=(",", ":")).encode()).hexdigest()
    return f"heatmap:v3:{digest}"
