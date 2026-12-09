"""Geometry helpers: distances, polyline codec, interpolation, simplification, overlap."""

from __future__ import annotations

import math
import random
import time

import pytest

from trips.services import geo
from trips.services.domain import LngLat

DENVER: LngLat = (-104.9903, 39.7392)
SALT_LAKE_CITY: LngLat = (-111.8910, 40.7608)


def _encode(coords: list[LngLat], precision: int = 6) -> str:
    """Reference Google polyline encoder (test-only) for round-trip checks."""
    factor = 10**precision
    out: list[str] = []
    prev_lat = prev_lng = 0
    for lng, lat in coords:
        ilat, ilng = round(lat * factor), round(lng * factor)
        for delta in (ilat - prev_lat, ilng - prev_lng):
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                out.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            out.append(chr(value + 63))
        prev_lat, prev_lng = ilat, ilng
    return "".join(out)


def _flat(coords: list[LngLat]) -> list[float]:
    """pytest.approx cannot compare nested tuples; flatten [(lng, lat), …] first."""
    return [value for point in coords for value in point]


def _road(vertices: int, seed: int = 7) -> list[LngLat]:
    """Road-like test route: a heading that drifts randomly but keeps trending east-north-east,
    with ~0.04 mi between vertices (similar to full-resolution routing geometry)."""
    rng = random.Random(seed)
    lng, lat, heading = -110.0, 35.0, 0.3
    coords: list[LngLat] = []
    for _ in range(vertices):
        heading = 0.9 * (heading + rng.gauss(0.0, 0.05)) + 0.1 * 0.3
        lng += 0.0006 * math.cos(heading)
        lat += 0.0006 * math.sin(heading)
        coords.append((lng, lat))
    return coords


def _wavy_route(
    start: LngLat, end: LngLat, vertices: int, amplitude_deg: float, lat_offset: float = 0.0
) -> list[LngLat]:
    return [
        (
            start[0] + (end[0] - start[0]) * i / (vertices - 1),
            start[1]
            + (end[1] - start[1]) * i / (vertices - 1)
            + lat_offset
            + amplitude_deg * math.sin(i / 7),
        )
        for i in range(vertices)
    ]


# --------------------------------------------------------------------------- distances & bearings


def test_haversine_known_city_pair() -> None:
    assert geo.haversine_mi(DENVER, SALT_LAKE_CITY) == pytest.approx(370.6, abs=0.5)
    assert geo.haversine_mi(SALT_LAKE_CITY, DENVER) == pytest.approx(
        geo.haversine_mi(DENVER, SALT_LAKE_CITY)
    )
    assert geo.haversine_mi(DENVER, DENVER) == 0.0


def test_one_degree_of_latitude() -> None:
    assert geo.haversine_mi((0.0, 0.0), (0.0, 1.0)) == pytest.approx(geo.MI_PER_DEG_LAT)
    assert pytest.approx(69.09, abs=0.01) == geo.MI_PER_DEG_LAT


@pytest.mark.parametrize(
    ("bearing", "distance"), [(0.0, 50.0), (70.0, 120.0), (135.0, 10.0), (270.0, 300.0)]
)
def test_destination_point_round_trips_with_bearing_and_distance(
    bearing: float, distance: float
) -> None:
    target = geo.destination_point(DENVER, bearing, distance)
    assert geo.haversine_mi(DENVER, target) == pytest.approx(distance, rel=1e-9)
    assert geo.bearing_deg(DENVER, target) == pytest.approx(bearing, abs=1e-6)


def test_destination_point_negative_distance_goes_backwards() -> None:
    forward = geo.destination_point(DENVER, 70.0, -40.0)
    backward = geo.destination_point(DENVER, 250.0, 40.0)
    assert _flat([forward]) == pytest.approx(_flat([backward]))


def test_cardinal_bearings() -> None:
    assert geo.bearing_deg((0.0, 0.0), (0.0, 1.0)) == pytest.approx(0.0)
    assert geo.bearing_deg((0.0, 0.0), (1.0, 0.0)) == pytest.approx(90.0)
    assert geo.bearing_deg((0.0, 0.0), (0.0, -1.0)) == pytest.approx(180.0)
    assert geo.bearing_deg((0.0, 0.0), (-1.0, 0.0)) == pytest.approx(270.0)
    assert 0.0 <= geo.bearing_deg((0.0, 0.0), (-1e-12, 1.0)) < 360.0


