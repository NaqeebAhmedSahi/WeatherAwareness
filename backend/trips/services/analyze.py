"""``POST /api/analyze/`` orchestration: places → routes → truck timelines → one batched
weather fetch → per-checkpoint risk → route summaries → recommendation.

All I/O lives in ``geocoding`` / ``routing`` / ``weather``; everything else here is glue
around the pure modules (``checkpoints``, ``hos``, ``risk``, ``scoring``, ``recommend``,
``scenario``).
"""

from __future__ import annotations

import logging
import math
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from django.conf import settings

from . import checkpoints, geo, geocoding, hos, recommend, risk, routing, scoring, weather
from .domain import (
    AnalyzedRoute,
    AnalyzeResult,
    Checkpoint,
    CheckpointLocation,
    Place,
    RestStop,
    RouteGeometry,
    StormScenario,
    TimelinePoint,
    TripRequest,
)
from .errors import SameLocation
from .scenario import apply_storm, build_storm_scenario, storm_intensity

logger = logging.getLogger(__name__)

ROUTE_IDS = "ABC"
DISPLAY_MAX_POINTS = 800
SAME_LOCATION_MI = 1.0
WEATHER_MARGIN = timedelta(hours=1)
RELIABLE_FORECAST = timedelta(hours=48)
# The simulated storm is timed for a truck leaving now, rounded up like the form's default.
STORM_CLOCK_STEP = timedelta(minutes=15)


@dataclass
class _RoutePlan:
    """A route with its truck timeline, rests and checkpoint positions (no weather yet)."""

    geometry: RouteGeometry
    timeline: list[TimelinePoint]
    rests: list[hos.PlannedRest]
    locations: list[CheckpointLocation]
    rest_stops: list[RestStop]
    drive_s: float
    total_s: float

    @property
    def distance_mi(self) -> float:
        return self.timeline[-1].mile


def analyze_trip(req: TripRequest, now: datetime | None = None) -> AnalyzeResult:
    """``now`` (timezone-aware, defaults to the current time) is the request's clock: it times
    the simulated storm and the far-departure warning."""
    timer = _StageTimer()
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    departure = req.departure_time.astimezone(timezone.utc)

    origin, destination = _resolve_places(req)
    timer.mark("geocode")
    if (
        geo.haversine_mi((origin.lng, origin.lat), (destination.lng, destination.lat))
        < SAME_LOCATION_MI
    ):
        raise SameLocation(
            "Origin and destination are less than a mile apart. Pick two different places."
        )

    geometries, warnings = routing.get_routes(origin, destination)
    timer.mark("routing")

    plans = [_plan_route(g, req, departure) for g in geometries]
    timer.mark("timeline")

    window_start = departure.replace(minute=0, second=0, microsecond=0) - WEATHER_MARGIN
    window_end = max(departure + timedelta(seconds=p.total_s) for p in plans) + WEATHER_MARGIN
    series = weather.fetch_hourly(
        [(loc.lng, loc.lat) for plan in plans for loc in plan.locations],
        window_start,
        window_end,
        req.weather,
    )
    timer.mark("weather")

    storm = _storm_scenario(plans, storm_clock(now)) if req.scenario == "storm_demo" else None
    routes = [
        _analyze_route(ROUTE_IDS[i], plan, series, req.load_lb, departure, storm)
        for i, plan in enumerate(plans)
    ]
    recommendation = recommend.build_recommendation(routes)
    timer.mark("risk")

    warnings = list(warnings)
    if departure - now > RELIABLE_FORECAST:
        warnings.append(
            "Departure is more than 48 h away. Forecasts beyond 48 h are less reliable."
        )
    if recommendation.all_routes_no_travel:
        warnings.append("Every route crosses No Travel conditions. Consider delaying departure.")
    weather_sources = weather.sources_of(series, req.weather)
    note = weather.source_note(req.weather, weather_sources)
    if note:
        warnings.append(note)

    logger.info(
        "analyze %s → %s (%d route(s), %d checkpoints, every %d mi): %s",
        origin.label,
        destination.label,
        len(routes),
        sum(len(r.checkpoints) for r in routes),
        req.sample_interval_mi,
        timer.summary(),
    )
    return AnalyzeResult(
        origin=origin,
        destination=destination,
        request=req,
        departure_time_utc=departure,
        routes=routes,
        recommendation=recommendation,
        warnings=warnings,
        scenario=storm,
        generated_at=datetime.now(timezone.utc),
        weather_sources=weather_sources,
    )


