"""End-to-end trip analysis with mocked providers (captured Milwaukee → Madison payloads)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from django.conf import settings

from trips.services import analyze, geo
from trips.services.analyze import analyze_trip, storm_clock
from trips.services.domain import ALL_LEVELS, PlaceQuery, RiskLevel, TripRequest
from trips.services.errors import GeocodeNotFound, SameLocation, WeatherUnavailable
from trips.services.recommend import ranking_key

NOW = datetime.now(timezone.utc)


def trip(**overrides) -> TripRequest:
    values = dict(
        origin=PlaceQuery("Milwaukee, WI"),
        destination=PlaceQuery("Madison, WI"),
        departure_time=NOW + timedelta(hours=1),
        load_lb=38_000,
        sample_interval_mi=10,
        apply_hos=True,
        scenario="live",
    )
    values.update(overrides)
    return TripRequest(**values)


def test_happy_path_three_ranked_routes(providers):
    result = analyze_trip(trip())
    assert result.origin.label == "Milwaukee, Wisconsin, United States"
    assert [r.id for r in result.routes] == ["A", "B", "C"]
    assert [r.name for r in result.routes] == ["Route A", "Route B", "Route C"]
    assert result.routes[0].source == "osrm_alternative"
    assert result.warnings == []
    assert result.scenario is None
    assert sum(r.is_recommended for r in result.routes) == 1
    assert sorted(r.rank for r in result.routes) == [1, 2, 3]
    assert result.recommendation.route_id == next(r.id for r in result.routes if r.is_recommended)
    assert providers.calls_to("open-meteo") == 1  # one batched weather request for all routes


def test_checkpoints_every_interval_with_monotonic_etas(providers):
    result = analyze_trip(trip(sample_interval_mi=10))
    departure = result.departure_time_utc
    for route in result.routes:
        cps = route.checkpoints
        miles = [cp.location.mile for cp in cps]
        assert miles[0] == 0.0
        assert miles[-1] == pytest.approx(route.distance_mi)
        # 0, N, 2N, … then the destination; a last mark within 20 % of N of it is dropped.
        assert miles[:-1] == pytest.approx([10.0 * k for k in range(len(miles) - 1)])
        assert 0 < miles[-1] - miles[-2] <= 12.0 + 1e-9
        etas = [cp.location.eta for cp in cps]
        assert etas[0] == departure
        assert all(a <= b for a, b in zip(etas, etas[1:]))
        assert route.arrival_time >= etas[-1]
        for cp in cps:  # forecast hour = hour nearest to the ETA
            assert abs((cp.forecast_time - cp.location.eta).total_seconds()) <= 1800
            assert cp.forecast_time.minute == 0
        first, last = route.display_coordinates[0], route.display_coordinates[-1]
        assert geo.haversine_mi(first, (result.origin.lng, result.origin.lat)) < 2
        assert geo.haversine_mi(last, (result.destination.lng, result.destination.lat)) < 2
        assert len(route.display_coordinates) <= 800


def test_interval_changes_checkpoint_count(providers):
    counts = {
        n: len(analyze_trip(trip(sample_interval_mi=n)).routes[0].checkpoints) for n in (10, 25, 50)
    }
    assert counts[10] > counts[25] > counts[50] >= 2


def test_miles_by_level_add_up_to_route_distance(providers):
    providers.weather_conditions = lambda lat, lng, t: {"wind": 30.0 if lng > -88.6 else 10.0}
    result = analyze_trip(trip(sample_interval_mi=10))
    for route in result.routes:
        total = sum(route.risk_summary.miles(level) for level in ALL_LEVELS)
        assert total == pytest.approx(route.distance_mi, abs=0.2)
        assert route.risk_summary.miles(RiskLevel.MODERATE) > 0


def test_ranking_follows_the_contract_key(providers):
    providers.weather_conditions = lambda lat, lng, t: {"wind": 48.0 if lat > 43.12 else 12.0}
    result = analyze_trip(trip(load_lb=35_000))  # 45–54 mph & > 30,000 lb → No Travel
    by_id = {r.id: r for r in result.routes}
    expected = sorted(by_id, key=lambda rid: ranking_key(by_id[rid], "ABC".index(rid)))
    assert result.recommendation.ranking == expected
    assert by_id[expected[0]].is_recommended
    assert not by_id[expected[0]].risk_summary.has_no_travel


def test_hos_off_means_total_equals_drive_time(providers):
    result = analyze_trip(trip(apply_hos=False))
    for route in result.routes:
        assert route.total_duration_min == pytest.approx(route.drive_duration_min)
        assert route.rest_stops == []


def test_truck_speed_cap_slows_drive_time(providers):
    result = analyze_trip(trip())
    for route in result.routes:
        assert (
            route.drive_duration_min >= route.distance_mi / settings.TRUCK_MAX_SPEED_MPH * 60 - 1e-6
        )


def test_storm_demo_targets_the_fastest_route(providers):
    # Leaving now (the form's default departure) drives into the storm at its peak.
    result = analyze_trip(
        trip(scenario="storm_demo", load_lb=42_000, departure_time=storm_clock(NOW)), now=NOW
    )
    storm = result.scenario
    assert storm is not None and storm.type == "storm_demo"
    fastest = min(result.routes, key=lambda r: r.total_duration_min)
    assert geo.distance_to_polyline_mi(storm.center, fastest.display_coordinates) < 1.0
    assert fastest.departure_time < storm.peak_time < fastest.arrival_time
    assert fastest.risk_summary.max_level >= RiskLevel.SEVERE


def test_one_storm_by_default(providers):
    result = analyze_trip(trip(scenario="storm_demo", departure_time=storm_clock(NOW)), now=NOW)
    assert len(result.storms) == 1 and result.storms[0] == result.scenario
    fastest = min(result.routes, key=lambda r: r.total_duration_min)
    assert result.scenario.route_id == fastest.id


def test_each_storm_goes_on_its_own_route_fastest_first(providers):
    result = analyze_trip(
        trip(
            scenario="storm_demo",
            storm_count=3,
            load_lb=42_000,
            departure_time=storm_clock(NOW),
        ),
        now=NOW,
    )
    by_speed = sorted(result.routes, key=lambda r: r.total_duration_min)
    assert [s.route_id for s in result.storms] == [r.id for r in by_speed]
    assert len({s.center for s in result.storms}) == 3
    for storm, route in zip(result.storms, by_speed, strict=True):
        # On its own route, peaking while a truck leaving now is on the way.
        assert geo.distance_to_polyline_mi(storm.center, route.display_coordinates) < 1.0
        assert route.departure_time < storm.peak_time < route.arrival_time
        assert route.risk_summary.max_level >= RiskLevel.SEVERE
        assert 0 < storm.route_mile < route.distance_mi
    assert result.storms[0].route_mile == pytest.approx(by_speed[0].distance_mi / 2)
    assert "fastest route's midpoint" in result.storms[0].description
    assert f"Route {by_speed[1].id}" in result.storms[1].description


def test_extra_storms_go_on_the_fastest_route_when_it_is_the_only_one(providers, monkeypatch):
    get_routes = analyze.routing.get_routes

    def one_route(origin, destination):
        geometries, warnings = get_routes(origin, destination)
        return geometries[:1], warnings

    monkeypatch.setattr(analyze.routing, "get_routes", one_route)
    result = analyze_trip(
        trip(scenario="storm_demo", storm_count=2, departure_time=storm_clock(NOW)), now=NOW
    )
    (route,) = result.routes
    first, second = result.storms
    assert first.route_id == second.route_id == route.id
    assert first.center != second.center and first.peak_time != second.peak_time
    for storm in result.storms:
        assert geo.distance_to_polyline_mi(storm.center, route.display_coordinates) < 1.0


def test_storm_clock_rounds_now_up_to_the_quarter_hour():
    at = datetime(2026, 12, 9, 10, 7, 30, tzinfo=timezone.utc)
    assert storm_clock(at) == datetime(2026, 12, 9, 10, 15, tzinfo=timezone.utc)
    assert storm_clock(at.replace(minute=15, second=0)) == at.replace(minute=15, second=0)


def test_storm_demo_stays_put_when_the_departure_changes(providers):
    def run(hours_later: float):
        departure = storm_clock(NOW) + timedelta(hours=hours_later)
        return analyze_trip(
            trip(scenario="storm_demo", load_lb=42_000, departure_time=departure), now=NOW
        )

    now, later, tomorrow = run(0), run(3), run(14)
    # Fixed in real time: the same storm whatever the departure.
    assert now.scenario == later.scenario == tomorrow.scenario

    def worst(result):  # the heaviest snow the truck meets on the fastest route
        fastest = min(result.routes, key=lambda r: r.total_duration_min)
        return max(c.weather.snow_in_hr for c in fastest.checkpoints)

    # Leaving later meets less of it, and by the next day it has passed.
    assert worst(now) > worst(later) > worst(tomorrow)
    assert max(r.risk_summary.max_level for r in tomorrow.routes) < RiskLevel.SEVERE


def test_departure_beyond_48h_warns(providers):
    result = analyze_trip(trip(departure_time=NOW + timedelta(days=3)))
    assert any("48 h" in w for w in result.warnings)


def test_all_routes_no_travel_warns(providers):
    providers.weather_conditions = lambda lat, lng, t: {"wind": 60.0}
    result = analyze_trip(trip())
    assert result.recommendation.all_routes_no_travel
    assert any("delaying departure" in w for w in result.warnings)


def test_no_suggestion_when_a_route_is_clear(providers):
    result = analyze_trip(trip())
    assert result.departure_suggestion is None


def test_suggests_the_first_departure_after_severe_weather_passes(providers):
    departure = NOW.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    passes = departure + timedelta(hours=5)
    # 60 mph winds everywhere until `passes`, calm after.
    providers.weather_conditions = lambda lat, lng, t: (
        {"wind": 60.0} if t < passes.timestamp() else {}
    )
    result = analyze_trip(trip(departure_time=departure), now=NOW)
    suggestion = result.departure_suggestion
    assert suggestion is not None and suggestion.departure_time is not None
    # Wind is hourly: the 05:00 reading covers a truck passing up to 05:29.
    assert (
        passes - timedelta(minutes=30)
        <= suggestion.departure_time
        <= passes + timedelta(minutes=30)
    )
    assert suggestion.wait_min == (suggestion.departure_time - departure).total_seconds() / 60
    assert suggestion.departure_time.minute % 15 == 0

    later = analyze_trip(trip(departure_time=suggestion.departure_time), now=NOW)
    clear = next(r for r in later.routes if r.id == suggestion.route_id)
    assert clear.risk_summary.miles(RiskLevel.SEVERE) == 0
    assert clear.risk_summary.miles(RiskLevel.NO_TRAVEL) == 0
    assert later.departure_suggestion is None


def test_says_so_when_no_departure_clears_in_24h(providers):
    providers.weather_conditions = lambda lat, lng, t: {"wind": 60.0}
    suggestion = analyze_trip(trip(), now=NOW).departure_suggestion
    assert suggestion is not None
    assert suggestion.departure_time is None and suggestion.route_id is None
    assert suggestion.searched_hours == 24


def test_storm_demo_suggestion_reproduces_on_rerun(providers):
    timed_for = storm_clock(NOW)
    first = analyze_trip(
        trip(scenario="storm_demo", storm_count=3, load_lb=42_000, departure_time=timed_for),
        now=NOW,
    )
    assert first.storm_timed_for == timed_for
    suggestion = first.departure_suggestion
    assert suggestion is not None and suggestion.departure_time is not None
    assert suggestion.departure_time > timed_for

    # Clicked a while later: the storm clock sent back keeps the same storms.
    rerun = analyze_trip(
        trip(
            scenario="storm_demo",
            storm_count=3,
            load_lb=42_000,
            departure_time=suggestion.departure_time,
            storm_timed_for=timed_for,
        ),
        now=NOW + timedelta(minutes=40),
    )
    assert rerun.storms == first.storms
    clear = next(r for r in rerun.routes if r.id == suggestion.route_id)
    assert clear.risk_summary.miles(RiskLevel.SEVERE) == 0
    assert clear.risk_summary.miles(RiskLevel.NO_TRAVEL) == 0
    assert clear.is_recommended


def test_same_location(providers):
    with pytest.raises(SameLocation):
        analyze_trip(trip(destination=PlaceQuery("Downtown", lat=43.0390, lng=-87.9100)))


def test_unknown_place(providers):
    providers.rsps.get(f"{settings.NOMINATIM_BASE_URL}/search", json=[])
    with pytest.raises(GeocodeNotFound) as excinfo:
        analyze_trip(trip(destination=PlaceQuery("Atlantis")))
    assert "Atlantis" in excinfo.value.message


def test_weather_outage(providers):
    providers.rsps.replace("GET", f"{settings.OPEN_METEO_BASE_URL}/v1/forecast", status=500)
    with pytest.raises(WeatherUnavailable):
        analyze_trip(trip())


@pytest.mark.live
def test_live_denver_salt_lake_city():
    result = analyze_trip(
        trip(
            origin=PlaceQuery("Denver, CO"),
            destination=PlaceQuery("Salt Lake City, UT"),
            sample_interval_mi=25,
        )
    )
    assert len(result.routes) == 3
    assert sum(r.is_recommended for r in result.routes) == 1
