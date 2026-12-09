"""Truck timeline, checkpoint placement, ETAs (with and without HOS) and rest-stop placement."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

import pytest

from trips.services.checkpoints import (
    build_checkpoints,
    locate_rests,
    place_checkpoint_miles,
    truck_timeline,
)
from trips.services.domain import RouteGeometry
from trips.services.geo import METERS_PER_MILE, MI_PER_DEG_LAT
from trips.services.hos import PlannedRest, plan_rests

from .factories import DEPARTURE, geometry, straight_route

TRUCK_MPH = 65.0
H = 3600.0


def _northbound(miles: float, vertices: int, mph: float) -> RouteGeometry:
    """Straight route due north from (-100, 30), so mile m sits at latitude 30 + m / 69.09."""
    return straight_route((-100.0, 30.0), (-100.0, 30.0 + miles / MI_PER_DEG_LAT), vertices, mph)


# --------------------------------------------------------------------------- timeline


def test_timeline_has_one_point_per_vertex_and_uses_provider_speed_below_cap() -> None:
    route = _northbound(100.0, 101, mph=50.0)
    timeline = truck_timeline(route, TRUCK_MPH)
    assert len(timeline) == len(route.coordinates)
    assert (timeline[0].mile, timeline[0].drive_seconds) == (0.0, 0.0)
    assert timeline[-1].mile == pytest.approx(100.0)
    assert timeline[-1].drive_seconds == pytest.approx(100.0 / 50.0 * H)


def test_timeline_caps_truck_speed() -> None:
    route = _northbound(130.0, 14, mph=80.0)  # car speed above the truck cap
    timeline = truck_timeline(route, TRUCK_MPH)
    assert timeline[-1].drive_seconds == pytest.approx(130.0 / TRUCK_MPH * H)


def test_timeline_caps_only_fast_segments() -> None:
    coords = [
        (-100.0, 30.0),
        (-100.0, 30.0 + 65 / MI_PER_DEG_LAT),
        (-100.0, 30.0 + 130 / MI_PER_DEG_LAT),
    ]
    route = geometry(coords, mph=50.0)
    route.segment_duration_s = [0.5 * H, 2.0 * H]  # 130 mph (capped to 1 h), then 32.5 mph
    timeline = truck_timeline(route, TRUCK_MPH)
    assert [p.drive_seconds for p in timeline] == pytest.approx([0.0, 1.0 * H, 3.0 * H])


def test_timeline_falls_back_when_provider_lists_are_short_or_bad() -> None:
    route = _northbound(30.0, 4, mph=30.0)
    route.segment_distance_m = route.segment_distance_m[:1]  # rest from haversine
    route.segment_duration_s = [math.nan, -5.0]  # bad values count as 0; third missing → cap only
    timeline = truck_timeline(route, TRUCK_MPH)
    assert len(timeline) == 4
    assert timeline[-1].mile == pytest.approx(30.0)
    assert timeline[-1].drive_seconds == pytest.approx(30.0 / TRUCK_MPH * H)


def test_timeline_degenerate_inputs() -> None:
    empty = RouteGeometry(
        coordinates=[], segment_distance_m=[], segment_duration_s=[], distance_m=0.0, duration_s=0.0
    )
    assert truck_timeline(empty, TRUCK_MPH) == []
    single = RouteGeometry(
        coordinates=[(-100.0, 30.0)],
        segment_distance_m=[],
        segment_duration_s=[],
        distance_m=0.0,
        duration_s=0.0,
    )
    assert [(p.mile, p.drive_seconds) for p in truck_timeline(single, TRUCK_MPH)] == [(0.0, 0.0)]
    with pytest.raises(ValueError):
        truck_timeline(_northbound(10.0, 3, 50.0), 0.0)


def test_timeline_uses_provider_distance_in_meters() -> None:
    route = _northbound(10.0, 3, mph=50.0)
    route.segment_distance_m = [
        8.0 * METERS_PER_MILE,
        4.0 * METERS_PER_MILE,
    ]  # road longer than crow-flies
    assert truck_timeline(route, TRUCK_MPH)[-1].mile == pytest.approx(12.0)


# --------------------------------------------------------------------------- checkpoint miles


@pytest.mark.parametrize(
    ("total", "interval", "expected"),
    [
        (0.0, 25, [0.0]),
        (10.0, 25, [0.0, 10.0]),
        (25.0, 25, [0.0, 25.0]),
        (30.0, 25, [0.0, 30.0]),  # last mark exactly 20 % of N from the end → dropped
        (31.0, 25, [0.0, 25.0, 31.0]),
        (100.0, 25, [0.0, 25.0, 50.0, 75.0, 100.0]),
        (104.0, 25, [0.0, 25.0, 50.0, 75.0, 104.0]),  # 100 is a 4-mile sliver → dropped
        (106.0, 25, [0.0, 25.0, 50.0, 75.0, 100.0, 106.0]),
        (21.5, 10, [0.0, 10.0, 21.5]),
        (22.5, 10, [0.0, 10.0, 20.0, 22.5]),
        (109.0, 50, [0.0, 50.0, 109.0]),
        (111.0, 50, [0.0, 50.0, 100.0, 111.0]),
    ],
)
def test_place_checkpoint_miles(total: float, interval: int, expected: list[float]) -> None:
    assert place_checkpoint_miles(total, interval) == expected


def test_finer_interval_gives_more_checkpoints() -> None:
    counts = [len(place_checkpoint_miles(521.4, interval)) for interval in (10, 25, 50)]
    assert counts == [53, 22, 12]


def test_invalid_interval_is_rejected() -> None:
    with pytest.raises(ValueError):
        place_checkpoint_miles(100.0, 0)


# --------------------------------------------------------------------------- checkpoints & ETAs


def test_checkpoints_positions_times_and_segments() -> None:
    route = _northbound(100.0, 101, mph=50.0)
    timeline = truck_timeline(route, TRUCK_MPH)
    checkpoints = build_checkpoints(route.coordinates, timeline, 25, DEPARTURE, [])
    assert [c.index for c in checkpoints] == [0, 1, 2, 3, 4]
    assert [c.mile for c in checkpoints] == pytest.approx([0.0, 25.0, 50.0, 75.0, 100.0])
    assert [c.lat for c in checkpoints] == pytest.approx(
        [30.0 + m / MI_PER_DEG_LAT for m in (0, 25, 50, 75, 100)]
    )
    assert all(c.lng == pytest.approx(-100.0) for c in checkpoints)
    assert [c.drive_seconds for c in checkpoints] == pytest.approx(
        [0.0, 0.5 * H, 1.0 * H, 1.5 * H, 2.0 * H]
    )
    assert checkpoints[0].eta == DEPARTURE
    assert [(c.eta - DEPARTURE).total_seconds() for c in checkpoints] == pytest.approx(
        [0, 1800, 3600, 5400, 7200]
    )
    assert [c.segment_start_mi for c in checkpoints] == pytest.approx([0.0, 12.5, 37.5, 62.5, 87.5])
    assert [c.segment_end_mi for c in checkpoints] == pytest.approx([12.5, 37.5, 62.5, 87.5, 100.0])
    assert (checkpoints[0].lng, checkpoints[0].lat) == route.coordinates[0]
    assert (checkpoints[-1].lng, checkpoints[-1].lat) == route.coordinates[-1]
    assert checkpoints[-1].mile == timeline[-1].mile
    assert checkpoints[-1].drive_seconds == timeline[-1].drive_seconds  # exact, not interpolated


def test_checkpoint_etas_include_hos_rests_and_never_decrease() -> None:
    route = _northbound(1000.0, 1001, mph=50.0)  # 20 h of driving
    timeline = truck_timeline(route, TRUCK_MPH)
    rests = plan_rests(timeline[-1].drive_seconds)  # break 8 h, rest 11 h, break 19 h
    checkpoints = build_checkpoints(route.coordinates, timeline, 50, DEPARTURE, rests)
    elapsed_h = {round(c.mile): (c.eta - DEPARTURE).total_seconds() / H for c in checkpoints}
    assert elapsed_h[350] == pytest.approx(7.0)
    assert elapsed_h[400] == pytest.approx(8.0)  # arriving as the break starts
    assert elapsed_h[450] == pytest.approx(9.5)
    assert elapsed_h[600] == pytest.approx(12.0 + 0.5 + 10.0)
    assert elapsed_h[1000] == pytest.approx(20.0 + 0.5 + 10.0 + 0.5)
    etas = [c.eta for c in checkpoints]
    assert etas == sorted(etas)
    assert checkpoints[-1].mile == pytest.approx(1000.0)


def test_etas_are_utc_for_any_departure_zone() -> None:
    route = _northbound(60.0, 7, mph=60.0)
    mountain = DEPARTURE.astimezone(timezone(timedelta(hours=-7)))
    checkpoints = build_checkpoints(
        route.coordinates, truck_timeline(route, TRUCK_MPH), 25, mountain, []
    )
    assert checkpoints[0].eta == DEPARTURE
    assert all(c.eta.utcoffset() == timedelta(0) for c in checkpoints)


def test_build_checkpoints_rejects_bad_input() -> None:
    route = _northbound(60.0, 7, mph=60.0)
    timeline = truck_timeline(route, TRUCK_MPH)
    with pytest.raises(ValueError):
        build_checkpoints(
            route.coordinates, timeline, 25, datetime(2026, 12, 9, 15, 0), []
        )  # naive
    with pytest.raises(ValueError):
        build_checkpoints(route.coordinates, timeline[:-1], 25, DEPARTURE, [])


def test_zero_length_route_has_a_single_checkpoint() -> None:
    single = RouteGeometry(
        coordinates=[(-100.0, 30.0)],
        segment_distance_m=[],
        segment_duration_s=[],
        distance_m=0.0,
        duration_s=0.0,
    )
    checkpoints = build_checkpoints(
        single.coordinates, truck_timeline(single, TRUCK_MPH), 25, DEPARTURE, []
    )
    assert len(checkpoints) == 1
    assert (checkpoints[0].mile, checkpoints[0].eta) == (0.0, DEPARTURE)
    assert (checkpoints[0].segment_start_mi, checkpoints[0].segment_end_mi) == (0.0, 0.0)


# --------------------------------------------------------------------------- rest stops


def test_rest_stops_are_placed_on_the_route_with_wall_clock_windows() -> None:
    route = _northbound(1000.0, 1001, mph=50.0)
    timeline = truck_timeline(route, TRUCK_MPH)
    rests = plan_rests(timeline[-1].drive_seconds)
    stops = locate_rests(route.coordinates, timeline, rests, DEPARTURE)
    assert [s.kind for s in stops] == ["break_30m", "rest_10h", "break_30m"]
    assert [s.mile for s in stops] == pytest.approx([400.0, 550.0, 950.0])
    assert [s.lat for s in stops] == pytest.approx(
        [30.0 + m / MI_PER_DEG_LAT for m in (400, 550, 950)]
    )
    starts_h = [(s.start_time - DEPARTURE).total_seconds() / H for s in stops]
    assert starts_h == pytest.approx([8.0, 11.5, 29.5])
    assert [(s.end_time - s.start_time).total_seconds() / H for s in stops] == pytest.approx(
        [0.5, 10.0, 0.5]
    )
    assert all(s.start_time.utcoffset() == timedelta(0) for s in stops)


def test_checkpoint_after_a_rest_is_reached_after_the_rest_ends() -> None:
    route = _northbound(1000.0, 1001, mph=50.0)
    timeline = truck_timeline(route, TRUCK_MPH)
    rests = plan_rests(timeline[-1].drive_seconds)
    stops = locate_rests(route.coordinates, timeline, rests, DEPARTURE)
    checkpoints = build_checkpoints(route.coordinates, timeline, 50, DEPARTURE, rests)
    for stop in stops:
        after = next(c for c in checkpoints if c.mile > stop.mile + 1e-6)
        assert after.eta >= stop.end_time


def test_rest_stop_edge_cases() -> None:
    route = _northbound(100.0, 11, mph=50.0)
    timeline = truck_timeline(route, TRUCK_MPH)
    assert locate_rests(route.coordinates, timeline, [], DEPARTURE) == []
    beyond = [PlannedRest("rest_10h", 99 * H, 10 * H)]  # planned past the end of driving
    (stop,) = locate_rests(route.coordinates, timeline, beyond, DEPARTURE)
    assert stop.mile == pytest.approx(100.0)
    assert (stop.lng, stop.lat) == route.coordinates[-1]
