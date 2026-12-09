"""OSRM routing: parsing, diversification to 3 routes, acceptance filters, errors, labels."""

from __future__ import annotations

import json
import re

import pytest
import requests
from django.conf import settings

from trips.services import geo, routing
from trips.services.domain import Place
from trips.services.errors import NoRoute, RoutingUnavailable
from trips.services.routing import (
    _Candidate,
    _via_labels,
    loops_at,
    parse_osrm_route,
    spur_length_mi,
    trim_spur,
)
from trips.tests.provider_mocks import (
    arc,
    captured_osrm_callback,
    load_fixture,
    osrm_body,
    osrm_points,
    osrm_route,
    path,
    query,
)

OSRM_RE = re.compile(re.escape(settings.OSRM_BASE_URL) + r"/route/v1/driving/.*")
O_PT, D = (-100.0, 40.0), (-98.0, 40.0)  # ~106 mi due east
ORIGIN, DEST = Place("Origin", O_PT[1], O_PT[0]), Place("Destination", D[1], D[0])

PRIMARY = osrm_route([path(O_PT, D)], refs=("I 80",))
NORTH = osrm_route([path(O_PT, (-99.0, 40.45), D)], refs=("US 6", "I 80"))
SOUTH = osrm_route([path(O_PT, (-99.0, 39.55), D)], refs=("US 40", "I 80"))
NO_ROUTE = (400, {"code": "NoRoute", "message": "Impossible route"})


def _close(a, b, tol=1e-4):
    return abs(a[0] - b[0]) < tol and abs(a[1] - b[1]) < tol


def osrm_router(primary=(PRIMARY,), via=None, first_half=None, second_half=None):
    """Callback dispatching on the request's coordinates: O→D primary, O→V→D via requests,
    O→M / M→D leg-combination halves. Handlers return a body dict or (status, body)."""

    def callback(request):
        pts = osrm_points(request)
        if len(pts) == 3:
            result = via(pts[1]) if via else NO_ROUTE
        elif _close(pts[0], O_PT) and _close(pts[1], D):
            result = osrm_body(*primary)
        elif _close(pts[0], O_PT):
            result = first_half(pts[1]) if first_half else NO_ROUTE
        else:
            result = second_half(pts[0]) if second_half else NO_ROUTE
        status, body = result if isinstance(result, tuple) else (200, result)
        return (status, {}, json.dumps(body))

    return callback


def through_via(speed_mph=60.0):
    return lambda v: osrm_body(
        osrm_route([path(O_PT, v), path(v, D)], speed_mph=speed_mph, refs=("US 6",))
    )


def side(v):
    return 1 if v[1] > O_PT[1] else -1


def osrm_calls(mocked):
    return [c for c in mocked.calls if "/route/v1/driving/" in c.request.url]


# --------------------------------------------------------------------------- parsing


def test_parse_concatenates_leg_annotations_to_n_minus_1_segments():
    v = (-99.0, 40.2)
    leg0, leg1 = path(O_PT, v), path(v, D)
    cand = parse_osrm_route(osrm_route([leg0, leg1]), "osrm_via")
    route = cand.route
    assert len(route.coordinates) == len(leg0) + len(leg1) - 1
    assert (
        len(route.segment_distance_m) == len(route.segment_duration_s) == len(route.coordinates) - 1
    )
    assert cand.junction_index == len(leg0) - 1
    assert route.coordinates[cand.junction_index] == pytest.approx(v, abs=1e-6)
    assert sum(route.segment_distance_m) == pytest.approx(route.distance_m, rel=1e-6)


def test_parse_spreads_turn_penalties_so_segment_times_add_up_to_the_leg():
    body = osrm_route([path(O_PT, D)])
    # OSRM's leg/route durations include turn penalties; per-segment annotations don't.
    body["legs"][0]["duration"] *= 1.02
    body["duration"] = body["legs"][0]["duration"]
    route = parse_osrm_route(body, "osrm_alternative").route
    assert sum(route.segment_duration_s) == pytest.approx(body["duration"], rel=1e-9)


def test_parse_rebuilds_segments_when_annotations_disagree_with_geometry():
    data = osrm_route([path(O_PT, D)])
    data["legs"][0]["annotation"]["distance"].pop()
    route = parse_osrm_route(data, "osrm_alternative").route
    assert (
        len(route.segment_distance_m) == len(route.segment_duration_s) == len(route.coordinates) - 1
    )
    assert sum(route.segment_distance_m) == pytest.approx(data["distance"], rel=1e-6)
    assert sum(route.segment_duration_s) == pytest.approx(data["duration"], rel=1e-6)


