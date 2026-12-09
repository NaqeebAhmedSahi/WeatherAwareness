"""Route alternatives from OSRM, diversified to three visibly distinct real-road options.

The public OSRM server often returns only one or two alternatives. When it does, we look
for more *real* roads (geometry always comes from OSRM, never synthesised):

1. **Via points** offset perpendicular to the origin→destination line (10, then 20, then
   30 % of the straight-line distance; at ½, ⅓ and ⅔ of the way; the side with fewer
   routes first), routed origin → via → destination.
2. **Leg combinations**: alternatives for origin → M and M → destination, where M is the
   midpoint of an existing route, joined at M.

A via that snaps onto a side road produces an out-and-back spur; the spur is trimmed (what
remains is still OSRM road geometry). A candidate is then accepted only if it is at most
``MAX_DURATION_RATIO`` × the fastest route's duration, overlaps every accepted route by at
most ``MAX_OVERLAP`` (share of its length within ``OVERLAP_THRESHOLD_MI``), and does not loop
back on itself at the via/junction point. At most ``MAX_OSRM_CALLS`` sequential requests per
trip; results are cached for 6 h.
"""

from __future__ import annotations

import logging
import math
import time
from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field

from django.conf import settings
from django.core.cache import cache

from . import geo
from .domain import LngLat, Place, RouteGeometry, RouteSource
from .errors import NoRoute, RoutingUnavailable
from .geo import METERS_PER_MILE
from .http import get_json

logger = logging.getLogger(__name__)

MAX_ROUTES = 3
MAX_OSRM_CALLS = 8
COMBINED_CALLS = 2  # calls reserved for one leg-combination attempt
MAX_DURATION_RATIO = 1.35
MAX_OVERLAP = 0.80
OVERLAP_THRESHOLD_MI = 0.5
VIA_FRACTIONS = (0.5, 1 / 3, 2 / 3)
VIA_OFFSETS = (0.10, 0.20, 0.30)
MIN_DIVERSIFY_MI = 3.0  # below this straight-line distance alternatives are meaningless
# A via point this close to an existing route would just snap back onto it (no call made).
VIA_SKIP_FRACTION_OF_OFFSET = 0.35
# Out-and-back spurs at the via/junction vertex are trimmed; tight loops are rejected.
SPUR_TOLERANCE_MI = 0.06  # ~100 m: both carriageways of a divided road count as "same road"
SPUR_STEP_MI = 0.05
MIN_TRIM_MI = 0.1
# Snap via points only onto roads running within ±60° of the trip direction: far fewer
# dead-end snaps (measured: 7/8 benchmark trips reach 3 routes vs 6/8 without).
VIA_BEARING_RANGE = 60
LOOP_WINDOW_MI = 2.0  # the ±2 mi of road around the via must actually travel somewhere …
MIN_LOOP_SPAN_FRACTION = 0.25  # … at least 25 % of the 4 mi path as the crow flies
LABEL_MIN_SHARE = 0.05  # a road must carry ≥ 5 % of the distance to appear in the via label
CACHE_TTL_S = 6 * 3600
OSRM_SERVICE = "The routing service (OSRM)"


@dataclass
class _Candidate:
    route: RouteGeometry
    ref_m: dict[str, float] = field(default_factory=dict)  # road ref → metres driven on it
    name_m: dict[str, float] = field(default_factory=dict)  # road name → metres
    junction_index: int | None = None  # vertex where the via/junction point sits
    simplified: list[LngLat] | None = field(default=None, repr=False, compare=False)


class _BudgetExhausted(Exception):
    pass


