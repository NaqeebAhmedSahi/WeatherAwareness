"""Corridor heatmap: grid choice, corridor membership, 49-hour shape, load/storm-aware scores."""

from __future__ import annotations

import math
import time
from datetime import datetime, timedelta, timezone

import pytest
from django.conf import settings

from trips.api.serializers import heatmap_json
from trips.services import geo, heatmap, risk
from trips.services.domain import StormScenario, WeatherSample
from trips.tests.provider_mocks import open_meteo_callback, path, query

FORECAST = f"{settings.OPEN_METEO_BASE_URL}/v1/forecast"
DEPARTURE = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(
    hours=1, minutes=37
)
HOUR0 = DEPARTURE.replace(minute=0)
DIAGONAL = path((-104.99, 39.74), (-108.5, 40.6), (-111.89, 40.76), step_mi=2.0)  # ~380 mi


def build(mocked, routes, load=38_000, storms=(), conditions=None):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback(conditions))
    return heatmap.build_heatmap(routes, DEPARTURE, load, storms)


def nearest_cell(result, point):
    return min(
        range(len(result.cells)),
        key=lambda i: geo.haversine_mi(
            point, tuple(reversed(result.grid.cell_center(*result.cells[i])))
        ),
    )


def test_shape_is_cells_by_49_hours_from_departure_floored(mocked):
    result = build(mocked, [DIAGONAL])
    assert result.start_time == HOUR0
    assert result.times == [HOUR0 + timedelta(hours=k) for k in range(49)]
    n = len(result.cells)
    assert 0 < n <= heatmap.MAX_CELLS
    for matrix in (result.score, result.wind_mph, result.rain_in_hr, result.snow_in_hr):
        assert len(matrix) == n
        assert all(len(row) == 49 for row in matrix)
    params = query(mocked.calls[0].request)
    assert params["start_hour"] == HOUR0.strftime("%Y-%m-%dT%H:%M")
    assert params["end_hour"] == (HOUR0 + timedelta(hours=48)).strftime("%Y-%m-%dT%H:%M")


def test_cells_are_unique_sorted_and_inside_the_grid(mocked):
    result = build(mocked, [DIAGONAL])
    grid = result.grid
    assert result.cells == sorted(set(result.cells))
    assert all(0 <= r < grid.rows and 0 <= c < grid.cols for r, c in result.cells)


def test_only_corridor_cells_are_listed(mocked):
    result = build(mocked, [DIAGONAL])
    radius = heatmap.corridor_radius_mi(geo.cumulative_miles(DIAGONAL)[-1])
    centers = [result.grid.cell_center(r, c) for r, c in result.cells]
    for lat, lng in centers:
        assert geo.distance_to_polyline_mi((lng, lat), DIAGONAL) <= radius + 1.0
    # A diagonal corridor covers well under the whole padded bbox …
    assert len(result.cells) < 0.8 * result.grid.rows * result.grid.cols
    # … and every in-radius cell is present (no holes).
    listed = set(result.cells)
    for r in range(result.grid.rows):
        for c in range(result.grid.cols):
            lat, lng = result.grid.cell_center(r, c)
            if geo.distance_to_polyline_mi((lng, lat), DIAGONAL) < radius - 1.0:
                assert (r, c) in listed


def test_grid_bbox_is_routes_bbox_padded_by_radius_with_square_cells(mocked):
    result = build(mocked, [DIAGONAL])
    grid = result.grid
    min_lng, min_lat, max_lng, max_lat = geo.bounds([DIAGONAL])
    radius = heatmap.corridor_radius_mi(geo.cumulative_miles(DIAGONAL)[-1])
    assert grid.min_lat == pytest.approx(min_lat - radius / geo.MI_PER_DEG_LAT, abs=1e-4)
    assert (
        grid.min_lat + grid.rows * grid.cell_lat_deg >= max_lat + radius / geo.MI_PER_DEG_LAT - 1e-6
    )
    mid_lat = (min_lat + max_lat) / 2
    assert grid.cell_lng_deg == pytest.approx(
        grid.cell_lat_deg / math.cos(math.radians(mid_lat)), abs=1e-4
    )
    assert grid.cell_lat_deg in heatmap.CELL_SIZES_DEG