def test_parse_real_captured_payloads_are_consistent():
    for body in load_fixture("osrm_milwaukee_madison.json")["responses"].values():
        for data in body["routes"]:
            cand = parse_osrm_route(data, "osrm_alternative")
            r = cand.route
            assert len(r.segment_distance_m) == len(r.coordinates) - 1
            assert sum(r.segment_distance_m) == pytest.approx(r.distance_m, rel=0.002)
            if len(data["legs"]) == 2:
                assert cand.junction_index is not None


# --------------------------------------------------------------------------- happy paths


def test_three_osrm_routes_need_no_extra_calls(mocked):
    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(primary=(PRIMARY, NORTH, SOUTH)))
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert [r.source for r in routes] == ["osrm_alternative"] * 3
    assert warnings == []
    assert len(osrm_calls(mocked)) == 1
    params = query(mocked.calls[0].request)
    assert params == {
        "alternatives": "3",
        "overview": "full",
        "geometries": "polyline6",
        "steps": "true",
        "annotations": "distance,duration",
    }


def test_diversifies_with_via_points_on_both_sides(mocked):
    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(via=through_via()))
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert [r.source for r in routes] == ["osrm_alternative", "osrm_via", "osrm_via"]
    assert warnings == []
    calls = osrm_calls(mocked)
    assert len(calls) == 3
    via_params = query(calls[1].request)
    assert via_params["alternatives"] == "false"
    assert via_params["continue_straight"] == "false"
    assert re.fullmatch(r";\d+,60;", via_params["bearings"])
    # Second via goes to the side with no alternative yet.
    vias = [osrm_points(c.request)[1] for c in calls[1:]]
    assert side(vias[0]) == -side(vias[1])
    # First candidate: the ½-way point offset 10 % of the straight-line distance.
    straight = geo.haversine_mi(O_PT, D)
    halfway = geo.destination_point(
        O_PT, geo.bearing_deg(O_PT, D), straight / 2
    )  # geodesic midpoint
    assert geo.haversine_mi(vias[0], halfway) == pytest.approx(0.10 * straight, rel=0.01)
    for r in routes:
        assert len(r.segment_distance_m) == len(r.coordinates) - 1


def test_rejects_candidates_slower_than_135_percent(mocked):
    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(via=through_via(speed_mph=30)))
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert len(routes) == 1
    assert warnings == ["Only 1 drivable route exists for this trip — showing it."]


def test_rejects_candidates_overlapping_an_accepted_route(mocked):
    def almost_primary(v):
        bend = (v[0], 40.002)  # 0.14 mi off the primary: same road
        return osrm_body(osrm_route([path(O_PT, bend), path(bend, D)]))

    mocked.add_callback(
        "GET", OSRM_RE, callback=osrm_router(primary=(PRIMARY, NORTH), via=almost_primary)
    )
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert len(routes) == 2
    assert warnings == ["Only 2 distinct routes exist for this trip — showing both."]


def test_osrm_alternative_too_similar_to_primary_is_dropped(mocked):
    twin = osrm_route([path(O_PT, (-99.0, 40.003), D)])
    mocked.add_callback(
        "GET", OSRM_RE, callback=osrm_router(primary=(PRIMARY, twin), via=through_via())
    )
    routes, _ = routing.get_routes(ORIGIN, DEST)
    assert [r.source for r in routes] == ["osrm_alternative", "osrm_via", "osrm_via"]


def test_trims_out_and_back_spur_at_via_point(mocked):
    def spur(v):
        junction = (v[0], 40.0 + side(v) * 0.10)  # distinct road ~7 mi off the primary
        legs = [path(O_PT, junction, v), path(v, junction, D)]
        return osrm_body(osrm_route(legs))

    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(via=spur))
    routes, _ = routing.get_routes(ORIGIN, DEST)
    assert [r.source for r in routes] == ["osrm_alternative", "osrm_via", "osrm_via"]
    for r in routes[1:]:
        farthest = max(abs(lat - 40.0) for _, lat in r.coordinates)
        assert farthest == pytest.approx(0.10, abs=0.005)  # the spur beyond the junction is gone
        assert r.distance_m / 1609.344 < 110
        assert len(r.segment_distance_m) == len(r.coordinates) - 1
        assert sum(r.segment_distance_m) == pytest.approx(r.distance_m, rel=1e-6)


def test_rejects_loop_around_via_point(mocked):
    def loop(v):
        bottom = (v[0], 40.0 + side(v) * 0.10)
        radius = 4.0 / (2 * 3.14159)  # a 4-mile circle that starts and ends at `bottom`
        center = (bottom[0], bottom[1] + radius / 69.09)
        leg0 = path(O_PT, bottom) + arc(center, radius, 180, 360)[1:]
        leg1 = arc(center, radius, 0, 180) + path(bottom, D)[1:]
        return osrm_body(osrm_route([leg0, leg1]))

    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(via=loop))
    routes, _ = routing.get_routes(ORIGIN, DEST)
    assert len(routes) == 1