def get_routes(
    origin: Place, destination: Place, max_routes: int = MAX_ROUTES
) -> tuple[list[RouteGeometry], list[str]]:
    """Up to ``max_routes`` distinct routes (primary/fastest first) plus user-facing warnings.

    Raises ``NoRoute`` when OSRM finds nothing drivable, ``RoutingUnavailable`` on provider
    errors for the primary request (failures while diversifying only reduce the route count).
    """
    key = (
        f"routes:v2:{origin.lng:.4f},{origin.lat:.4f};"
        f"{destination.lng:.4f},{destination.lat:.4f}:{max_routes}"
    )
    cached = cache.get(key)
    if cached is not None:
        return cached

    started = time.perf_counter()
    client = _Osrm(MAX_OSRM_CALLS)
    o: LngLat = (origin.lng, origin.lat)
    d: LngLat = (destination.lng, destination.lat)

    primary = client.route([o, d], alternatives=True, source="osrm_alternative")
    accepted: list[_Candidate] = [primary[0]]
    for alt in primary[1:]:
        if len(accepted) < max_routes and _rejection(alt, accepted) is None:
            accepted.append(alt)

    provider_error = False
    if len(accepted) < max_routes and geo.haversine_mi(o, d) >= MIN_DIVERSIFY_MI:
        try:
            _diversify_with_via_points(client, o, d, accepted, max_routes)
            _diversify_with_leg_combinations(client, o, d, accepted, max_routes)
        except _BudgetExhausted:
            pass
        except (RoutingUnavailable, NoRoute) as exc:
            # The primary routes are fine; just stop asking a struggling server for more.
            provider_error = isinstance(exc, RoutingUnavailable)
            logger.warning("Stopped diversifying after a provider error: %s", exc)

    accepted = accepted[:1] + sorted(accepted[1:], key=lambda c: c.route.duration_s)
    for cand, label in zip(accepted, _via_labels(accepted)):
        cand.route.via = label

    warnings: list[str] = []
    if len(accepted) < max_routes and provider_error:
        # Not a fact about the road network — the routing server stopped answering mid-way.
        warnings.append(
            f"Only {len(accepted)} of {max_routes} routes could be fetched — the routing "
            "service is busy. Try again in a minute for more options."
        )
    elif len(accepted) < max_routes:
        warnings.append(
            "Only 1 drivable route exists for this trip — showing it."
            if len(accepted) == 1
            else f"Only {len(accepted)} distinct routes exist for this trip — showing both."
            if len(accepted) == 2
            else f"Only {len(accepted)} distinct routes exist for this trip."
        )

    routes = [c.route for c in accepted]
    logger.info(
        "routing %s → %s: %d route(s) [%s] in %d OSRM call(s), %.0f ms",
        origin.label,
        destination.label,
        len(routes),
        ", ".join(f"{r.source}:{r.distance_m / METERS_PER_MILE:.0f}mi" for r in routes),
        client.calls,
        (time.perf_counter() - started) * 1000,
    )
    result = (routes, warnings)
    if not provider_error:  # never cache a result degraded by a provider outage
        cache.set(key, result, CACHE_TTL_S)
    return result


# --------------------------------------------------------------------------- OSRM client


class _Osrm:
    """Sequential OSRM ``/route`` client with a per-trip call budget."""

    def __init__(self, max_calls: int):
        self.max_calls = max_calls
        self.calls = 0

    @property
    def remaining(self) -> int:
        return self.max_calls - self.calls

    def route(
        self,
        points: Sequence[LngLat],
        *,
        alternatives: bool,
        source: RouteSource,
        continue_straight: bool | None = None,
        bearings: str | None = None,
    ) -> list[_Candidate]:
        if self.calls >= self.max_calls:
            raise _BudgetExhausted()
        self.calls += 1
        coords = ";".join(f"{lng:.6f},{lat:.6f}" for lng, lat in points)
        params = {
            "alternatives": "3" if alternatives else "false",
            "overview": "full",
            "geometries": "polyline6",
            "steps": "true",
            "annotations": "distance,duration",
        }
        if continue_straight is not None:
            params["continue_straight"] = "true" if continue_straight else "false"
        if bearings:
            params["bearings"] = bearings
        data = get_json(
            f"{settings.OSRM_BASE_URL.rstrip('/')}/route/v1/driving/{coords}",
            params,
            error_cls=RoutingUnavailable,
            service=OSRM_SERVICE,
            passthrough_statuses=(400,),
        )
        code = data.get("code") if isinstance(data, dict) else None
        if code in ("NoRoute", "NoSegment"):
            raise NoRoute()
        if code != "Ok":
            logger.warning("OSRM answered code=%r: %s", code, str(data)[:300])
            raise RoutingUnavailable()
        routes = data.get("routes") or []
        if not routes:
            raise NoRoute()
        try:
            return [parse_osrm_route(r, source) for r in routes]
        except (KeyError, TypeError, ValueError, IndexError) as exc:
            logger.exception("Unexpected OSRM route payload")
            raise RoutingUnavailable() from exc


