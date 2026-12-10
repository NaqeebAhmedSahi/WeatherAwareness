"""Request validation (DRF serializers) and response serialization (plain functions).

Field names, validation rules, rounding and formats follow the API reference in README.md exactly
(``frontend/src/types/api.ts`` mirrors the same contract). Responses are built by explicit
functions rather than DRF output serializers: the payloads are large nested numeric
structures (the heatmap alone is ~90k numbers) and plain dict-building is both faster and
easier to check against the contract line by line.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from typing import Any

from django.utils import timezone as dj_timezone
from django.utils.dateparse import parse_datetime
from rest_framework import serializers

from trips.services import geo, weather
from trips.services.domain import (
    ALL_LEVELS,
    AnalyzedRoute,
    AnalyzeResult,
    Checkpoint,
    DepartureSuggestion,
    HeatmapResult,
    LngLat,
    Place,
    PlaceQuery,
    Recommendation,
    RestStop,
    RiskAssessment,
    RiskSummary,
    StormScenario,
    TripRequest,
    WeatherChoice,
    WeatherSample,
)
from trips.services.scenario import MAX_STORMS
from trips.services.weather_codes import summarize

SAMPLE_INTERVALS = (10, 25, 50)
SCENARIOS = ("live", "storm_demo")
MIN_LOAD_LB = 1
MAX_LOAD_LB = 200_000
DEPARTURE_MAX_PAST = timedelta(hours=2)
DEPARTURE_MAX_FUTURE = timedelta(days=7)
# A storm clock sent back by a re-run may be this old (the suggested wait is at most 24 h).
STORM_CLOCK_MAX_AGE = timedelta(days=2)
STORM_CLOCK_MAX_AHEAD = timedelta(hours=1)
MAX_HEATMAP_ROUTES = 3
MAX_HEATMAP_POINTS = 5_000
SOURCES = {"routing": "OSRM", "geocoding": "Photon (OpenStreetMap)", "weather": "Open-Meteo"}
WEATHER_SOURCES = (weather.AUTO, *weather.PROVIDERS)
# The user's own weather API key arrives in this header (never in the body or the URL).
WEATHER_KEY_HEADER = "X-Weather-Api-Key"
# Provider keys are letters, digits, "-" and "_". Anything else could change the URL it goes in.
API_KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{8,128}")


# =========================================================================== request fields


class FiniteFloatField(serializers.FloatField):
    """FloatField that also rejects NaN / ±Infinity (e.g. the string "nan")."""

    def to_internal_value(self, data: Any) -> float:
        if isinstance(data, bool):
            self.fail("invalid")
        value = super().to_internal_value(data)
        if not math.isfinite(value):
            self.fail("invalid")
        return value


class AwareDateTimeField(serializers.Field):
    """ISO-8601 date-time with an explicit UTC offset or ``Z``; returned as UTC."""

    default_error_messages = {
        "invalid": "Use an ISO-8601 date-time with a UTC offset, e.g. 2026-12-09T15:00:00-07:00.",
        "naive": "Include a UTC offset or Z, e.g. 2026-12-09T15:00:00-07:00.",
    }

    def to_internal_value(self, data: Any) -> datetime:
        if not isinstance(data, str):
            self.fail("invalid")
        try:
            parsed = parse_datetime(data.strip())
        except ValueError:  # well-formed but impossible, e.g. month 13
            parsed = None
        if parsed is None:
            self.fail("invalid")
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            self.fail("naive")
        return parsed.astimezone(timezone.utc)

    def to_representation(self, value: datetime) -> str:
        return iso_utc(value)


class DepartureField(AwareDateTimeField):
    """Departure time: now − 2 h ≤ value ≤ now + 7 days."""

    default_error_messages = {
        **AwareDateTimeField.default_error_messages,
        "too_early": "Departure can't be more than 2 hours in the past.",
        "too_late": "Departure must be within the next 7 days.",
    }

    def to_internal_value(self, data: Any) -> datetime:
        value = super().to_internal_value(data)
        now = dj_timezone.now()
        if value < now - DEPARTURE_MAX_PAST:
            self.fail("too_early")
        if value > now + DEPARTURE_MAX_FUTURE:
            self.fail("too_late")
        return value


def _parse_lnglat(value: Any) -> LngLat | None:
    """``[lng, lat]`` with numeric, finite, in-range values → ``(lng, lat)``; else ``None``."""
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        return None
    lng, lat = value
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (lng, lat)):
        return None
    lng, lat = float(lng), float(lat)
    if not (math.isfinite(lng) and math.isfinite(lat) and -180 <= lng <= 180 and -90 <= lat <= 90):
        return None
    return (lng, lat)


class LngLatField(serializers.Field):
    default_error_messages = {"invalid": "Use [lng, lat] with lng in −180…180 and lat in −90…90."}

    def to_internal_value(self, data: Any) -> LngLat:
        point = _parse_lnglat(data)
        if point is None:
            self.fail("invalid")
        return point

    def to_representation(self, value: LngLat) -> list[float]:
        return lnglat_json(value)


class RoutesField(serializers.Field):
    """1–3 polylines of ``[lng, lat]`` points, each ≥ 2 points, ≤ 5,000 points in total.

    Validated in one pass (a nested DRF ListField would build ~10k field objects' worth of
    work for a full payload).
    """

    default_error_messages = {
        "not_a_list": "Send 1–3 routes, each a list of [lng, lat] points.",
        "count": "Send between 1 and 3 routes.",
        "too_short": "Route {n} needs at least 2 points.",
        "too_many_points": "Send at most 5,000 points in total.",
        "bad_point": "Route {n} point {i} must be [lng, lat] with lng in −180…180 and lat in −90…90.",
    }

    def to_internal_value(self, data: Any) -> list[list[LngLat]]:
        if not isinstance(data, list):
            self.fail("not_a_list")
        if not 1 <= len(data) <= MAX_HEATMAP_ROUTES:
            self.fail("count")
        if sum(len(line) if isinstance(line, list) else 0 for line in data) > MAX_HEATMAP_POINTS:
            self.fail("too_many_points")
        routes: list[list[LngLat]] = []
        for n, line in enumerate(data, start=1):
            if not isinstance(line, list) or len(line) < 2:
                self.fail("too_short", n=n)
            points = []
            for i, raw in enumerate(line):
                point = _parse_lnglat(raw)
                if point is None:
                    self.fail("bad_point", n=n, i=i)
                points.append(point)
            routes.append(points)
        return routes

    def to_representation(self, value: list[list[LngLat]]) -> list[list[list[float]]]:
        return [[lnglat_json(p) for p in line] for line in value]


# =========================================================================== request serializers


class PlaceQuerySerializer(serializers.Serializer):
    label = serializers.CharField(min_length=1, max_length=200)
    lat = FiniteFloatField(required=False, allow_null=True, min_value=-90, max_value=90)
    lng = FiniteFloatField(required=False, allow_null=True, min_value=-180, max_value=180)

    @staticmethod
    def to_place_query(data: dict) -> PlaceQuery:
        lat, lng = data.get("lat"), data.get("lng")
        if lat is None or lng is None:  # coordinates count only as a pair
            lat = lng = None
        return PlaceQuery(label=data["label"], lat=lat, lng=lng)


def weather_api_key(request: Any) -> dict[str, str]:
    """Serializer context with the user's weather API key from the request header."""
    return {"weather_api_key": request.headers.get(WEATHER_KEY_HEADER, "")}