def test_leg_combination_fallback(mocked):
    def first_half(m):
        return osrm_body(osrm_route([path(O_PT, m)]), osrm_route([path(O_PT, (-99.5, 40.25), m)]))

    def second_half(m):
        return osrm_body(osrm_route([path(m, D)]), osrm_route([path(m, (-98.5, 39.75), D)]))

    mocked.add_callback(
        "GET",
        OSRM_RE,
        callback=osrm_router(
            via=lambda v: NO_ROUTE, first_half=first_half, second_half=second_half
        ),
    )
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert [r.source for r in routes] == ["osrm_alternative", "osrm_combined", "osrm_combined"]
    assert warnings == []
    assert len(osrm_calls(mocked)) == routing.MAX_OSRM_CALLS
    for r in routes[1:]:
        assert len(r.segment_distance_m) == len(r.coordinates) - 1
        assert (
            geo.overlap_fraction(r.coordinates, routes[0].coordinates, 0.5) <= routing.MAX_OVERLAP
        )


def test_never_exceeds_call_budget(mocked):
    mocked.add_callback(
        "GET",
        OSRM_RE,
        callback=osrm_router(
            via=through_via(speed_mph=20),
            first_half=lambda m: osrm_body(osrm_route([path(O_PT, m)])),
            second_half=lambda m: osrm_body(osrm_route([path(m, D)])),
        ),
    )
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert len(routes) == 1
    assert len(osrm_calls(mocked)) == routing.MAX_OSRM_CALLS
    assert "Only 1" in warnings[0]


def test_results_are_cached(mocked):
    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(primary=(PRIMARY, NORTH, SOUTH)))
    first = routing.get_routes(ORIGIN, DEST)
    second = routing.get_routes(ORIGIN, DEST)
    assert len(osrm_calls(mocked)) == 1
    assert [r.distance_m for r in first[0]] == [r.distance_m for r in second[0]]


def test_routes_are_ordered_primary_first_then_by_duration(mocked):
    slow_north = osrm_route([path(O_PT, (-99.0, 40.45), D)], speed_mph=55)
    mocked.add_callback("GET", OSRM_RE, callback=osrm_router(primary=(PRIMARY, slow_north, SOUTH)))
    routes, _ = routing.get_routes(ORIGIN, DEST)
    assert routes[1].duration_s <= routes[2].duration_s


def test_real_captured_trip_yields_three_routes(mocked):
    mocked.add_callback("GET", OSRM_RE, callback=captured_osrm_callback())
    fx = load_fixture("osrm_milwaukee_madison.json")
    origin = Place("Milwaukee", fx["origin"][1], fx["origin"][0])
    dest = Place("Madison", fx["destination"][1], fx["destination"][0])
    routes, warnings = routing.get_routes(origin, dest)
    assert len(routes) == 3 and warnings == []
    assert routes[0].source == "osrm_alternative"
    assert all(r.via for r in routes)
    assert len({r.via for r in routes}) == 3
    fastest = min(r.duration_s for r in routes)
    for i, r in enumerate(routes):
        assert r.duration_s <= routing.MAX_DURATION_RATIO * fastest
        for other in routes[:i]:
            assert (
                geo.overlap_fraction(r.coordinates, other.coordinates, 0.5) <= routing.MAX_OVERLAP
            )


# --------------------------------------------------------------------------- errors


def test_no_route_maps_to_no_route(mocked):
    mocked.get(OSRM_RE, status=400, json={"code": "NoRoute", "message": "Impossible route"})
    with pytest.raises(NoRoute):
        routing.get_routes(ORIGIN, DEST)


def test_no_segment_maps_to_no_route(mocked):
    mocked.get(
        OSRM_RE,
        status=400,
        json={"code": "NoSegment", "message": "Could not find a matching segment"},
    )
    with pytest.raises(NoRoute):
        routing.get_routes(ORIGIN, DEST)


def test_ok_with_no_routes_is_no_route(mocked):
    mocked.get(OSRM_RE, json={"code": "Ok", "routes": []})
    with pytest.raises(NoRoute):
        routing.get_routes(ORIGIN, DEST)


def test_other_osrm_codes_are_unavailable(mocked):
    mocked.get(OSRM_RE, status=400, json={"code": "TooBig"})
    with pytest.raises(RoutingUnavailable):
        routing.get_routes(ORIGIN, DEST)


def test_server_error_and_timeout_are_unavailable(mocked):
    mocked.get(OSRM_RE, status=500)
    with pytest.raises(RoutingUnavailable):
        routing.get_routes(ORIGIN, DEST)
    mocked.replace("GET", OSRM_RE, body=requests.exceptions.ConnectTimeout("slow"))
    with pytest.raises(RoutingUnavailable):
        routing.get_routes(ORIGIN, DEST)