def parse_osrm_route(data: dict, source: RouteSource) -> _Candidate:
    """Decode one OSRM route (``overview=full``, ``polyline6``, steps + annotations).

    Per-leg annotations are concatenated: the overview shares each via vertex between legs,
    so N overview vertices ↔ Σ legs' annotation lengths = N − 1 segments (verified against
    the live server). If a payload ever disagrees, segment values are rebuilt from the
    geometry so the arrays stay consistent.
    """
    coords = geo.decode_polyline(data["geometry"], 6)
    legs = data.get("legs") or []
    seg_d: list[float] = []
    seg_t: list[float] = []
    leg_ends: list[int] = []
    for leg in legs:
        annotation = leg.get("annotation") or {}
        seg_d.extend(float(v) for v in annotation.get("distance") or [])
        durations = [float(v) for v in annotation.get("duration") or []]
        # Annotation durations leave out turn penalties (~1–2 % of a leg). Spread the leg's
        # remainder proportionally so segment times add up to OSRM's leg duration and ETAs
        # aren't systematically early.
        annotated_s, leg_s = sum(durations), float(leg.get("duration") or 0.0)
        if annotated_s > 0 and leg_s > 0:
            durations = [v * leg_s / annotated_s for v in durations]
        seg_t.extend(durations)
        leg_ends.append(len(seg_d))

    distance_m = float(data["distance"])
    duration_s = float(data["duration"])
    junction: int | None = leg_ends[0] if len(leg_ends) == 2 else None
    if len(coords) < 2:
        raise ValueError("route geometry has fewer than 2 points")
    if len(seg_d) != len(coords) - 1 or len(seg_t) != len(seg_d):
        logger.warning(
            "OSRM annotations (%d/%d) do not match geometry (%d vertices); rebuilding",
            len(seg_d),
            len(seg_t),
            len(coords),
        )
        seg_d, seg_t = _segments_from_geometry(coords, distance_m, duration_s)
        junction = None

    ref_m: dict[str, float] = defaultdict(float)
    name_m: dict[str, float] = defaultdict(float)
    for leg in legs:
        for step in leg.get("steps") or []:
            dist = float(step.get("distance") or 0.0)
            ref = (step.get("ref") or "").split(";")[0].strip()
            name = (step.get("name") or "").strip()
            if ref:
                ref_m[ref] += dist
            if name:
                name_m[name] += dist

    route = RouteGeometry(
        coordinates=coords,
        segment_distance_m=seg_d,
        segment_duration_s=seg_t,
        distance_m=distance_m,
        duration_s=duration_s,
        source=source,
    )
    return _Candidate(route=route, ref_m=dict(ref_m), name_m=dict(name_m), junction_index=junction)


def _segments_from_geometry(
    coords: Sequence[LngLat], distance_m: float, duration_s: float
) -> tuple[list[float], list[float]]:
    seg_d = [geo.haversine_mi(a, b) * METERS_PER_MILE for a, b in zip(coords, coords[1:])]
    total = sum(seg_d) or 1.0
    scale_d = distance_m / total if distance_m > 0 else 1.0
    seg_d = [v * scale_d for v in seg_d]
    seconds_per_m = duration_s / (sum(seg_d) or 1.0)
    return seg_d, [v * seconds_per_m for v in seg_d]


# --------------------------------------------------------------------------- acceptance


