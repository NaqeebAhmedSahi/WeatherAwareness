"""HTTP API: validation rules, contract shape (README.md "API reference"), error codes."""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone

import pytest
from django.conf import settings

from trips.api import views
from trips.api.serializers import AnalyzeRequestSerializer, HeatmapRequestSerializer, iso_utc

NOW = datetime.now(timezone.utc)
TS = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
LEVELS = {"low", "moderate", "high", "severe", "no_travel"}


def analyze_payload(**overrides):
    payload = {
        "origin": {"label": "Milwaukee, WI", "lat": None, "lng": None},
        "destination": {"label": "Madison, WI", "lat": None, "lng": None},
        "departure_time": iso_utc(NOW + timedelta(hours=1)),
        "load_lb": 38000,
        "sample_interval_mi": 25,
        "apply_hos": True,
        "scenario": "live",
    }
    payload.update(overrides)
    return payload


def post(client, url, payload):
    return client.post(url, data=json.dumps(payload), content_type="application/json")


def error_of(response):
    body = response.json()
    assert set(body) == {"error"}
    assert set(body["error"]) == {"code", "message", "fields"}
    return body["error"]


# =========================================================================== contract schema

NUM = (int, float)


class Nullable:
    def __init__(self, spec):
        self.spec = spec


class Enum:
    def __init__(self, *values):
        self.values = set(values)


class ListOf:
    def __init__(self, spec, length=None):
        self.spec, self.length = spec, length


def check(value, spec, where="$"):
    """Assert ``value`` matches ``spec`` exactly (dicts: same keys, no extras)."""
    if isinstance(spec, Nullable):
        if value is not None:
            check(value, spec.spec, where)
    elif isinstance(spec, Enum):
        assert value in spec.values, f"{where}: {value!r} not in {spec.values}"
    elif isinstance(spec, ListOf):
        assert isinstance(value, list), f"{where}: expected list"
        if spec.length is not None:
            assert len(value) == spec.length, f"{where}: expected {spec.length} items"
        for i, item in enumerate(value):
            check(item, spec.spec, f"{where}[{i}]")
    elif isinstance(spec, dict):
        assert isinstance(value, dict), f"{where}: expected object"
        assert set(value) == set(spec), f"{where}: keys {sorted(value)} != {sorted(spec)}"
        for key, sub in spec.items():
            check(value[key], sub, f"{where}.{key}")
    elif spec == "ts":
        assert isinstance(value, str) and TS.match(value), (
            f"{where}: {value!r} is not ISO-8601 UTC Z"
        )
    else:
        assert isinstance(value, spec) and not (isinstance(value, bool) and spec is NUM), (
            f"{where}: {value!r}"
        )