def test_malformed_route_payload_is_unavailable(mocked):
    mocked.get(OSRM_RE, json={"code": "Ok", "routes": [{"distance": 1}]})
    with pytest.raises(RoutingUnavailable):
        routing.get_routes(ORIGIN, DEST)


def test_provider_error_while_diversifying_keeps_primary(mocked):
    mocked.add_callback(
        "GET", OSRM_RE, callback=osrm_router(via=lambda v: (500, {"message": "boom"}))
    )
    routes, warnings = routing.get_routes(ORIGIN, DEST)
    assert len(routes) == 1 and warnings
    assert len(osrm_calls(mocked)) == 2  # stopped after the first failure


def test_result_degraded_by_a_provider_error_is_not_cached(mocked):
    mocked.add_callback(
        "GET", OSRM_RE, callback=osrm_router(via=lambda v: (500, {"message": "boom"}))
    )
    _, warnings = routing.get_routes(ORIGIN, DEST)
    assert "busy" in warnings[0]  # not presented as a fact about the road network
    calls = len(osrm_calls(mocked))
    routing.get_routes(ORIGIN, DEST)
    assert len(osrm_calls(mocked)) > calls  # asked again instead of serving the degraded result


def test_very_short_trips_are_not_diversified(mocked):
    near = (O_PT[0] + 0.03, O_PT[1])  # ~1.6 mi
    body = osrm_body(osrm_route([path(O_PT, near)]))
    mocked.get(OSRM_RE, json=body)
    routes, warnings = routing.get_routes(ORIGIN, Place("Near", near[1], near[0]))
    assert len(routes) == 1 and len(osrm_calls(mocked)) == 1
    assert warnings


# --------------------------------------------------------------------------- geometry helpers


def test_spur_length_and_trim():
    junction, tip = (-99.0, 40.1), (-99.0, 40.15)  # 3.45 mi spur
    leg0, leg1 = path(O_PT, junction, tip), path(tip, junction, D)
    cand = parse_osrm_route(osrm_route([leg0, leg1]), "osrm_via")
    spur = spur_length_mi(cand.route.coordinates, cand.junction_index)
    assert spur == pytest.approx(geo.haversine_mi(junction, tip), abs=0.1)

    trimmed = trim_spur(cand)
    assert trimmed.route.distance_m == pytest.approx(
        cand.route.distance_m - 2 * spur * 1609.344, rel=0.01
    )
    assert len(trimmed.route.segment_distance_m) == len(trimmed.route.coordinates) - 1
    assert max(lat for _, lat in trimmed.route.coordinates) == pytest.approx(40.1, abs=0.002)
    assert trimmed.route.coordinates[trimmed.junction_index] == pytest.approx(junction, abs=0.01)


def test_no_spur_on_pass_through_route():
    v = (-99.0, 40.2)
    cand = parse_osrm_route(osrm_route([path(O_PT, v), path(v, D)]), "osrm_via")
    assert spur_length_mi(cand.route.coordinates, cand.junction_index) < routing.MIN_TRIM_MI
    assert trim_spur(cand) is cand
    assert not loops_at(cand.route.coordinates, cand.junction_index)


# --------------------------------------------------------------------------- via labels


def _cand(ref_m=None, name_m=None, distance_m=500_000.0):
    route = routing.RouteGeometry([(0, 0), (1, 1)], [distance_m], [1.0], distance_m, 1.0)
    return _Candidate(route, ref_m or {}, name_m or {})


def test_via_label_uses_top_two_refs_above_5_percent():
    assert _via_labels([_cand({"I 70": 400_000, "US 6": 80_000, "CO 9": 20_000})]) == [
        "I 70 · US 6"
    ]


def test_via_label_falls_back_to_names_then_empty():
    assert _via_labels([_cand(name_m={"Main Street": 400_000})]) == ["Main Street"]
    assert _via_labels([_cand()]) == [""]


def test_duplicate_via_labels_are_disambiguated():
    a = _cand({"I 55": 480_000})
    c = _cand({"I 55": 470_000, "IL 4": 12_000})  # IL 4 < 5 % → same top label as A
    assert _via_labels([a, c]) == ["I 55", "I 55 · IL 4"]


# --------------------------------------------------------------------------- live


@pytest.mark.live
def test_live_chicago_st_louis_three_distinct_routes():
    origin = Place("Chicago", 41.8755616, -87.6244212)
    dest = Place("St. Louis", 38.6280278, -90.1910154)
    routes, _ = routing.get_routes(origin, dest)
    assert len(routes) == 3
    fastest = min(r.duration_s for r in routes)
    for i, r in enumerate(routes):
        assert r.duration_s <= routing.MAX_DURATION_RATIO * fastest
        for other in routes[:i]:
            assert (
                geo.overlap_fraction(r.coordinates, other.coordinates, 0.5) <= routing.MAX_OVERLAP
            )