def _rejection(cand: _Candidate, accepted: Sequence[_Candidate]) -> str | None:
    """``None`` if ``cand`` may join ``accepted``; otherwise a short reason (for logs)."""
    fastest = min(c.route.duration_s for c in accepted)
    if cand.route.duration_s > MAX_DURATION_RATIO * fastest:
        return f"too slow ({cand.route.duration_s / max(fastest, 1):.2f}× fastest)"
    if cand.junction_index is not None and loops_at(cand.route.coordinates, cand.junction_index):
        return "loops back at the via point"
    for other in accepted:
        share = geo.overlap_fraction(
            cand.route.coordinates, other.route.coordinates, threshold_mi=OVERLAP_THRESHOLD_MI
        )
        if share > MAX_OVERLAP:
            return f"{share:.0%} overlap with an accepted route"
    return None


def spur_length_mi(
    coords: Sequence[LngLat], index: int, cum: Sequence[float] | None = None
) -> float:
    """Length of an out-and-back excursion ending at vertex ``index``.

    Walks the same distance backwards and forwards from the vertex; while both walkers stay
    within ``SPUR_TOLERANCE_MI`` of each other (both carriageways of a divided road count as
    the same road) the route is retracing itself.
    """
    if index <= 0 or index >= len(coords) - 1:
        return 0.0
    cum = cum if cum is not None else geo.cumulative_miles(coords)
    at = cum[index]
    reach = min(at, cum[-1] - at)
    spur, walked = 0.0, 0.0
    chunk = 40  # evaluate 2 mi at a time; most spurs end within the first chunk
    while walked + SPUR_STEP_MI <= reach:
        offsets = [walked + k * SPUR_STEP_MI for k in range(1, chunk + 1)]
        offsets = [s for s in offsets if s <= reach]
        before = geo.points_at_miles(coords, cum, [at - s for s in reversed(offsets)])[::-1]
        after = geo.points_at_miles(coords, cum, [at + s for s in offsets])
        for s, b, a in zip(offsets, before, after):
            if geo.haversine_mi(b, a) > SPUR_TOLERANCE_MI:
                return spur
            spur = s
        walked = offsets[-1]
    return spur


def trim_spur(cand: _Candidate) -> _Candidate:
    """Cut an out-and-back spur at the junction vertex (a via point that snapped onto a side
    road). What remains is still the provider's road geometry, minus the retraced part."""
    k = cand.junction_index
    if k is None:
        return cand
    route = cand.route
    coords = route.coordinates
    cum = geo.cumulative_miles(coords)
    spur = spur_length_mi(coords, k, cum)
    if spur < MIN_TRIM_MI:
        return cand
    at = cum[k]
    ib = k
    while ib > 0 and cum[ib] > at - spur:
        ib -= 1
    ia = k
    while ia < len(coords) - 1 and cum[ia] < at + spur:
        ia += 1
    bridge_m = geo.haversine_mi(coords[ib], coords[ia]) * METERS_PER_MILE
    removed_m = sum(route.segment_distance_m[ib:ia])
    removed_s = sum(route.segment_duration_s[ib:ia])
    bridge_s = bridge_m * (removed_s / removed_m) if removed_m > 0 else 0.0
    seg_d, seg_t = route.segment_distance_m, route.segment_duration_s
    trimmed = RouteGeometry(
        coordinates=list(coords[: ib + 1]) + list(coords[ia:]),
        segment_distance_m=list(seg_d[:ib]) + [bridge_m] + list(seg_d[ia:]),
        segment_duration_s=list(seg_t[:ib]) + [bridge_s] + list(seg_t[ia:]),
        distance_m=route.distance_m - removed_m + bridge_m,
        duration_s=route.duration_s - removed_s + bridge_s,
        source=route.source,
    )
    logger.debug("trimmed a %.2f mi spur at the via point", spur)
    return _Candidate(trimmed, cand.ref_m, cand.name_m, junction_index=ib)


