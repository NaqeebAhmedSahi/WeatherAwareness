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
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone

from django.conf import settings

from . import checkpoints, geo, geocoding, hos, recommend, risk, routing, scoring, weather
from .domain import (
    AnalyzedRoute,
    AnalyzeResult,
    Checkpoint,
    CheckpointLocation,
    DepartureSuggestion,
    Place,
    RestStop,
    RiskLevel,
    RiskSummary,
    RouteGeometry,
    StormScenario,
    TimelinePoint,
    TripRequest,
)
from .errors import SameLocation, WeatherUnavailable
from .scenario import apply_storm, build_storm_scenario, strongest_intensity

logger = logging.getLogger(__name__)

ROUTE_IDS = "ABC"
DISPLAY_MAX_POINTS = 800
SAME_LOCATION_MI = 1.0
WEATHER_MARGIN = timedelta(hours=1)
RELIABLE_FORECAST = timedelta(hours=48)
# The simulated storm is timed for a truck leaving now, rounded up like the form's default.
STORM_CLOCK_STEP = timedelta(minutes=15)
# Where along a route a storm may be centred, as shares of its length, in order of preference:
# the midpoint first, then points that keep the storm apart from the ones already placed.
STORM_POINTS = (0.5, 0.3, 0.7, 0.2, 0.8)
# Two storm centres closer than this many radii read as one storm on the map.
STORM_SEPARATION_RADII = 1.6
# When every route crosses Severe or No Travel weather, later departures are tried every
# SUGGEST_STEP for up to SUGGEST_MAX_WAIT, and the earliest that clears a route is suggested.
SUGGEST_STEP = timedelta(minutes=15)
SUGGEST_MAX_WAIT = timedelta(hours=24)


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

    timed_for = None
    storms: list[StormScenario] = []
    if req.scenario == "storm_demo":
        timed_for = (req.storm_timed_for or storm_clock(now)).astimezone(timezone.utc)
        storms = _storm_scenarios(plans, timed_for, req.storm_count)
    routes = [
        _analyze_route(ROUTE_IDS[i], plan, series, req.load_lb, departure, storms)
        for i, plan in enumerate(plans)
    ]
    recommendation = recommend.build_recommendation(routes)
    timer.mark("risk")

    suggestion = None
    if all(_crosses_severe(r.risk_summary) for r in routes):
        suggestion = _suggest_departure(plans, req, departure, now, storms)
        timer.mark("suggest")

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
        storms=storms,
        generated_at=datetime.now(timezone.utc),
        weather_sources=weather_sources,
        departure_suggestion=suggestion,
        storm_timed_for=timed_for,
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


def _storm_scenarios(
    plans: list[_RoutePlan], timed_for: datetime, count: int
) -> list[StormScenario]:
    """``count`` simulated storms, each peaking when a truck leaving at ``timed_for`` reaches it.

    Storm 1 sits on the fastest route's midpoint. Each further storm goes on the next fastest
    route, at the first of ``STORM_POINTS`` that keeps it clear of the storms already placed
    (or the clearest one), so every storm shows as its own circle. With fewer routes than
    storms, the extra storms go on the fastest route.
    """
    order = sorted(range(len(plans)), key=lambda i: plans[i].total_s)
    storms: list[StormScenario] = []
    for k in range(count):
        i = order[k] if k < len(order) else order[0]
        plan = plans[i]
        candidates = [_storm_at(plan, share, timed_for) for share in STORM_POINTS]
        chosen = next(
            (c for c in candidates if _clear_of(c, storms)),
            max(candidates, key=lambda c: _gap_radii(c, storms)),
        )
        storms.append(replace(chosen, route_id=ROUTE_IDS[i], description=_storm_text(k, i)))
    return storms


def _storm_at(plan: _RoutePlan, share: float, timed_for: datetime) -> StormScenario:
    """A storm centred ``share`` of the way along ``plan``, peaking as the truck gets there."""
    miles = [p.mile for p in plan.timeline]
    mile = plan.distance_mi * share
    (center,) = geo.points_at_miles(plan.geometry.coordinates, miles, [mile])
    ((j, t),) = geo.locate_along(miles, [mile])
    seconds = plan.timeline[j].drive_seconds
    if t:
        seconds += t * (plan.timeline[j + 1].drive_seconds - seconds)
    peak = timed_for + timedelta(seconds=hos.wall_clock_offset(seconds, plan.rests))
    return replace(build_storm_scenario(center, peak, plan.distance_mi), route_mile=mile)


def _gap_radii(storm: StormScenario, others: list[StormScenario]) -> float:
    """Distance to the nearest of ``others`` in radii of the larger storm (inf when none)."""
    return min(
        (
            geo.haversine_mi(storm.center, o.center) / max(storm.radius_mi, o.radius_mi)
            for o in others
        ),
        default=math.inf,
    )