PLACE = {"label": str, "lat": NUM, "lng": NUM}
LNGLAT = ListOf(NUM, length=2)
RISK = {
    "level": Enum(*LEVELS),
    "score": Enum(0, 1, 2, 3, 4),
    "wind_level": Enum(*LEVELS),
    "rain_level": Enum(*LEVELS),
    "snow_level": Enum(*LEVELS),
    "wind_level_with_load": Enum(*LEVELS),
    "load_rule": Nullable(
        Enum("wind_55_plus_any_load", "wind_45_54_over_30k_no_travel", "wind_35_44_over_40k_severe")
    ),
    "drivers": ListOf(str),
}
CHECKPOINT = {
    "index": int,
    "mile": NUM,
    "lat": NUM,
    "lng": NUM,
    "eta": "ts",
    "forecast_time": "ts",
    "segment_start_mi": NUM,
    "segment_end_mi": NUM,
    "weather": {
        "wind_mph": NUM,
        "gust_mph": Nullable(NUM),
        "rain_in_hr": NUM,
        "snow_in_hr": NUM,
        "temperature_f": Nullable(NUM),
        "weather_code": Nullable(int),
        "summary": str,
    },
    "risk": RISK,
}
ROUTE = {
    "id": Enum("A", "B", "C"),
    "name": str,
    "via": str,
    "is_recommended": bool,
    "rank": int,
    "distance_mi": NUM,
    "drive_duration_min": NUM,
    "total_duration_min": NUM,
    "departure_time": "ts",
    "arrival_time": "ts",
    "geometry": {"type": Enum("LineString"), "coordinates": ListOf(LNGLAT)},
    "checkpoints": ListOf(CHECKPOINT),
    "risk_summary": {
        "miles_by_level": {level: NUM for level in LEVELS},
        "average_risk": NUM,
        "max_level": Enum(*LEVELS),
        "checkpoint_count": int,
        "has_no_travel": bool,
    },
    "rest_stops": ListOf(
        {
            "kind": Enum("break_30m", "rest_10h"),
            "mile": NUM,
            "lat": NUM,
            "lng": NUM,
            "start_time": "ts",
            "end_time": "ts",
        }
    ),
    "source": Enum("osrm_alternative", "osrm_via", "osrm_combined"),
}
SCENARIO = {
    "type": Enum("storm_demo"),
    "center": LNGLAT,
    "peak_time": "ts",
    "radius_mi": NUM,
    "speed_mph": NUM,
    "bearing_deg": NUM,
    "time_sigma_h": NUM,
    "description": str,
    "route_id": Nullable(Enum("A", "B", "C")),
    "route_mile": Nullable(NUM),
}
ANALYZE = {
    "trip": {
        "origin": PLACE,
        "destination": PLACE,
        "departure_time": "ts",
        "load_lb": NUM,
        "sample_interval_mi": Enum(10, 25, 50),
        "apply_hos": bool,
        "scenario": Enum("live", "storm_demo"),
        "storm_count": Enum(1, 2, 3),
        "weather_provider": Enum(
            "auto",
            "open-meteo",
            "met-norway",
            "weatherapi",
            "pirate-weather",
            "visual-crossing",
            "openweathermap",
        ),
        "storm_timed_for": Nullable("ts"),
    },
    "routes": ListOf(ROUTE),
    "recommendation": {
        "route_id": Enum("A", "B", "C"),
        "ranking": ListOf(Enum("A", "B", "C")),
        "headline": str,
        "reasons": ListOf(str),
        "all_routes_no_travel": bool,
        "criteria": ListOf(str),
    },
    "departure_suggestion": Nullable(
        {
            "departure_time": Nullable("ts"),
            "wait_min": Nullable(int),
            "route_id": Nullable(Enum("A", "B", "C")),
            "high_miles": Nullable(NUM),
            "searched_hours": int,
        }
    ),
    "warnings": ListOf(str),
    "bounds": ListOf(NUM, length=4),
    "scenario": Nullable(SCENARIO),
    "storms": ListOf(SCENARIO),
    "sources": {"routing": str, "geocoding": str, "weather": str},
    "generated_at": "ts",
}
HEATMAP = {
    "start_time": "ts",
    "hour_count": int,
    "times": ListOf("ts"),
    "grid": {
        "min_lng": NUM,
        "min_lat": NUM,
        "cell_lat_deg": NUM,
        "cell_lng_deg": NUM,
        "rows": int,
        "cols": int,
    },
    "cells": ListOf(ListOf(int, length=2)),
    "score": ListOf(ListOf(NUM, length=49)),
    "wind_mph": ListOf(ListOf(NUM, length=49)),
    "rain_in_hr": ListOf(ListOf(NUM, length=49)),
    "snow_in_hr": ListOf(ListOf(NUM, length=49)),
}


# =========================================================================== health & geocode


def test_health(client):
    response = client.get("/api/health/")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok" and body["version"] == "1.0.0"
    assert TS.match(body["time"])


def test_health_answers_probes_from_unlisted_hosts(client):
    # Container/platform probes use an IP or internal name that isn't in ALLOWED_HOSTS.
    response = client.get("/api/health/", HTTP_HOST="10.0.0.7:8000")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    # …but every other endpoint still enforces ALLOWED_HOSTS.
    assert client.get("/api/geocode/?q=x", HTTP_HOST="10.0.0.7:8000").status_code == 400


def test_geocode_returns_rounded_places(client, providers):
    response = client.get("/api/geocode/", {"q": "Milwaukee, WI", "limit": 3})
    assert response.status_code == 200
    results = response.json()["results"]
    assert results[0] == {
        "label": "Milwaukee, Wisconsin, United States",
        "lat": 43.03865,
        "lng": -87.90908,
    }
    assert len(results) <= 3


def test_geocode_short_query_is_empty_without_provider_call(client, providers):
    response = client.get("/api/geocode/", {"q": "M"})
    assert response.json() == {"results": []}
    assert providers.calls_to("photon") == 0


