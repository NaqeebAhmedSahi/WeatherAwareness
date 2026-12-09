"""Pure test factories for the backend-core services (no Django, no fixtures with side effects)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from itertools import pairwise

from trips.services.domain import (
    ALL_LEVELS,
    AnalyzedRoute,
    Checkpoint,
    CheckpointLocation,
    LngLat,
    RiskAssessment,
    RiskLevel,
    RiskSummary,
    RouteGeometry,
    WeatherSample,
)
from trips.services.geo import METERS_PER_MILE, haversine_mi

DEPARTURE = datetime(2026, 12, 9, 22, 0, tzinfo=timezone.utc)


def weather(
    wind: float = 0.0, rain: float = 0.0, snow: float = 0.0, gust: float | None = None
) -> WeatherSample:
    return WeatherSample(wind_mph=wind, rain_in_hr=rain, snow_in_hr=snow, gust_mph=gust)


def assessment(level: RiskLevel) -> RiskAssessment:
    """A minimal assessment carrying only ``level`` (scoring never reads the rest)."""
    return RiskAssessment(
        level=level,
        wind_level=level,
        rain_level=RiskLevel.LOW,
        snow_level=RiskLevel.LOW,
        wind_level_with_load=level,
        load_rule=None,
        drivers=[],
    )


def checkpoint(index: int, mile: float, start: float, end: float, level: RiskLevel) -> Checkpoint:
    location = CheckpointLocation(
        index=index,
        mile=mile,
        lat=40.0,
        lng=-105.0,
        drive_seconds=mile * 60.0,
        eta=DEPARTURE,
        segment_start_mi=start,
        segment_end_mi=end,
    )
    return Checkpoint(
        location=location, forecast_time=DEPARTURE, weather=weather(), risk=assessment(level)
    )


def summary(
    no_travel: float = 0.0,
    severe: float = 0.0,
    high: float = 0.0,
    average: float = 0.0,
    distance: float = 500.0,
) -> RiskSummary:
    """Summary whose miles add up to ``distance`` (the remainder is Low)."""
    miles = {level: 0.0 for level in ALL_LEVELS}
    miles[RiskLevel.NO_TRAVEL] = no_travel
    miles[RiskLevel.SEVERE] = severe
    miles[RiskLevel.HIGH] = high
    miles[RiskLevel.LOW] = max(0.0, distance - no_travel - severe - high)
    worst = next((level for level in reversed(ALL_LEVELS) if miles[level] > 0), RiskLevel.LOW)
    return RiskSummary(
        miles_by_level=miles, average_risk=average, max_level=worst, checkpoint_count=21
    )


def route(
    route_id: str,
    *,
    no_travel: float = 0.0,
    severe: float = 0.0,
    high: float = 0.0,
    average: float = 0.0,
    duration: float = 600.0,
) -> AnalyzedRoute:
    return AnalyzedRoute(
        id=route_id,
        name=f"Route {route_id}",
        via="I 70",
        source="osrm_alternative",
        distance_mi=500.0,
        drive_duration_min=duration,
        total_duration_min=duration,
        departure_time=DEPARTURE,
        arrival_time=DEPARTURE + timedelta(minutes=duration),
        display_coordinates=[(-105.0, 40.0), (-110.0, 40.5)],
        checkpoints=[],
        risk_summary=summary(no_travel, severe, high, average),
        rest_stops=[],
    )


def straight_route(start: LngLat, end: LngLat, vertices: int, mph: float) -> RouteGeometry:
    """Evenly spaced straight route whose provider durations correspond to ``mph``."""
    coords = [
        (
            start[0] + (end[0] - start[0]) * i / (vertices - 1),
            start[1] + (end[1] - start[1]) * i / (vertices - 1),
        )
        for i in range(vertices)
    ]
    return geometry(coords, mph)


def geometry(coords: Sequence[LngLat], mph: float) -> RouteGeometry:
    segment_mi = [haversine_mi(a, b) for a, b in pairwise(coords)]
    return RouteGeometry(
        coordinates=list(coords),
        segment_distance_m=[mi * METERS_PER_MILE for mi in segment_mi],
        segment_duration_s=[mi / mph * 3600.0 for mi in segment_mi],
        distance_m=sum(segment_mi) * METERS_PER_MILE,
        duration_s=sum(segment_mi) / mph * 3600.0,
    )