def _resolve_places(req: TripRequest) -> tuple[Place, Place]:
    """Geocode origin and destination concurrently (each is ~1 s against Photon)."""
    with ThreadPoolExecutor(max_workers=2) as pool:
        origin = pool.submit(geocoding.resolve, req.origin)
        destination = pool.submit(geocoding.resolve, req.destination)
        return origin.result(), destination.result()


def _plan_route(geometry: RouteGeometry, req: TripRequest, departure: datetime) -> _RoutePlan:
    timeline = checkpoints.truck_timeline(geometry, settings.TRUCK_MAX_SPEED_MPH)
    drive_s = timeline[-1].drive_seconds
    rests = hos.plan_rests(drive_s) if req.apply_hos else []
    coords = geometry.coordinates
    return _RoutePlan(
        geometry=geometry,
        timeline=timeline,
        rests=rests,
        locations=checkpoints.build_checkpoints(
            coords, timeline, req.sample_interval_mi, departure, rests
        ),
        rest_stops=checkpoints.locate_rests(coords, timeline, rests, departure),
        drive_s=drive_s,
        total_s=hos.wall_clock_offset(drive_s, rests),
    )


def storm_clock(now: datetime) -> datetime:
    """The departure the simulated storm is timed for: ``now`` rounded up to the quarter hour.

    The storm is fixed in real time, not moved with the chosen departure, so leaving later or
    earlier changes what the truck meets. Re-running within the same quarter hour gives the
    same storm (and reuses the cached heatmap).
    """
    step = STORM_CLOCK_STEP.total_seconds()
    return datetime.fromtimestamp(math.ceil(now.timestamp() / step) * step, tz=timezone.utc)


def _storm_scenario(plans: list[_RoutePlan], timed_for: datetime) -> StormScenario:
    """Simulated storm centred on the fastest route's halfway point, peaking when a truck
    leaving at ``timed_for`` would get there."""
    fastest = min(plans, key=lambda p: p.total_s)
    miles = [p.mile for p in fastest.timeline]
    halfway = fastest.distance_mi / 2
    (center,) = geo.points_at_miles(fastest.geometry.coordinates, miles, [halfway])
    ((j, t),) = geo.locate_along(miles, [halfway])
    seconds = fastest.timeline[j].drive_seconds
    if t:
        seconds += t * (fastest.timeline[j + 1].drive_seconds - seconds)
    peak = timed_for + timedelta(seconds=hos.wall_clock_offset(seconds, fastest.rests))
    return build_storm_scenario(center, peak, fastest.distance_mi)


def _analyze_route(
    route_id: str,
    plan: _RoutePlan,
    series: dict[weather.GridKey, weather.HourlySeries],
    load_lb: float,
    departure: datetime,
    storm: StormScenario | None,
) -> AnalyzedRoute:
    analyzed: list[Checkpoint] = []
    for loc in plan.locations:
        hourly = weather.series_for(series, (loc.lng, loc.lat))
        forecast_time, sample = weather.sample_at(hourly, loc.eta)
        if storm is not None:
            sample = apply_storm(sample, storm_intensity(storm, loc.lat, loc.lng, forecast_time))
        sample = weather.at_report_precision(sample)
        analyzed.append(Checkpoint(loc, forecast_time, sample, risk.assess(sample, load_lb)))

    geometry = plan.geometry
    return AnalyzedRoute(
        id=route_id,
        name=f"Route {route_id}",
        via=geometry.via,
        source=geometry.source,
        distance_mi=plan.distance_mi,
        drive_duration_min=plan.drive_s / 60,
        total_duration_min=plan.total_s / 60,
        departure_time=departure,
        arrival_time=departure + timedelta(seconds=plan.total_s),
        display_coordinates=geo.simplify_to_max_points(geometry.coordinates, DISPLAY_MAX_POINTS),
        checkpoints=analyzed,
        risk_summary=scoring.summarize_route(analyzed),
        rest_stops=plan.rest_stops,
    )


class _StageTimer:
    def __init__(self) -> None:
        self._last = self._start = time.perf_counter()
        self._stages: list[tuple[str, float]] = []

    def mark(self, stage: str) -> None:
        now = time.perf_counter()
        self._stages.append((stage, (now - self._last) * 1000))
        self._last = now

    def summary(self) -> str:
        parts = [f"{name} {ms:.0f} ms" for name, ms in self._stages]
        return ", ".join(parts) + f"; total {(self._last - self._start) * 1000:.0f} ms"