class WeatherSourceSerializer(serializers.Serializer):
    """The weather source picked in the app, plus the user's key for it.

    The key comes from the ``X-Weather-Api-Key`` header, passed in as
    ``context["weather_api_key"]``. It is required when the picked provider needs one and the
    server has none, and it is ignored for keyless providers.
    """

    weather_provider = serializers.ChoiceField(
        choices=WEATHER_SOURCES, required=False, default=weather.AUTO
    )

    def validate(self, attrs: dict) -> dict:
        attrs = super().validate(attrs)
        provider = weather.PROVIDERS.get(attrs.get("weather_provider", weather.AUTO))
        if provider is None or provider.key_setting is None:
            return attrs
        key = self._api_key()
        if not key and not provider.key:
            raise serializers.ValidationError(
                {"weather_api_key": [f"Enter your {provider.label} API key."]}
            )
        if key and not API_KEY_PATTERN.fullmatch(key):
            raise serializers.ValidationError(
                {
                    "weather_api_key": [
                        "That doesn't look like an API key. Paste it exactly as the provider "
                        "shows it."
                    ]
                }
            )
        return attrs

    def weather_choice(self) -> WeatherChoice:
        provider_id = self.validated_data.get("weather_provider", weather.AUTO)
        provider = weather.PROVIDERS.get(provider_id)
        needs_key = provider is not None and provider.key_setting is not None
        return WeatherChoice(provider=provider_id, api_key=self._api_key() if needs_key else "")

    def _api_key(self) -> str:
        return str(self.context.get("weather_api_key") or "").strip()