@pytest.mark.parametrize("limit", ["0", "11", "abc"])
def test_geocode_limit_validation(client, providers, limit):
    response = client.get("/api/geocode/", {"q": "Milwaukee", "limit": limit})
    assert response.status_code == 400
    error = error_of(response)
    assert error["code"] == "validation_error" and "limit" in error["fields"]


def test_geocode_provider_outage(client, mocked):
    mocked.get(f"{settings.PHOTON_BASE_URL}/api/", status=500)
    nominatim = mocked.get(f"{settings.NOMINATIM_BASE_URL}/search", status=500)
    response = client.get("/api/geocode/", {"q": "Milwaukee"})
    assert response.status_code == 502
    assert error_of(response)["code"] == "geocoding_unavailable"
    assert nominatim.call_count == 0  # autocomplete never falls back to Nominatim


# =========================================================================== analyze validation


def _with(path, value):
    def mutate(payload):
        target = payload
        keys = path.split(".")
        for key in keys[:-1]:
            target = target[key]
        if value is _DELETE:
            del target[keys[-1]]
        else:
            target[keys[-1]] = value(payload) if callable(value) else value
        return payload

    return mutate


_DELETE = object()

ANALYZE_INVALID = [
    ("origin.label", _DELETE),
    ("origin.label", ""),
    ("origin.label", "   "),
    ("destination.label", "x" * 201),
    ("origin.lat", 91),
    ("destination.lng", -181),
    ("origin.lat", "north"),
    ("departure_time", _DELETE),
    ("departure_time", "2026-12-09T15:00:00"),  # no offset
    ("departure_time", "next tuesday"),
    ("departure_time", lambda p: iso_utc(NOW - timedelta(hours=2, minutes=5))),
    ("departure_time", lambda p: iso_utc(NOW + timedelta(days=7, minutes=5))),
    ("load_lb", 0),
    ("load_lb", 200_001),
    ("load_lb", "nan"),
    ("load_lb", True),
    ("load_lb", _DELETE),
    ("sample_interval_mi", 30),
    ("sample_interval_mi", _DELETE),
    ("apply_hos", "maybe"),
    ("scenario", "hurricane"),
    ("storm_count", 0),
    ("storm_count", 4),
    ("storm_count", "many"),
    ("storm_timed_for", "soon"),
    ("storm_timed_for", lambda p: iso_utc(NOW - timedelta(days=2, minutes=5))),
    ("storm_timed_for", lambda p: iso_utc(NOW + timedelta(hours=1, minutes=5))),
]


@pytest.mark.parametrize(
    ("field", "value"), ANALYZE_INVALID, ids=[f"{f}={v!r}"[:60] for f, v in ANALYZE_INVALID]
)
def test_analyze_validation_rules(client, mocked, field, value):
    response = post(client, "/api/analyze/", _with(field, value)(analyze_payload()))
    assert response.status_code == 400
    error = error_of(response)
    assert error["code"] == "validation_error"
    assert field in error["fields"], error
    assert error["message"]
    assert len(mocked.calls) == 0  # nothing reaches the providers


def test_analyze_boundaries_and_defaults_are_accepted():
    payload = analyze_payload(
        load_lb=1, departure_time=iso_utc(NOW - timedelta(hours=1, minutes=55))
    )
    del payload["apply_hos"], payload["scenario"]
    serializer = AnalyzeRequestSerializer(data=payload)
    assert serializer.is_valid(), serializer.errors
    req = serializer.to_trip_request()
    assert req.apply_hos is True and req.scenario == "live" and req.storm_count == 1
    for load in (200_000, "38000"):
        assert AnalyzeRequestSerializer(data=analyze_payload(load_lb=load)).is_valid()
    late = analyze_payload(departure_time=(NOW + timedelta(days=6, hours=23)).isoformat())
    assert AnalyzeRequestSerializer(data=late).is_valid()


def test_analyze_departure_offset_is_converted_to_utc():
    local = (
        (NOW + timedelta(hours=3)).astimezone(timezone(timedelta(hours=-7))).replace(microsecond=0)
    )
    serializer = AnalyzeRequestSerializer(data=analyze_payload(departure_time=local.isoformat()))
    assert serializer.is_valid(), serializer.errors
    assert serializer.to_trip_request().departure_time == local.astimezone(timezone.utc)