@pytest.mark.parametrize(("miles", "expected"), [(100, 20.0), (500, 30.0), (2000, 60.0)])
def test_corridor_radius_is_six_percent_clamped(miles, expected):
    assert heatmap.corridor_radius_mi(miles) == pytest.approx(expected)


def test_picks_smallest_cell_size_within_budget_for_long_trips():
    long_route = path((-122.3, 47.6), (-104.99, 39.74), (-87.63, 41.88), step_mi=5.0)  # ~2,000 mi
    grid, cells, radius = heatmap.corridor_grid([long_route])
    assert radius == heatmap.MAX_RADIUS_MI
    assert len(cells) <= heatmap.MAX_CELLS
    i = heatmap.CELL_SIZES_DEG.index(grid.cell_lat_deg)
    if i > 0:  # the next finer size must overflow the budget
        finer = heatmap.CELL_SIZES_DEG[i - 1]
        cos_mid = grid.cell_lat_deg / grid.cell_lng_deg
        finer_grid = type(grid)(
            grid.min_lng,
            grid.min_lat,
            finer,
            finer / cos_mid,
            math.ceil(grid.rows * grid.cell_lat_deg / finer) + 1,
            math.ceil(grid.cols * grid.cell_lng_deg / (finer / cos_mid)) + 1,
        )
        lines = [geo.simplify(long_route, heatmap.SIMPLIFY_TOLERANCE_DEG)]
        assert len(heatmap.corridor_cells(finer_grid, lines, radius)) > heatmap.MAX_CELLS


def test_corridor_selection_is_fast_for_three_long_routes():
    routes = [
        path((-122.3, 47.6), (-104.99, 39.74), (-87.63, 41.88), step_mi=0.3),
        path((-122.3, 47.6), (-112.0, 43.5), (-87.63, 41.88), step_mi=0.3),
        path((-122.3, 47.6), (-100.0, 45.0), (-87.63, 41.88), step_mi=0.3),
    ]
    started = time.perf_counter()
    heatmap.corridor_grid(routes)
    assert time.perf_counter() - started < 1.5