class AnalyzeRequestSerializer(WeatherSourceSerializer):
    origin = PlaceQuerySerializer()
    destination = PlaceQuerySerializer()
    departure_time = DepartureField()
    load_lb = FiniteFloatField(min_value=MIN_LOAD_LB, max_value=MAX_LOAD_LB)
    sample_interval_mi = serializers.ChoiceField(choices=SAMPLE_INTERVALS)
    apply_hos = serializers.BooleanField(required=False, default=True)
    scenario = serializers.ChoiceField(choices=SCENARIOS, required=False, default="live")
    storm_count = serializers.IntegerField(
        min_value=1, max_value=MAX_STORMS, required=False, default=1
    )
    # Echoed as trip.storm_timed_for. Sent back on a re-run to keep the same simulated storms.
    storm_timed_for = AwareDateTimeField(required=False, allow_null=True, default=None)

    def validate_storm_timed_for(self, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        now = dj_timezone.now()
        if not now - STORM_CLOCK_MAX_AGE <= value <= now + STORM_CLOCK_MAX_AHEAD:
            raise serializers.ValidationError(
                "This storm is too old to reuse. Plan the trip again for a new one."
            )
        return value

    def to_trip_request(self) -> TripRequest:
        data = self.validated_data
        return TripRequest(
            origin=PlaceQuerySerializer.to_place_query(data["origin"]),
            destination=PlaceQuerySerializer.to_place_query(data["destination"]),
            departure_time=data["departure_time"],
            load_lb=float(data["load_lb"]),
            sample_interval_mi=int(data["sample_interval_mi"]),
            apply_hos=bool(data["apply_hos"]),
            scenario=data["scenario"],
            weather=self.weather_choice(),
            storm_count=int(data["storm_count"]),
            storm_timed_for=data.get("storm_timed_for"),
        )


class StormScenarioSerializer(serializers.Serializer):
    type = serializers.ChoiceField(choices=("storm_demo",))
    center = LngLatField()
    peak_time = AwareDateTimeField()
    radius_mi = FiniteFloatField(min_value=1, max_value=500)
    speed_mph = FiniteFloatField(min_value=0, max_value=200, required=False, default=22.0)
    bearing_deg = FiniteFloatField(min_value=-360, max_value=360, required=False, default=70.0)
    time_sigma_h = FiniteFloatField(min_value=0.1, max_value=72, required=False, default=5.0)
    description = serializers.CharField(required=False, allow_blank=True, max_length=500)
    route_id = serializers.CharField(required=False, allow_null=True, max_length=8, default=None)
    route_mile = FiniteFloatField(min_value=0, required=False, allow_null=True, default=None)

    @staticmethod
    def to_scenario(data: dict) -> StormScenario:
        extra = {"description": data["description"]} if data.get("description") else {}
        return StormScenario(
            center=data["center"],
            peak_time=data["peak_time"],
            radius_mi=data["radius_mi"],
            speed_mph=data["speed_mph"],
            bearing_deg=data["bearing_deg"],
            time_sigma_h=data["time_sigma_h"],
            route_id=data.get("route_id"),
            route_mile=data.get("route_mile"),
            **extra,
        )


class HeatmapRequestSerializer(WeatherSourceSerializer):
    routes = RoutesField()
    departure_time = DepartureField()
    load_lb = FiniteFloatField(min_value=MIN_LOAD_LB, max_value=MAX_LOAD_LB)
    # ``storms`` (every simulated storm) wins; ``scenario`` (one storm) is the older field.
    storms = StormScenarioSerializer(many=True, required=False, max_length=MAX_STORMS)
    scenario = StormScenarioSerializer(required=False, allow_null=True, default=None)

    def storm_objects(self) -> list[StormScenario]:
        data = self.validated_data
        storms = data.get("storms") or ([data["scenario"]] if data.get("scenario") else [])
        return [StormScenarioSerializer.to_scenario(s) for s in storms]


class WeatherTestSerializer(WeatherSourceSerializer):
    """``POST /api/weather/test/``: just the source (and the key header)."""


class GeocodeQuerySerializer(serializers.Serializer):
    q = serializers.CharField(required=False, allow_blank=True, max_length=200, default="")
    limit = serializers.IntegerField(required=False, min_value=1, max_value=10, default=5)


# =========================================================================== response helpers


def iso_utc(moment: datetime) -> str:
    """``2026-12-09T22:00:00Z`` (UTC, whole seconds)."""
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _r(value: float, digits: int) -> float:
    return round(float(value), digits) + 0.0  # "+ 0.0" turns -0.0 into 0.0


def _r_opt(value: float | None, digits: int) -> float | None:
    return None if value is None else _r(value, digits)


def _number(value: float) -> float | int:
    """Whole numbers as ints (``38000`` rather than ``38000.0``)."""
    return int(value) if float(value).is_integer() else value


def lnglat_json(point: LngLat) -> list[float]:
    return [_r(point[0], 5), _r(point[1], 5)]


def round_preserving_sum(values: Sequence[float], digits: int = 1) -> list[float]:
    """Round each value to ``digits`` so that the rounded values add up to the rounded sum
    (largest-remainder method), keeping ``Σ miles_by_level == distance_mi`` on the wire."""
    scale = 10**digits
    target = round(sum(values) * scale)
    floors = [math.floor(v * scale + 1e-9) for v in values]
    shortfall = target - sum(floors)
    order = sorted(range(len(values)), key=lambda i: values[i] * scale - floors[i], reverse=True)
    for i in order[: max(0, shortfall)]:
        floors[i] += 1
    return [_r(f / scale, digits) for f in floors]


# =========================================================================== response bodies


def place_json(place: Place) -> dict:
    return {"label": place.label, "lat": _r(place.lat, 5), "lng": _r(place.lng, 5)}


def weather_json(sample: WeatherSample) -> dict:
    return {
        "wind_mph": _r(sample.wind_mph, weather.WIND_DECIMALS),
        "gust_mph": _r_opt(sample.gust_mph, weather.WIND_DECIMALS),
        "rain_in_hr": _r(sample.rain_in_hr, weather.PRECIP_DECIMALS),
        "snow_in_hr": _r(sample.snow_in_hr, weather.PRECIP_DECIMALS),
        "temperature_f": _r_opt(sample.temperature_f, 1),
        "weather_code": None if sample.weather_code is None else int(sample.weather_code),
        "summary": summarize(sample),
    }


def risk_json(risk: RiskAssessment) -> dict:
    return {
        "level": risk.level.value,
        "score": risk.score,
        "wind_level": risk.wind_level.value,
        "rain_level": risk.rain_level.value,
        "snow_level": risk.snow_level.value,
        "wind_level_with_load": risk.wind_level_with_load.value,
        "load_rule": risk.load_rule,
        "drivers": list(risk.drivers),
    }


def checkpoint_json(cp: Checkpoint) -> dict:
    loc = cp.location
    return {
        "index": loc.index,
        "mile": _r(loc.mile, 1),
        "lat": _r(loc.lat, 5),
        "lng": _r(loc.lng, 5),
        "eta": iso_utc(loc.eta),
        "forecast_time": iso_utc(cp.forecast_time),
        "segment_start_mi": _r(loc.segment_start_mi, 1),
        "segment_end_mi": _r(loc.segment_end_mi, 1),
        "weather": weather_json(cp.weather),
        "risk": risk_json(cp.risk),
    }


def risk_summary_json(summary: RiskSummary) -> dict:
    miles = round_preserving_sum([summary.miles(level) for level in ALL_LEVELS], 1)
    return {
        "miles_by_level": {level.value: m for level, m in zip(ALL_LEVELS, miles)},
        "average_risk": _r(summary.average_risk, 2),
        "max_level": summary.max_level.value,
        "checkpoint_count": summary.checkpoint_count,
        "has_no_travel": summary.has_no_travel,
    }


def rest_stop_json(stop: RestStop) -> dict:
    return {
        "kind": stop.kind,
        "mile": _r(stop.mile, 1),
        "lat": _r(stop.lat, 5),
        "lng": _r(stop.lng, 5),
        "start_time": iso_utc(stop.start_time),
        "end_time": iso_utc(stop.end_time),
    }


def route_json(route: AnalyzedRoute) -> dict:
    return {
        "id": route.id,
        "name": route.name,
        "via": route.via,
        "is_recommended": route.is_recommended,
        "rank": route.rank,
        "distance_mi": _r(route.distance_mi, 1),
        "drive_duration_min": _r(route.drive_duration_min, 1),
        "total_duration_min": _r(route.total_duration_min, 1),
        "departure_time": iso_utc(route.departure_time),
        "arrival_time": iso_utc(route.arrival_time),
        "geometry": {
            "type": "LineString",
            "coordinates": [lnglat_json(p) for p in route.display_coordinates],
        },
        "checkpoints": [checkpoint_json(cp) for cp in route.checkpoints],
        "risk_summary": risk_summary_json(route.risk_summary),
        "rest_stops": [rest_stop_json(s) for s in route.rest_stops],
        "source": route.source,
    }


def recommendation_json(rec: Recommendation) -> dict:
    return {
        "route_id": rec.route_id,
        "ranking": list(rec.ranking),
        "headline": rec.headline,
        "reasons": list(rec.reasons),
        "all_routes_no_travel": rec.all_routes_no_travel,
        "criteria": list(rec.criteria),
    }


def departure_suggestion_json(suggestion: DepartureSuggestion | None) -> dict | None:
    if suggestion is None:
        return None
    found = suggestion.departure_time is not None
    return {
        "departure_time": iso_utc(suggestion.departure_time) if found else None,
        "wait_min": round(suggestion.wait_min) if suggestion.wait_min is not None else None,
        "route_id": suggestion.route_id,
        "high_miles": suggestion.high_miles,
        "searched_hours": suggestion.searched_hours,
    }


def scenario_json(scenario: StormScenario | None) -> dict | None:
    if scenario is None:
        return None
    return {
        "type": scenario.type,
        "center": lnglat_json(scenario.center),
        "peak_time": iso_utc(scenario.peak_time),
        "radius_mi": _r(scenario.radius_mi, 1),
        "speed_mph": _r(scenario.speed_mph, 1),
        "bearing_deg": _r(scenario.bearing_deg, 1),
        "time_sigma_h": _r(scenario.time_sigma_h, 1),
        "description": scenario.description,
        "route_id": scenario.route_id,
        "route_mile": None if scenario.route_mile is None else _r(scenario.route_mile, 1),
    }


def analyze_json(result: AnalyzeResult) -> dict:
    req = result.request
    bounds = geo.bounds(r.display_coordinates for r in result.routes)
    return {
        "trip": {
            "origin": place_json(result.origin),
            "destination": place_json(result.destination),
            "departure_time": iso_utc(result.departure_time_utc),
            "load_lb": _number(req.load_lb),
            "sample_interval_mi": req.sample_interval_mi,
            "apply_hos": req.apply_hos,
            "scenario": req.scenario,
            "storm_count": req.storm_count,
            "weather_provider": req.weather.provider,
            "storm_timed_for": iso_utc(result.storm_timed_for) if result.storm_timed_for else None,
        },
        "routes": [route_json(r) for r in result.routes],
        "recommendation": recommendation_json(result.recommendation),
        "departure_suggestion": departure_suggestion_json(result.departure_suggestion),
        "warnings": list(result.warnings),
        "bounds": [_r(v, 5) for v in bounds],
        "scenario": scenario_json(result.scenario),
        "storms": [scenario_json(s) for s in result.storms],
        "sources": {
            **SOURCES,
            "weather": " + ".join(result.weather_sources) or SOURCES["weather"],
        },
        "generated_at": iso_utc(result.generated_at or dj_timezone.now()),
    }


def heatmap_json(result: HeatmapResult) -> dict:
    grid = result.grid
    return {
        "start_time": iso_utc(result.start_time),
        "hour_count": len(result.times),
        "times": [iso_utc(t) for t in result.times],
        "grid": {
            "min_lng": _r(grid.min_lng, 5),
            "min_lat": _r(grid.min_lat, 5),
            "cell_lat_deg": _r(grid.cell_lat_deg, 5),
            "cell_lng_deg": _r(grid.cell_lng_deg, 5),
            "rows": grid.rows,
            "cols": grid.cols,
        },
        "cells": [[row, col] for row, col in result.cells],
        "score": [[_r(v, 2) for v in row] for row in result.score],
        "wind_mph": [[_r(v, 1) for v in row] for row in result.wind_mph],
        "rain_in_hr": [[_r(v, 2) for v in row] for row in result.rain_in_hr],
        "snow_in_hr": [[_r(v, 2) for v in row] for row in result.snow_in_hr],
    }


def weather_test_json(outcome: dict) -> dict:
    return {
        "ok": True,
        "provider": outcome["provider"],
        "sample": {
            "time": iso_utc(outcome["time"]),
            "wind_mph": outcome["wind_mph"],
            "temperature_f": outcome["temperature_f"],
            "summary": outcome["summary"],
        },
    }