def loops_at(coords: Sequence[LngLat], index: int) -> bool:
    """True if the ±``LOOP_WINDOW_MI`` of road around vertex ``index`` starts and ends less
    than ``MIN_LOOP_SPAN_FRACTION`` of its length apart (circling a block or an interchange
    to reach the via point instead of passing through it)."""
    if index <= 0 or index >= len(coords) - 1:
        return False
    cum = geo.cumulative_miles(coords)
    at = cum[index]
    window = min(LOOP_WINDOW_MI, at, cum[-1] - at)
    if window < 0.5:
        return False
    start, end = geo.points_at_miles(coords, cum, [at - window, at + window])
    return geo.haversine_mi(start, end) < MIN_LOOP_SPAN_FRACTION * 2 * window


# --------------------------------------------------------------------------- diversification


def _diversify_with_via_points(
    client: _Osrm, o: LngLat, d: LngLat, accepted: list[_Candidate], max_routes: int
) -> None:
    for via, heading in _via_points(o, d, accepted):
        if len(accepted) >= max_routes or client.remaining <= COMBINED_CALLS:
            return
        try:
            # U-turns allowed at the via so a side-road snap becomes a clean, trimmable spur
            # instead of a loop around the next block.
            cands = client.route(
                [o, via, d],
                alternatives=False,
                source="osrm_via",
                continue_straight=False,
                bearings=f";{round(heading) % 360},{VIA_BEARING_RANGE};",
            )
        except NoRoute:
            continue
        cand = trim_spur(cands[0])
        reason = _rejection(cand, accepted)
        logger.debug(
            "via %.4f,%.4f (%.0f mi, %.0f min) → %s",
            via[1],
            via[0],
            cand.route.distance_m / METERS_PER_MILE,
            cand.route.duration_s / 60,
            reason or "accepted",
        )
        if reason is None:
            accepted.append(cand)


def _via_points(
    o: LngLat, d: LngLat, accepted: Sequence[_Candidate]
) -> Iterator[tuple[LngLat, float]]:
    """Candidate via points, nearest offsets first (½ before ⅓ and ⅔ of the way), preferring
    the side with fewer routes so far. Lazily skips points so close to an accepted route that
    they would snap straight back onto it (saves an OSRM call)."""
    straight_mi = geo.haversine_mi(o, d)
    bearing = geo.bearing_deg(o, d)
    bases = []
    for fraction in VIA_FRACTIONS:
        base = geo.destination_point(o, bearing, straight_mi * fraction)
        bases.append((base, geo.bearing_deg(base, d)))
    for offset in VIA_OFFSETS:
        distance = straight_mi * offset
        for base, heading in bases:
            for side in sorted((1, -1), key=lambda s: _routes_on_side(accepted, o, d, s)):
                via = geo.destination_point(base, heading + 90 * side, distance)
                if any(
                    geo.distance_to_polyline_mi(via, _display(c))
                    < VIA_SKIP_FRACTION_OF_OFFSET * distance
                    for c in accepted
                ):
                    continue
                yield via, heading


def _routes_on_side(accepted: Sequence[_Candidate], o: LngLat, d: LngLat, side: int) -> int:
    """How many accepted routes bulge to ``side`` (+1 = right of o→d, −1 = left)."""
    count = 0
    kx = math.cos(math.radians((o[1] + d[1]) / 2))
    ux, uy = (d[0] - o[0]) * kx, d[1] - o[1]
    for cand in accepted[1:]:  # the primary route defines the corridor centre
        coords = _display(cand)
        mean_cross = sum(ux * (p[1] - o[1]) - uy * (p[0] - o[0]) * kx for p in coords) / len(coords)
        # cross > 0 → left of the direction of travel
        if (mean_cross < 0 and side == 1) or (mean_cross > 0 and side == -1):
            count += 1
    return count