# --------------------------------------------------------------------------- polyline codec


def test_decode_google_reference_polyline() -> None:
    decoded = geo.decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision=5)
    assert _flat(decoded) == pytest.approx(
        _flat([(-120.2, 38.5), (-120.95, 40.7), (-126.453, 43.252)])
    )


def test_decode_round_trip_precision_6() -> None:
    coords = [
        (-104.990351, 39.739154),
        (-105.001234, 39.741122),
        (-111.891047, 40.760779),
        (-111.891047, 40.760779),
    ]
    assert _flat(geo.decode_polyline(_encode(coords))) == pytest.approx(_flat(coords))


def test_decode_empty_and_malformed() -> None:
    assert geo.decode_polyline("") == []
    with pytest.raises(ValueError):
        geo.decode_polyline("_p~iF~ps|U_")


# --------------------------------------------------------------------------- cumulative miles & interpolation


def test_cumulative_miles_handles_degenerate_inputs() -> None:
    assert geo.cumulative_miles([]) == []
    assert geo.cumulative_miles([DENVER]) == [0.0]
    cum = geo.cumulative_miles([(0.0, 0.0), (0.0, 1.0), (0.0, 1.0), (0.0, 2.0)])
    assert cum == pytest.approx(
        [0.0, geo.MI_PER_DEG_LAT, geo.MI_PER_DEG_LAT, 2 * geo.MI_PER_DEG_LAT]
    )


def test_points_at_miles_interpolates_and_clamps() -> None:
    coords = [(0.0, 0.0), (0.0, 1.0), (0.0, 1.0), (1.0, 1.0)]  # includes a zero-length segment
    cum = [0.0, 10.0, 10.0, 20.0]
    points = geo.points_at_miles(coords, cum, [-5.0, 0.0, 5.0, 10.0, 15.0, 20.0, 99.0])
    expected = [(0.0, 0.0), (0.0, 0.0), (0.0, 0.5), (0.0, 1.0), (0.5, 1.0), (1.0, 1.0), (1.0, 1.0)]
    assert _flat(points) == pytest.approx(_flat(expected))


def test_points_at_miles_single_vertex_and_empty_queries() -> None:
    assert geo.points_at_miles([DENVER], [0.0], [0.0, 3.0]) == [DENVER, DENVER]
    assert geo.points_at_miles([], [], []) == []


def test_points_at_miles_rejects_bad_input() -> None:
    with pytest.raises(ValueError):
        geo.points_at_miles([(0.0, 0.0), (1.0, 0.0)], [0.0, 1.0], [0.8, 0.2])
    with pytest.raises(ValueError):
        geo.points_at_miles([(0.0, 0.0), (1.0, 0.0)], [0.0], [0.0])
    with pytest.raises(ValueError):
        geo.points_at_miles([], [], [1.0])


def test_locate_along_returns_segment_and_fraction() -> None:
    assert geo.locate_along([0.0, 10.0, 30.0], [0.0, 5.0, 10.0, 20.0, 30.0]) == [
        (0, 0.0),
        (0, 0.5),
        (1, 0.0),  # exactly on a vertex → that vertex, no interpolation
        (1, 0.5),
        (2, 0.0),
    ]
    assert geo.locate_along([0.0, 10.0, 10.0, 20.0], [10.0, 15.0]) == [
        (1, 0.0),
        (2, 0.5),
    ]  # zero-length span
    assert geo.locate_along([5.0], [0.0, 9.0]) == [(0, 0.0), (0, 0.0)]


# --------------------------------------------------------------------------- simplification


def test_simplify_collapses_a_straight_line_to_its_endpoints() -> None:
    line = [(i * 0.01, i * 0.02) for i in range(101)]
    assert geo.simplify(line, 1e-6) == [line[0], line[-1]]


def test_simplify_drops_wiggles_below_tolerance_and_keeps_corners() -> None:
    step = [(0.0, 0.0), (1.0, 0.01), (2.0, 0.0), (2.0, 1.0), (3.0, 1.01), (4.0, 1.0)]
    assert geo.simplify(step, 0.1) == [(0.0, 0.0), (2.0, 0.0), (2.0, 1.0), (4.0, 1.0)]
    assert geo.simplify(step, 0.001) == step


