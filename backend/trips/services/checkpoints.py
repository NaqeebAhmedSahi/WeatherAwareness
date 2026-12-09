"""Checkpoint placement along a route + truck ETAs (pure).

Timing model: the provider's per-segment durations are for cars, so each segment is slowed to
the truck's speed cap where needed, and HOS rests (``hos.plan_rests``) are inserted on the
driving clock. All datetimes produced here are UTC.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone

from .domain import CheckpointLocation, LngLat, RestStop, RouteGeometry, TimelinePoint
from .geo import METERS_PER_MILE, haversine_mi, locate_along, points_at_miles
from .hos import PlannedRest, wall_clock_offset
from .scoring import attribute_segments

# A final leg shorter than this share of the interval is merged into the previous one.
_SLIVER_FRACTION = 0.2


def truck_timeline(route: RouteGeometry, max_speed_mph: float) -> list[TimelinePoint]:
    """Cumulative (mile, truck driving seconds) at every vertex of ``route.coordinates``.

    Each segment's truck duration = max(provider duration, segment distance / max_speed_mph).
    If the provider's per-segment lists are shorter than the geometry, missing distances fall
    back to haversine and missing durations to the speed cap alone; negative or NaN provider
    values count as 0.
    """
    if max_speed_mph <= 0:
        raise ValueError("max_speed_mph must be positive.")
    coords = route.coordinates
    if not coords:
        return []
    distances, durations = route.segment_distance_m, route.segment_duration_s
    timeline = [TimelinePoint(mile=0.0, drive_seconds=0.0)]
    mile = seconds = 0.0
    for i in range(len(coords) - 1):
        if i < len(distances):
            segment_mi = _non_negative(distances[i]) / METERS_PER_MILE
        else:
            segment_mi = haversine_mi(coords[i], coords[i + 1])
        provider_s = _non_negative(durations[i]) if i < len(durations) else 0.0
        mile += segment_mi
        seconds += max(provider_s, segment_mi / max_speed_mph * 3600.0)
        timeline.append(TimelinePoint(mile=mile, drive_seconds=seconds))
    return timeline


def place_checkpoint_miles(total_mi: float, interval_mi: float) -> list[float]:
    """0, N, 2N, … plus ``total_mi``; drop the last regular mark if it is within 20 % of N
    of the destination. Total < N → [0, total]. Total == 0 → [0]."""
    if interval_mi <= 0:
        raise ValueError("interval_mi must be positive.")
    if total_mi <= 0:
        return [0.0]
    marks = [float(k * interval_mi) for k in range(int(total_mi // interval_mi) + 1)]
    if len(marks) > 1 and total_mi - marks[-1] <= _SLIVER_FRACTION * interval_mi:
        marks.pop()  # also removes a mark sitting exactly on the destination
    return [*marks, float(total_mi)]


def build_checkpoints(
    coords: Sequence[LngLat],
    timeline: Sequence[TimelinePoint],
    interval_mi: float,
    departure: datetime,
    rests: list[PlannedRest],
) -> list[CheckpointLocation]:
    """Checkpoints with interpolated position, driving seconds, wall-clock ETA (HOS-aware via
    ``rests``; pass [] to disable) and nearest-checkpoint segment bounds.

    ``departure`` must be timezone-aware; ETAs are returned in UTC and never decrease.
    """
    _require_same_length(coords, timeline)
    departure_utc = _as_utc(departure)
    cum_miles = [p.mile for p in timeline]
    drive_seconds = [p.drive_seconds for p in timeline]
    total_mi = cum_miles[-1]
    miles = place_checkpoint_miles(total_mi, interval_mi)
    positions = points_at_miles(coords, cum_miles, miles)
    seconds_at = _interpolate(cum_miles, drive_seconds, miles)
    segments = attribute_segments(miles, total_mi)
    return [
        CheckpointLocation(
            index=i,
            mile=mile,
            lat=lat,
            lng=lng,
            drive_seconds=seconds,
            eta=departure_utc + timedelta(seconds=wall_clock_offset(seconds, rests)),
            segment_start_mi=start,
            segment_end_mi=end,
        )
        for i, (mile, (lng, lat), seconds, (start, end)) in enumerate(
            zip(miles, positions, seconds_at, segments)
        )
    ]


def locate_rests(
    coords: Sequence[LngLat],
    timeline: Sequence[TimelinePoint],
    rests: list[PlannedRest],
    departure: datetime,
) -> list[RestStop]:
    """Turn planned rests (in driving seconds) into map positions and wall-clock windows.

    Rests are returned in driving order; one planned beyond the route's driving time is
    pinned to the destination.
    """
    if not rests:
        return []
    _require_same_length(coords, timeline)
    departure_utc = _as_utc(departure)
    ordered = sorted(rests, key=lambda r: r.at_drive_seconds)
    cum_miles = [p.mile for p in timeline]
    drive_seconds = [p.drive_seconds for p in timeline]
    miles = _interpolate(drive_seconds, cum_miles, [r.at_drive_seconds for r in ordered])
    positions = points_at_miles(coords, cum_miles, miles)
    stops: list[RestStop] = []
    for rest, mile, (lng, lat) in zip(ordered, miles, positions):
        start = departure_utc + timedelta(seconds=wall_clock_offset(rest.at_drive_seconds, rests))
        stops.append(
            RestStop(
                kind=rest.kind,
                mile=mile,
                lat=lat,
                lng=lng,
                start_time=start,
                end_time=start + timedelta(seconds=rest.duration_s),
            )
        )
    return stops


def _interpolate(xs: Sequence[float], ys: Sequence[float], queries: Sequence[float]) -> list[float]:
    """Piecewise-linear y at each ascending x query (``xs`` non-decreasing; clamped)."""
    return [
        ys[j] if t == 0.0 else ys[j] + t * (ys[j + 1] - ys[j]) for j, t in locate_along(xs, queries)
    ]


def _non_negative(value: float) -> float:
    return value if value > 0 else 0.0  # NaN compares False → 0


def _require_same_length(coords: Sequence[LngLat], timeline: Sequence[TimelinePoint]) -> None:
    if not coords or len(coords) != len(timeline):
        raise ValueError("coords and timeline must be non-empty and the same length.")


def _as_utc(moment: datetime) -> datetime:
    if moment.tzinfo is None or moment.utcoffset() is None:
        raise ValueError("departure must be timezone-aware.")
    return moment.astimezone(timezone.utc)