def _diversify_with_leg_combinations(
    client: _Osrm, o: LngLat, d: LngLat, accepted: list[_Candidate], max_routes: int
) -> None:
    for ref in reversed(list(accepted)):
        if len(accepted) >= max_routes or client.remaining < 2:
            return
        cum = geo.cumulative_miles(ref.route.coordinates)
        (mid,) = geo.points_at_miles(ref.route.coordinates, cum, [cum[-1] / 2])
        try:
            firsts = client.route([o, mid], alternatives=True, source="osrm_combined")
            seconds = client.route([mid, d], alternatives=True, source="osrm_combined")
        except NoRoute:
            continue
        combos = sorted(
            (trim_spur(_join(a, b)) for a in firsts for b in seconds),
            key=lambda c: c.route.duration_s,
        )
        for cand in combos:
            if len(accepted) >= max_routes:
                return
            reason = _rejection(cand, accepted)
            logger.debug(
                "combined %.0f mi → %s",
                cand.route.distance_m / METERS_PER_MILE,
                reason or "accepted",
            )
            if reason is None:
                accepted.append(cand)


def _join(a: _Candidate, b: _Candidate) -> _Candidate:
    """Concatenate two half-routes that meet at the same snapped point."""
    ra, rb = a.route, b.route
    coords = list(ra.coordinates)
    seg_d = list(ra.segment_distance_m)
    seg_t = list(ra.segment_duration_s)
    if ra.coordinates[-1] != rb.coordinates[0]:  # snapped a few metres apart: bridge them
        gap_m = geo.haversine_mi(ra.coordinates[-1], rb.coordinates[0]) * METERS_PER_MILE
        coords.append(rb.coordinates[0])
        seg_d.append(gap_m)
        seg_t.append(gap_m / 10.0)  # ~22 mph for a few metres
    junction = len(coords) - 1
    coords.extend(rb.coordinates[1:])
    seg_d.extend(rb.segment_distance_m)
    seg_t.extend(rb.segment_duration_s)
    route = RouteGeometry(
        coordinates=coords,
        segment_distance_m=seg_d,
        segment_duration_s=seg_t,
        distance_m=ra.distance_m + rb.distance_m,
        duration_s=ra.duration_s + rb.duration_s,
        source="osrm_combined",
    )
    ref_m: dict[str, float] = defaultdict(float)
    name_m: dict[str, float] = defaultdict(float)
    for part in (a, b):
        for k, v in part.ref_m.items():
            ref_m[k] += v
        for k, v in part.name_m.items():
            name_m[k] += v
    return _Candidate(route, dict(ref_m), dict(name_m), junction_index=junction)


def _display(cand: _Candidate) -> list[LngLat]:
    """Lightweight geometry for proximity heuristics (computed once per candidate)."""
    if cand.simplified is None:
        cand.simplified = geo.simplify_to_max_points(cand.route.coordinates, 300)
    return cand.simplified


# --------------------------------------------------------------------------- via labels


def _ranked(tally: dict[str, float]) -> list[tuple[str, float]]:
    return sorted(tally.items(), key=lambda kv: (-kv[1], kv[0]))


def _top_label(cand: _Candidate) -> str:
    total = cand.route.distance_m or 1.0
    for tally in (cand.ref_m, cand.name_m):
        parts = [k for k, m in _ranked(tally) if m >= LABEL_MIN_SHARE * total][:2]
        if parts:
            return " · ".join(parts)
    return ""


def _via_labels(cands: Sequence[_Candidate]) -> list[str]:
    """Top-2 road refs per route (names if a route has no refs). When two routes would get
    the same label, later ones swap in their longest road that the others don't use."""
    labels = [_top_label(c) for c in cands]
    for i, cand in enumerate(cands):
        if labels[i] and labels[i] in labels[:i]:
            tally = cand.ref_m or cand.name_m
            used_elsewhere = {
                k
                for j, other in enumerate(cands)
                if j != i
                for k, m in (other.ref_m or other.name_m).items()
                if m >= METERS_PER_MILE
            }
            unique = [
                k for k, m in _ranked(tally) if k not in used_elsewhere and m >= 2 * METERS_PER_MILE
            ]
            if unique:
                labels[i] = f"{labels[i].split(' · ')[0]} · {unique[0]}"
    return labels