def test_simplify_zero_tolerance_removes_only_collinear_vertices() -> None:
    coords = [(0.0, 0.0), (1.0, 0.0), (2.0, 0.0), (2.0, 1e-9), (3.0, 0.0)]
    assert geo.simplify(coords, 0.0) == [(0.0, 0.0), (2.0, 0.0), (2.0, 1e-9), (3.0, 0.0)]


def test_simplify_degenerate_inputs() -> None:
    assert geo.simplify([], 0.1) == []
    assert geo.simplify([DENVER], 0.1) == [DENVER]
    assert geo.simplify([DENVER, SALT_LAKE_CITY], 0.1) == [DENVER, SALT_LAKE_CITY]
    loop = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 0.0)]  # first == last: zero-length chord
    assert geo.simplify(loop, 0.1) == loop
    assert geo.simplify([(0.0, 0.0)] * 5, 0.1) == [(0.0, 0.0), (0.0, 0.0)]


def test_simplify_keeps_hairpin_beyond_chord_end() -> None:
    hairpin = [(0.0, 0.0), (2.0, 0.0), (1.0, 0.0)]  # apex projects past the chord's end
    assert geo.simplify(hairpin, 0.5) == hairpin


def test_simplify_handles_a_30k_vertex_route() -> None:
    coords = _road(30_000)
    started = time.perf_counter()
    simplified = geo.simplify(coords, 0.0001)
    assert time.perf_counter() - started < 2.0
    assert simplified[0] == coords[0] and simplified[-1] == coords[-1]
    assert 2 < len(simplified) < len(coords) / 3


def _smallest_tolerance_by_bisection(coords: list[LngLat], max_points: int) -> float:
    low, high = 0.0, 10.0
    for _ in range(80):
        mid = (low + high) / 2
        if len(geo.simplify(coords, mid)) <= max_points:
            high = mid
        else:
            low = mid
    return high


@pytest.mark.parametrize("max_points", [2, 3, 17, 120])
def test_simplify_to_max_points_agrees_with_bisected_tolerance(max_points: int) -> None:
    coords = _road(600, seed=3)
    result = geo.simplify_to_max_points(coords, max_points)
    strict = geo.simplify(coords, _smallest_tolerance_by_bisection(coords, max_points))
    assert result[0] == coords[0] and result[-1] == coords[-1]
    assert len(result) <= max_points
    assert set(strict) <= set(result)  # every vertex above the cut-off tolerance is kept …
    assert result == strict or len(result) == max_points  # … and ties only fill the budget
    assert [c for c in coords if c in set(result)] == result  # original order preserved


def test_simplify_to_max_points_short_input_is_untouched() -> None:
    coords = [(0.0, 0.0), (1.0, 1.0), (2.0, 0.0)]
    assert geo.simplify_to_max_points(coords, 800) == coords
    with pytest.raises(ValueError):
        geo.simplify_to_max_points(coords, 1)


def test_simplify_to_max_points_on_a_30k_vertex_route() -> None:
    coords = _road(30_000)
    started = time.perf_counter()
    result = geo.simplify_to_max_points(coords, 800)
    assert time.perf_counter() - started < 2.0
    assert len(result) == 800
    assert result[0] == coords[0] and result[-1] == coords[-1]
    assert max(geo.distance_to_polyline_mi(point, result) for point in coords[::300]) < 0.1


def test_simplify_to_max_points_fills_budget_when_splits_tie() -> None:
    # A regular zig-zag: Douglas–Peucker caps every child split at its parent's distance, so
    # hundreds of vertices tie; a strict tolerance cut would keep only the two endpoints.
    zigzag = [(i * 0.001, 0.0005 * (i % 2)) for i in range(400)]
    result = geo.simplify_to_max_points(zigzag, 50)
    assert len(result) == 50
    assert result[0] == zigzag[0] and result[-1] == zigzag[-1]


# --------------------------------------------------------------------------- bounds & distance to polyline


def test_bounds_over_several_routes() -> None:
    assert geo.bounds([[(-105.0, 39.5), (-104.7, 41.4)], [(-112.1, 40.0)]]) == (
        -112.1,
        39.5,
        -104.7,
        41.4,
    )
    with pytest.raises(ValueError):
        geo.bounds([[], []])