def test_coordinates_only_count_as_a_pair():
    payload = analyze_payload(origin={"label": "Somewhere", "lat": 43.0, "lng": None})
    serializer = AnalyzeRequestSerializer(data=payload)
    assert serializer.is_valid()
    assert serializer.to_trip_request().origin.lat is None


def test_malformed_json_is_a_validation_error(client):
    response = client.post("/api/analyze/", data="{not json", content_type="application/json")
    assert response.status_code == 400
    assert error_of(response)["code"] == "validation_error"


# =========================================================================== analyze happy path


def test_analyze_contract_shape_and_invariants(client, providers):
    response = post(client, "/api/analyze/", analyze_payload(sample_interval_mi=10))
    assert response.status_code == 200, response.content
    body = response.json()
    check(body, ANALYZE)

    routes = body["routes"]
    assert [r["id"] for r in routes] == ["A", "B", "C"][: len(routes)]
    assert 1 <= len(routes) <= 3
    assert sum(r["is_recommended"] for r in routes) == 1
    assert sorted(r["rank"] for r in routes) == list(range(1, len(routes) + 1))
    rec = body["recommendation"]
    assert rec["route_id"] == next(r["id"] for r in routes if r["is_recommended"])
    assert rec["ranking"][0] == rec["route_id"]
    assert [next(r for r in routes if r["id"] == rid)["rank"] for rid in rec["ranking"]] == list(
        range(1, len(routes) + 1)
    )
    assert rec["criteria"] == [
        "no_travel_miles",
        "severe_miles",
        "high_miles",
        "average_risk",
        "total_duration_min",
    ]

    # Ranking is consistent with the contract's lexicographic key.
    def key(r):
        m = r["risk_summary"]["miles_by_level"]
        return (
            m["no_travel"],
            m["severe"],
            m["high"],
            r["risk_summary"]["average_risk"],
            r["total_duration_min"],
            r["id"],
        )

    assert [r["id"] for r in sorted(routes, key=key)] == rec["ranking"]

    min_lng, min_lat, max_lng, max_lat = body["bounds"]
    for r in routes:
        assert sum(r["risk_summary"]["miles_by_level"].values()) == pytest.approx(
            r["distance_mi"], abs=0.2
        )
        assert r["risk_summary"]["checkpoint_count"] == len(r["checkpoints"])
        etas = [cp["eta"] for cp in r["checkpoints"]]
        assert etas == sorted(etas)
        assert etas[0] == r["departure_time"] == body["trip"]["departure_time"]
        assert r["checkpoints"][0]["mile"] == 0.0
        assert r["checkpoints"][-1]["mile"] == r["distance_mi"]
        assert [cp["index"] for cp in r["checkpoints"]] == list(range(len(r["checkpoints"])))
        assert r["total_duration_min"] >= r["drive_duration_min"]
        assert len(r["geometry"]["coordinates"]) <= 800
        for lng, lat in r["geometry"]["coordinates"]:
            assert min_lng <= lng <= max_lng and min_lat <= lat <= max_lat
        for cp in r["checkpoints"]:
            assert cp["risk"]["score"] == ["low", "moderate", "high", "severe", "no_travel"].index(
                cp["risk"]["level"]
            )

    assert body["trip"]["origin"]["label"] == "Milwaukee, Wisconsin, United States"
    assert body["trip"]["load_lb"] == 38000 and isinstance(body["trip"]["load_lb"], int)
    assert body["scenario"] is None and body["storms"] == []
    assert body["sources"] == {
        "routing": "OSRM",
        "geocoding": "Photon (OpenStreetMap)",
        "weather": "Open-Meteo",
    }