def _clear_of(storm: StormScenario, others: list[StormScenario]) -> bool:
    return _gap_radii(storm, others) >= STORM_SEPARATION_RADII


def _storm_text(k: int, plan_index: int) -> str:
    where = "the fastest route's midpoint" if k == 0 else f"Route {ROUTE_IDS[plan_index]}"
    return (
        f"Simulated blizzard centred on {where}, peaking when a truck leaving now would reach "
        "it. It drifts and fades over a few hours, so a later departure meets less of it."
    )


def _crosses_severe(summary: RiskSummary) -> bool:
    """Any Severe or No Travel mileage, at the precision the ranking uses."""
    return (
        round(summary.miles(RiskLevel.NO_TRAVEL), 1) > 0
        or round(summary.miles(RiskLevel.SEVERE), 1) > 0
    )


def _suggest_departure(
    plans: list[_RoutePlan],
    req: TripRequest,
    departure: datetime,
    now: datetime,
    storms: list[StormScenario],
) -> DepartureSuggestion:
    """The earliest later departure at which a route has no Severe or No Travel miles.

    Departures on the quarter hour after the chosen one (or after now, if that is later) are
    tried every ``SUGGEST_STEP`` for ``SUGGEST_MAX_WAIT``. The storms stay fixed in real time,
    so a later truck meets less of them. Each route keeps its path and its checkpoints, only
    their times move. At the first departure that clears a route, the clear routes are ranked
    as usual (High miles, average risk, duration, provider order) and the best is suggested.
    """
    searched_hours = int(SUGGEST_MAX_WAIT.total_seconds() // 3600)
    base = max(departure, now)
    step = SUGGEST_STEP.total_seconds()
    first = (
        datetime.fromtimestamp(math.floor(base.timestamp() / step) * step, tz=timezone.utc)
        + SUGGEST_STEP
    )
    last = base + SUGGEST_MAX_WAIT
    longest = timedelta(seconds=max(p.total_s for p in plans))
    try:
        series = weather.fetch_hourly(
            [(loc.lng, loc.lat) for plan in plans for loc in plan.locations],
            first.replace(minute=0) - WEATHER_MARGIN,
            last + longest + WEATHER_MARGIN,
            req.weather,
        )
    except WeatherUnavailable:
        logger.info("departure suggestion skipped: no weather for the later window")
        return DepartureSuggestion(searched_hours=searched_hours)
    covered_until = datetime.fromtimestamp(
        min(s.times[-1] for s in series.values()), tz=timezone.utc
    ) + timedelta(minutes=30)

    candidate = first
    while candidate <= last:
        shift = candidate - departure
        clear = []
        for i, plan in enumerate(plans):
            if candidate + timedelta(seconds=plan.total_s) > covered_until:
                continue  # beyond the forecast: unknown, never suggested
            summary = scoring.summarize_route(
                _checkpoints(plan, series, req.load_lb, storms, shift)
            )
            if not _crosses_severe(summary):
                key = (
                    round(summary.miles(RiskLevel.HIGH), 1),
                    round(summary.average_risk, 2),
                    round(plan.total_s / 60, 1),
                    i,
                )
                clear.append((key, i, summary))
        if clear:
            _, i, summary = min(clear)
            return DepartureSuggestion(
                searched_hours=searched_hours,
                departure_time=candidate,
                route_id=ROUTE_IDS[i],
                wait_min=shift.total_seconds() / 60,
                high_miles=round(summary.miles(RiskLevel.HIGH), 1),
            )
        candidate += SUGGEST_STEP
    return DepartureSuggestion(searched_hours=searched_hours)


def _checkpoints(
    plan: _RoutePlan,
    series: dict[weather.GridKey, weather.HourlySeries],
    load_lb: float,
    storms: list[StormScenario],
    shift: timedelta = timedelta(0),
) -> list[Checkpoint]:
    """The plan's checkpoints with weather and risk, for a departure ``shift`` later."""
    analyzed: list[Checkpoint] = []
    for loc in plan.locations:
        if shift:
            loc = replace(loc, eta=loc.eta + shift)
        hourly = weather.series_for(series, (loc.lng, loc.lat))
        forecast_time, sample = weather.sample_at(hourly, loc.eta)
        if storms:
            sample = apply_storm(
                sample, strongest_intensity(storms, loc.lat, loc.lng, forecast_time)
            )
        sample = weather.at_report_precision(sample)
        analyzed.append(Checkpoint(loc, forecast_time, sample, risk.assess(sample, load_lb)))
    return analyzed


def _analyze_route(
    route_id: str,
    plan: _RoutePlan,
    series: dict[weather.GridKey, weather.HourlySeries],
    load_lb: float,
    departure: datetime,
    storms: list[StormScenario],
) -> AnalyzedRoute:
    analyzed = _checkpoints(plan, series, load_lb, storms)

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