def test_score_integer_part_matches_discrete_level(mocked):
    def varied(lat, lng, t):
        k = (t // 3600) % 6
        return {"wind": 10 + 8 * k + (lat - 39.0) * 3, "rain": 0.05 * k, "snow": 0.4 * (k % 3)}

    result = build(mocked, [DIAGONAL], load=42_000, conditions=varied)
    for i in range(0, len(result.cells), 7):
        for k in range(0, 49, 5):
            sample = WeatherSample(
                wind_mph=result.wind_mph[i][k],
                rain_in_hr=result.rain_in_hr[i][k],
                snow_in_hr=result.snow_in_hr[i][k],
            )
            assert math.floor(result.score[i][k]) == risk.assess(sample, 42_000).level.score


def test_scores_are_load_aware(mocked):
    windy = lambda lat, lng, t: {"wind": 40.0}  # noqa: E731 - High wind; Severe above 40,000 lb
    light = build(mocked, [DIAGONAL], load=38_000, conditions=windy)
    heavy = heatmap.build_heatmap([DIAGONAL], DEPARTURE, 42_000)
    assert all(2 <= s < 3 for s in light.score[0])
    assert all(3 <= s < 4 for s in heavy.score[0])


def test_storm_scenario_overlays_the_forecast(mocked):
    center = (-108.5, 40.6)  # on the route
    peak = HOUR0 + timedelta(hours=10)
    storm = StormScenario(center=center, peak_time=peak, radius_mi=60.0)
    result = build(mocked, [DIAGONAL], storms=[storm])
    nearest = nearest_cell(result, center)
    assert result.score[nearest][10] == 4.0  # No Travel at the peak, right under the storm
    assert result.wind_mph[nearest][10] > 55
    assert result.score[nearest][48] < 1.0  # 38 h later it is long gone
    assert result.score[nearest][0] < 1.0


def test_two_storms_both_show_in_the_heatmap(mocked):
    """Two storms far apart on the route, peaking at different hours: each one turns its own
    area No Travel at its own peak, and the ground between them stays clear."""
    west, east = (-106.5, 40.1), (-111.0, 40.7)  # on DIAGONAL, ~240 mi apart
    first = StormScenario(center=west, peak_time=HOUR0 + timedelta(hours=6), radius_mi=50.0)
    second = StormScenario(center=east, peak_time=HOUR0 + timedelta(hours=14), radius_mi=50.0)
    result = build(mocked, [DIAGONAL], storms=[first, second])
    w, e = nearest_cell(result, west), nearest_cell(result, east)
    middle = nearest_cell(result, (-108.5, 40.6))
    assert result.score[w][6] == 4.0 and result.score[e][14] == 4.0
    assert result.score[w][14] < 1.0 and result.score[e][6] < 1.0  # each fades on its own clock
    assert result.score[middle][6] < 3.0 and result.score[middle][14] < 3.0


def test_overlapping_storms_take_the_strongest_not_the_sum(mocked):
    center = (-108.5, 40.6)
    peak = HOUR0 + timedelta(hours=10)
    storm = StormScenario(center=center, peak_time=peak, radius_mi=60.0)
    once = build(mocked, [DIAGONAL], storms=[storm])
    twice = build(mocked, [DIAGONAL], storms=[storm, storm])
    assert twice.wind_mph == once.wind_mph and twice.snow_in_hr == once.snow_in_hr


def test_results_are_cached(mocked):
    build(mocked, [DIAGONAL])
    before = len(mocked.calls)
    heatmap.build_heatmap([DIAGONAL], DEPARTURE + timedelta(minutes=5), 38_000)  # same hour
    assert len(mocked.calls) == before


def test_serialized_shape_and_rounding(mocked):
    body = heatmap_json(
        build(mocked, [DIAGONAL, path((-104.99, 39.74), (-111.89, 40.76), step_mi=2.0)])
    )
    assert set(body) == {
        "start_time",
        "hour_count",
        "times",
        "grid",
        "cells",
        "score",
        "wind_mph",
        "rain_in_hr",
        "snow_in_hr",
    }
    assert body["hour_count"] == 49 == len(body["times"])
    assert body["start_time"] == body["times"][0] == HOUR0.strftime("%Y-%m-%dT%H:%M:%SZ")
    assert set(body["grid"]) == {
        "min_lng",
        "min_lat",
        "cell_lat_deg",
        "cell_lng_deg",
        "rows",
        "cols",
    }
    assert all(isinstance(c, list) and len(c) == 2 for c in body["cells"])
    assert all(v == round(v, 2) for row in body["score"] for v in row)
    assert all(v == round(v, 1) for row in body["wind_mph"] for v in row)


def test_cache_key_keeps_the_exact_load():
    # The load rules are strict (> 30,000 lb): 30,000.04 lb must not reuse a 30,000 lb grid.
    routes = [[(-100.0, 40.0), (-99.0, 40.0)]]
    start = datetime(2026, 12, 9, 12, tzinfo=timezone.utc)
    assert heatmap._cache_key(routes, start, 30000, []) != heatmap._cache_key(
        routes, start, 30000.04, []
    )


def test_cache_key_covers_every_storm():
    routes = [[(-100.0, 40.0), (-99.0, 40.0)]]
    start = datetime(2026, 12, 9, 12, tzinfo=timezone.utc)
    one = StormScenario(center=(-100.0, 40.0), peak_time=start, radius_mi=50.0)
    two = StormScenario(center=(-99.0, 40.0), peak_time=start, radius_mi=50.0)
    keys = {heatmap._cache_key(routes, start, 38_000, s) for s in ([], [one], [two], [one, two])}
    assert len(keys) == 4