def test_storm_demo_then_heatmap_round_trip(client, providers):
    analyze = post(
        client, "/api/analyze/", analyze_payload(scenario="storm_demo", load_lb=42000)
    ).json()
    check(analyze["scenario"], SCENARIO)
    assert analyze["trip"]["scenario"] == "storm_demo"
    assert analyze["storms"] == [analyze["scenario"]]  # one storm by default

    request = {
        "routes": [r["geometry"]["coordinates"] for r in analyze["routes"]],
        "departure_time": analyze["trip"]["departure_time"],
        "load_lb": 42000,
        "scenario": analyze["scenario"],
    }
    response = post(client, "/api/heatmap/", request)
    assert response.status_code == 200, response.content
    body = response.json()
    check(body, HEATMAP)
    assert body["hour_count"] == 49 == len(body["times"])
    n = len(body["cells"])
    assert (
        len(body["score"])
        == len(body["wind_mph"])
        == len(body["rain_in_hr"])
        == len(body["snow_in_hr"])
        == n
    )
    grid = body["grid"]
    assert all(0 <= r < grid["rows"] and 0 <= c < grid["cols"] for r, c in body["cells"])
    assert max(max(row) for row in body["score"]) >= 3  # the simulated storm shows up
    assert all(0 <= v <= 4 for row in body["score"] for v in row)


def test_storm_clock_is_echoed_and_reused(client, providers):
    first = post(
        client,
        "/api/analyze/",
        analyze_payload(scenario="storm_demo", storm_count=3, load_lb=42000),
    ).json()
    timed_for = first["trip"]["storm_timed_for"]
    assert timed_for is not None
    suggestion = first["departure_suggestion"]
    assert suggestion["departure_time"] and suggestion["route_id"] in ("A", "B", "C")

    rerun = post(
        client,
        "/api/analyze/",
        analyze_payload(
            scenario="storm_demo",
            storm_count=3,
            load_lb=42000,
            departure_time=suggestion["departure_time"],
            storm_timed_for=timed_for,
        ),
    ).json()
    assert rerun["trip"]["storm_timed_for"] == timed_for
    assert rerun["storms"] == first["storms"]
    assert rerun["recommendation"]["route_id"] == suggestion["route_id"]
    assert rerun["departure_suggestion"] is None


def test_live_trips_have_no_storm_clock(client, providers):
    body = post(client, "/api/analyze/", analyze_payload()).json()
    assert body["trip"]["storm_timed_for"] is None
    assert body["departure_suggestion"] is None


def test_three_storms_each_on_their_own_route_then_heatmap(client, providers):
    analyze = post(
        client,
        "/api/analyze/",
        analyze_payload(scenario="storm_demo", storm_count=3, load_lb=42000),
    ).json()
    assert analyze["trip"]["storm_count"] == 3
    storms = analyze["storms"]
    assert len(storms) == 3 and analyze["scenario"] == storms[0]
    for storm in storms:
        check(storm, SCENARIO)
    assert sorted(s["route_id"] for s in storms) == ["A", "B", "C"]
    assert len({tuple(s["center"]) for s in storms}) == 3

    request = {
        "routes": [r["geometry"]["coordinates"] for r in analyze["routes"]],
        "departure_time": analyze["trip"]["departure_time"],
        "load_lb": 42000,
        "storms": storms,
    }
    response = post(client, "/api/heatmap/", request)
    assert response.status_code == 200, response.content
    body = response.json()
    check(body, HEATMAP)
    assert max(max(row) for row in body["score"]) >= 3


# =========================================================================== heatmap validation


def heatmap_payload(**overrides):
    payload = {
        "routes": [[[-87.9, 43.04], [-88.6, 43.1], [-89.38, 43.07]]],
        "departure_time": iso_utc(NOW),
        "load_lb": 38000,
        "scenario": None,
    }
    payload.update(overrides)
    return payload


HEATMAP_INVALID = [
    ("routes", []),
    ("routes", [[[-87.9, 43.0], [-88.0, 43.0]]] * 4),
    ("routes", [[[-87.9, 43.0]]]),
    ("routes", [[[-87.9 + i * 1e-4, 43.0] for i in range(5001)]]),
    ("routes", [[[-87.9, 43.0], [200.0, 43.0]]]),
    ("routes", [[[-87.9, 43.0], ["a", 43.0]]]),
    ("routes", [[[-87.9, 43.0], [-88.0]]]),
    ("routes", "not a list"),
    ("departure_time", iso_utc(NOW + timedelta(days=8))),
    ("load_lb", 0),
    (
        "scenario",
        {"type": "tornado", "center": [-88, 43], "peak_time": iso_utc(NOW), "radius_mi": 50},
    ),
    ("scenario", {"type": "storm_demo", "peak_time": iso_utc(NOW), "radius_mi": 50}),
    ("storms", [{"type": "storm_demo", "peak_time": iso_utc(NOW), "radius_mi": 50}]),
    (
        "storms",
        [{"type": "storm_demo", "center": [-88, 43], "peak_time": iso_utc(NOW), "radius_mi": 50}]
        * 4,
    ),
    ("storms", "not a list"),
]