def test_distance_to_polyline() -> None:
    line = [(-1.0, 0.0), (1.0, 0.0)]
    assert geo.distance_to_polyline_mi((0.0, 0.0), line) == pytest.approx(0.0, abs=1e-9)
    assert geo.distance_to_polyline_mi((0.0, 0.5), line) == pytest.approx(
        0.5 * geo.MI_PER_DEG_LAT, rel=1e-6
    )
    # beyond the end, the nearest point is the endpoint
    assert geo.distance_to_polyline_mi((2.0, 0.0), line) == pytest.approx(
        geo.MI_PER_DEG_LAT, rel=1e-3
    )


def test_distance_to_polyline_degenerate_inputs() -> None:
    assert geo.distance_to_polyline_mi(DENVER, []) == math.inf
    assert geo.distance_to_polyline_mi((0.0, 0.0), [(0.0, 1.0)]) == pytest.approx(
        geo.MI_PER_DEG_LAT
    )
    assert geo.distance_to_polyline_mi((0.0, 0.0), [(0.0, 1.0), (0.0, 1.0)]) == pytest.approx(
        geo.MI_PER_DEG_LAT
    )


# --------------------------------------------------------------------------- overlap


def test_overlap_identical_and_disjoint_routes() -> None:
    route = _wavy_route((-105.0, 39.0), (-104.0, 39.5), 200, amplitude_deg=0.01)
    assert geo.overlap_fraction(route, route) == pytest.approx(1.0)
    parallel = [(lng, lat + 10 / geo.MI_PER_DEG_LAT) for lng, lat in route]  # 10 mi north
    assert geo.overlap_fraction(parallel, route) == 0.0


def test_overlap_half_shared_route() -> None:
    shared = [(-105.0 + i * 0.01, 39.0) for i in range(101)]  # 1° of longitude east
    branch = [(-104.0, 39.0 + i * 0.01) for i in range(1, 78)]  # turns north for ~ the same length
    reference = shared + [(-104.0 + i * 0.01, 39.0) for i in range(1, 78)]  # keeps going east
    fraction = geo.overlap_fraction(shared + branch, reference, sample_every_mi=0.25)
    assert fraction == pytest.approx(0.5, abs=0.03)


def test_overlap_respects_threshold() -> None:
    reference = [(-105.0, 39.0), (-104.0, 39.0)]
    offset = 0.4 / geo.MI_PER_DEG_LAT  # 0.4 mi north
    candidate = [(-105.0, 39.0 + offset), (-104.0, 39.0 + offset)]
    assert geo.overlap_fraction(candidate, reference, threshold_mi=0.5) == pytest.approx(1.0)
    assert geo.overlap_fraction(candidate, reference, threshold_mi=0.3) == 0.0


def test_overlap_with_long_sparse_reference_segments() -> None:
    reference = [(-110.0, 35.0), (-92.0, 40.0)]  # one ~1,000-mile segment
    candidate = geo.points_at_miles(
        reference, geo.cumulative_miles(reference), [100.0, 400.0, 900.0]
    )
    assert geo.overlap_fraction(candidate, reference) == pytest.approx(1.0)


def test_overlap_degenerate_inputs() -> None:
    assert geo.overlap_fraction([], [(0.0, 0.0)]) == 0.0
    assert geo.overlap_fraction([(0.0, 0.0)], []) == 0.0
    assert geo.overlap_fraction([(0.0, 0.0)], [(0.0, 0.0)]) == 1.0
    assert geo.overlap_fraction([(0.0, 0.0), (0.0, 0.0)], [(5.0, 5.0)]) == 0.0
    with pytest.raises(ValueError):
        geo.overlap_fraction([(0.0, 0.0)], [(0.0, 0.0)], threshold_mi=0.0)


def test_overlap_is_fast_for_two_long_routes() -> None:
    reference = _wavy_route((-110.0, 35.0), (-92.0, 40.0), 10_000, amplitude_deg=0.002)
    candidate = _wavy_route(
        (-110.0, 35.0), (-92.0, 40.0), 10_000, amplitude_deg=0.002, lat_offset=0.001
    )
    assert geo.cumulative_miles(reference)[-1] > 1000
    started = time.perf_counter()
    fraction = geo.overlap_fraction(candidate, reference)
    elapsed = time.perf_counter() - started
    assert fraction == pytest.approx(1.0)
    assert elapsed < 0.5