@pytest.mark.parametrize(
    ("field", "value"),
    HEATMAP_INVALID,
    ids=[f"{f}-{i}" for i, (f, _) in enumerate(HEATMAP_INVALID)],
)
def test_heatmap_validation_rules(client, mocked, field, value):
    response = post(client, "/api/heatmap/", heatmap_payload(**{field: value}))
    assert response.status_code == 400
    error = error_of(response)
    assert error["code"] == "validation_error"
    assert any(k == field or k.startswith(field + ".") for k in error["fields"]), error
    assert len(mocked.calls) == 0


def test_heatmap_accepts_split_routes_up_to_5000_points():
    lines = [
        [[-100 + i * 1e-3, 40.0] for i in range(2500)],
        [[-100 + i * 1e-3, 40.1] for i in range(2500)],
    ]
    assert HeatmapRequestSerializer(data=heatmap_payload(routes=lines)).is_valid()


# =========================================================================== error codes


def test_geocode_not_found(client, providers):
    providers.rsps.get(f"{settings.NOMINATIM_BASE_URL}/search", json=[])
    response = post(
        client,
        "/api/analyze/",
        analyze_payload(destination={"label": "Atlantis", "lat": None, "lng": None}),
    )
    assert response.status_code == 422
    error = error_of(response)
    assert error == {
        "code": "geocode_not_found",
        "message": "Couldn't find “Atlantis”. Try a city and state.",
        "fields": None,
    }


def test_same_location(client, providers):
    response = post(
        client,
        "/api/analyze/",
        analyze_payload(destination={"label": "Downtown", "lat": 43.039, "lng": -87.91}),
    )
    assert response.status_code == 422
    assert error_of(response)["code"] == "same_location"


@pytest.mark.parametrize(
    ("provider", "status", "body", "http", "code"),
    [
        ("osrm", 400, {"code": "NoRoute"}, 422, "no_route"),
        ("osrm", 500, {}, 502, "routing_unavailable"),
        ("open-meteo", 500, {}, 502, "weather_unavailable"),
        ("open-meteo", 400, {"error": True, "reason": "bad window"}, 502, "weather_unavailable"),
    ],
)
def test_provider_failures_map_to_contract_codes(
    client, providers, provider, status, body, http, code
):
    if provider == "osrm":
        url = re.compile(re.escape(settings.OSRM_BASE_URL) + r"/route/v1/driving/.*")
    else:
        url = f"{settings.OPEN_METEO_BASE_URL}/v1/forecast"
    providers.rsps.replace("GET", url, status=status, json=body)
    response = post(client, "/api/analyze/", analyze_payload())
    assert response.status_code == http
    error = error_of(response)
    assert error["code"] == code and error["fields"] is None and error["message"]


def test_unexpected_errors_are_500_without_details(client, monkeypatch):
    def explode(_req):
        raise RuntimeError("database password is hunter2")

    monkeypatch.setattr(views, "analyze_trip", explode)
    response = post(client, "/api/analyze/", analyze_payload())
    assert response.status_code == 500
    error = error_of(response)
    assert error["code"] == "internal_error"
    assert (
        "hunter2" not in response.content.decode() and "Traceback" not in response.content.decode()
    )


def test_unknown_api_path_is_json_404(client):
    response = client.get("/api/nope/")
    assert response.status_code == 404
    assert error_of(response)["code"] == "not_found"


def test_wrong_method_is_405(client):
    response = client.get("/api/analyze/")
    assert response.status_code == 405
    assert error_of(response)["code"] == "method_not_allowed"


def test_throttling_returns_429_with_retry_after(client, providers, monkeypatch):
    monkeypatch.setattr(views.GeocodeThrottle, "THROTTLE_RATES", {"geocode": "2/min"})
    for _ in range(2):
        assert client.get("/api/geocode/", {"q": "Milwaukee, WI"}).status_code == 200
    response = client.get("/api/geocode/", {"q": "Milwaukee, WI"})
    assert response.status_code == 429
    assert error_of(response)["code"] == "rate_limited"
    assert int(response["Retry-After"]) > 0
