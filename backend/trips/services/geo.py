"""Geometry helpers (pure). Coordinates are (lng, lat) tuples.

Distances use a spherical Earth (haversine), which is well within the accuracy of road
geometry for routing purposes. Nothing here handles routes crossing the antimeridian — the
app routes within North America.
"""

from __future__ import annotations

import heapq
import itertools
import math
from collections import defaultdict
from collections.abc import Iterable, Sequence

from .domain import LngLat

EARTH_RADIUS_MI = 3958.7613
METERS_PER_MILE = 1609.344
MI_PER_DEG_LAT = math.pi * EARTH_RADIUS_MI / 180.0  # ≈ 69.09 mi per degree of latitude


def haversine_mi(a: LngLat, b: LngLat) -> float:
    lng1, lat1 = a
    lng2, lat2 = b
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    h = (
        math.sin((phi2 - phi1) / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    )
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(h)))


def decode_polyline(encoded: str, precision: int = 6) -> list[LngLat]:
    """Decode a Google-encoded polyline (OSRM ``geometries=polyline6`` → precision 6)."""
    factor = 10**precision
    coords: list[LngLat] = []
    index = lat = lng = 0
    while index < len(encoded):
        d_lat, index = _read_polyline_value(encoded, index)
        d_lng, index = _read_polyline_value(encoded, index)
        lat += d_lat
        lng += d_lng
        coords.append((lng / factor, lat / factor))
    return coords


def _read_polyline_value(encoded: str, index: int) -> tuple[int, int]:
    """One zig-zag varint (5-bit chunks offset by 63); returns (value, next index)."""
    result = shift = 0
    while True:
        if index >= len(encoded):
            raise ValueError("Malformed encoded polyline (truncated value).")
        chunk = ord(encoded[index]) - 63
        index += 1
        result |= (chunk & 0x1F) << shift
        shift += 5
        if chunk < 0x20:
            break
    return (~(result >> 1) if result & 1 else result >> 1), index


def cumulative_miles(coords: Sequence[LngLat]) -> list[float]:
    """Cumulative distance in miles at every vertex (first = 0.0)."""
    out: list[float] = []
    total = 0.0
    for i, point in enumerate(coords):
        if i:
            total += haversine_mi(coords[i - 1], point)
        out.append(total)
    return out


def locate_along(cum: Sequence[float], queries: Iterable[float]) -> list[tuple[int, float]]:
    """For each query on the non-decreasing sequence ``cum``, return ``(j, t)`` such that the
    query lies at fraction ``t`` of the way from ``cum[j]`` to ``cum[j + 1]``.

    A query that lands exactly on an element gets ``(that index, 0.0)``, so callers can return
    the vertex value itself instead of an interpolation that may be off by rounding; ``t == 0``
    is the only case where ``j`` may be the last index. Queries must be ascending and are
    clamped into ``[cum[0], cum[-1]]``; zero-length spans resolve to their first index.
    One forward walk: O(len(cum) + len(queries)).
    """
    out: list[tuple[int, float]] = []
    query_list = list(queries)
    if not query_list:
        return out
    if not cum:
        raise ValueError("Cannot locate positions on an empty sequence.")
    last = len(cum) - 1
    j = 0
    previous = -math.inf
    for query in query_list:
        if query < previous:
            raise ValueError("Queries must be in ascending order.")
        previous = query
        q = min(max(query, cum[0]), cum[last])
        while j < last - 1 and cum[j + 1] < q:
            j += 1
        if last == 0 or q <= cum[j]:
            out.append((j, 0.0))
        elif q >= cum[j + 1]:
            out.append((j + 1, 0.0))
        else:
            out.append((j, (q - cum[j]) / (cum[j + 1] - cum[j])))
    return out


def points_at_miles(
    coords: Sequence[LngLat], cum_miles: Sequence[float], miles: Sequence[float]
) -> list[LngLat]:
    """Interpolated positions at each requested mile marker (``miles`` ascending). O(n + k).

    Markers outside ``[0, total]`` are clamped to the route's ends.
    """
    if len(coords) != len(cum_miles):
        raise ValueError("coords and cum_miles must have the same length.")
    out: list[LngLat] = []
    for j, t in locate_along(cum_miles, miles):
        if t == 0.0:
            out.append(coords[j])
        else:
            (lng1, lat1), (lng2, lat2) = coords[j], coords[j + 1]
            out.append((lng1 + t * (lng2 - lng1), lat1 + t * (lat2 - lat1)))
    return out


def simplify(coords: Sequence[LngLat], tolerance_deg: float) -> list[LngLat]:
    """Douglas–Peucker (iterative). Always keeps first and last vertex.

    Distances are planar in degrees (good enough for display thinning) and measured to the
    chord *segment*, so hairpins whose apex projects past an endpoint are still kept. An
    explicit stack replaces recursion because routes can have 30k+ vertices. A tolerance ≤ 0
    removes only exactly collinear or duplicate vertices.
    """
    if len(coords) <= 2:
        return list(coords)
    xs, ys = [c[0] for c in coords], [c[1] for c in coords]
    threshold_sq = tolerance_deg * tolerance_deg if tolerance_deg > 0 else 0.0
    keep = [False] * len(coords)
    keep[0] = keep[-1] = True
    stack = [(0, len(coords) - 1)]
    while stack:
        first, last = stack.pop()
        if last - first < 2:
            continue
        index, dist_sq = _farthest_from_chord(xs, ys, first, last)
        if dist_sq > threshold_sq:
            keep[index] = True
            stack += [(first, index), (index, last)]
    return [c for c, kept in zip(coords, keep) if kept]


def simplify_to_max_points(coords: Sequence[LngLat], max_points: int = 800) -> list[LngLat]:
    """Simplify with the smallest tolerance that yields ≤ ``max_points`` vertices.

    Rather than binary-searching the tolerance (a full Douglas–Peucker pass per probe), splits
    are made best-first: a heap always yields the split that survives the highest tolerance
    (its distance, capped by its parent's because Douglas–Peucker is not monotone), so
    stopping after ``max_points - 2`` splits is exactly lowering the tolerance until the budget
    is reached. When several splits tie at the cut-off they are admitted in split order until
    the budget is full — a strict tolerance would drop the whole tie group, which on regular
    zig-zags can collapse the line to its two endpoints.
    """
    if max_points < 2:
        raise ValueError("max_points must be at least 2 (first and last vertex).")
    if len(coords) <= max_points:
        return list(coords)
    xs, ys = [c[0] for c in coords], [c[1] for c in coords]
    keep = [False] * len(coords)
    keep[0] = keep[-1] = True
    heap: list[
        tuple[float, int, int, int, int]
    ] = []  # (-survival tolerance, order, first, split, last)
    order = itertools.count()

    def push(first: int, last: int, cap: float) -> None:
        if last - first >= 2:
            index, dist_sq = _farthest_from_chord(xs, ys, first, last)
            survival = min(math.sqrt(dist_sq), cap)
            if survival > 0:
                heapq.heappush(heap, (-survival, next(order), first, index, last))

    push(0, len(coords) - 1, math.inf)
    for _ in range(max_points - 2):
        if not heap:
            break
        neg_survival, _, first, index, last = heapq.heappop(heap)
        keep[index] = True
        push(first, index, -neg_survival)
        push(index, last, -neg_survival)
    return [c for c, kept in zip(coords, keep) if kept]


def _farthest_from_chord(
    xs: list[float], ys: list[float], first: int, last: int
) -> tuple[int, float]:
    """Index strictly between ``first`` and ``last`` farthest from their chord *segment*, and its
    squared distance (planar).

    This dominates simplification time, so it is written as list comprehensions, several
    times faster than an explicit loop in CPython: perpendicular distance for every vertex,
    then a fix-up for the few that project past an end of the chord.
    """
    ax, ay, bx, by = xs[first], ys[first], xs[last], ys[last]
    dx, dy = bx - ax, by - ay
    length_sq = dx * dx + dy * dy
    seg_x, seg_y = xs[first + 1 : last], ys[first + 1 : last]
    if length_sq == 0.0:  # closed loop: measure to the shared endpoint
        dist_sq = [(x - ax) ** 2 + (y - ay) ** 2 for x, y in zip(seg_x, seg_y)]
        best = max(dist_sq)
        return first + 1 + dist_sq.index(best), best
    scaled = [((x - ax) * dy - (y - ay) * dx) ** 2 for x, y in zip(seg_x, seg_y)]  # dist² × length²
    dots = [(x - ax) * dx + (y - ay) * dy for x, y in zip(seg_x, seg_y)]
    if min(dots) < 0.0 or max(dots) > length_sq:
        for i in [i for i, dot in enumerate(dots) if dot < 0.0 or dot > length_sq]:
            ex, ey = (ax, ay) if dots[i] < 0.0 else (bx, by)
            scaled[i] = ((seg_x[i] - ex) ** 2 + (seg_y[i] - ey) ** 2) * length_sq
    best = max(scaled)
    return first + 1 + scaled.index(best), best / length_sq


def _segment_dist_sq(px: float, py: float, dx: float, dy: float, length_sq: float) -> float:
    """Squared distance from p to the segment (0,0)–(dx,dy), all relative to the segment start."""
    t = 0.0 if length_sq == 0.0 else max(0.0, min(1.0, (px * dx + py * dy) / length_sq))
    ex, ey = px - t * dx, py - t * dy
    return ex * ex + ey * ey


def bounds(coord_lists: Iterable[Sequence[LngLat]]) -> tuple[float, float, float, float]:
    """(min_lng, min_lat, max_lng, max_lat) over all coordinates."""
    min_lng = min_lat = math.inf
    max_lng = max_lat = -math.inf
    for coords in coord_lists:
        for lng, lat in coords:
            min_lng, max_lng = min(min_lng, lng), max(max_lng, lng)
            min_lat, max_lat = min(min_lat, lat), max(max_lat, lat)
    if min_lng == math.inf:
        raise ValueError("bounds() needs at least one coordinate.")
    return (min_lng, min_lat, max_lng, max_lat)


def destination_point(origin: LngLat, bearing_deg: float, distance_mi: float) -> LngLat:
    """Point reached travelling ``distance_mi`` from ``origin`` on initial ``bearing_deg``.

    A negative distance travels the reverse bearing (used to move a storm backwards in time).
    """
    lng, lat = origin
    angular = distance_mi / EARTH_RADIUS_MI
    theta = math.radians(bearing_deg)
    phi1, lambda1 = math.radians(lat), math.radians(lng)
    sin_phi2 = math.sin(phi1) * math.cos(angular) + math.cos(phi1) * math.sin(angular) * math.cos(
        theta
    )
    phi2 = math.asin(max(-1.0, min(1.0, sin_phi2)))
    lambda2 = lambda1 + math.atan2(
        math.sin(theta) * math.sin(angular) * math.cos(phi1),
        math.cos(angular) - math.sin(phi1) * sin_phi2,
    )
    return ((math.degrees(lambda2) + 540.0) % 360.0 - 180.0, math.degrees(phi2))


def bearing_deg(a: LngLat, b: LngLat) -> float:
    """Initial great-circle bearing from a to b in degrees [0, 360)."""
    phi1, phi2 = math.radians(a[1]), math.radians(b[1])
    d_lambda = math.radians(b[0] - a[0])
    theta = math.atan2(
        math.sin(d_lambda) * math.cos(phi2),
        math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lambda),
    )
    return (math.degrees(theta) + 360.0) % 360.0


def distance_to_polyline_mi(point: LngLat, coords: Sequence[LngLat]) -> float:
    """Shortest distance from ``point`` to the polyline (local equirectangular approx.).

    The projection is centred on ``point``, so the error is negligible for the short distances
    this is used for. Returns ``inf`` for an empty polyline.
    """
    if not coords:
        return math.inf
    lng0, lat0 = point
    kx = MI_PER_DEG_LAT * math.cos(math.radians(lat0))
    projected = [((lng - lng0) * kx, (lat - lat0) * MI_PER_DEG_LAT) for lng, lat in coords]
    if len(projected) == 1:
        return math.hypot(*projected[0])
    return math.sqrt(
        min(
            _origin_to_segment_sq(ax, ay, bx, by)
            for (ax, ay), (bx, by) in itertools.pairwise(projected)
        )
    )


def _origin_to_segment_sq(ax: float, ay: float, bx: float, by: float) -> float:
    """Squared distance from (0, 0) to segment a–b (planar)."""
    dx, dy = bx - ax, by - ay
    return _segment_dist_sq(-ax, -ay, dx, dy, dx * dx + dy * dy)


def overlap_fraction(
    candidate: Sequence[LngLat],
    reference: Sequence[LngLat],
    threshold_mi: float = 0.5,
    sample_every_mi: float = 1.0,
) -> float:
    """Share (0–1) of ``candidate``'s length lying within ``threshold_mi`` of ``reference``.

    The candidate is cut into equal pieces of at most ``sample_every_mi`` and each piece's
    midpoint is tested, so every sample stands for the same length. The reference is bucketed
    into a grid (spatial hash) so each test only looks at nearby segments.
    Must be fast (spatial hash): < 50 ms for two 1,000-mile routes.
    """
    if threshold_mi <= 0 or sample_every_mi <= 0:
        raise ValueError("threshold_mi and sample_every_mi must be positive.")
    if not candidate or not reference:
        return 0.0
    samples = _resample_midpoints(candidate, sample_every_mi)
    index = _SegmentGrid(reference, threshold_mi, max_abs_lat=max(abs(lat) for _, lat in samples))
    return sum(1 for point in samples if index.is_within(point)) / len(samples)


def _resample_midpoints(coords: Sequence[LngLat], step_mi: float) -> list[LngLat]:
    cum = cumulative_miles(coords)
    total = cum[-1]
    if total == 0:
        return [coords[0]]
    pieces = math.ceil(total / step_mi)
    return points_at_miles(coords, cum, [(i + 0.5) * total / pieces for i in range(pieces)])


_Segment = tuple[float, float, float, float]  # lng1, lat1, lng2, lat2


class _SegmentGrid:
    """Spatial hash of a polyline's segments for "is this point within X miles?" queries.

    Cells are at least ``threshold_mi`` wide at every query point (the longitude size uses the
    highest query latitude), so any segment within the threshold of a point lies in the point's
    cell or one of its 8 neighbours. A segment is filed under every cell its bounding box
    touches; long segments are first cut into cell-sized pieces so each piece touches ≤ 2×2.
    """

    def __init__(self, coords: Sequence[LngLat], threshold_mi: float, max_abs_lat: float) -> None:
        self._threshold_sq = threshold_mi * threshold_mi
        self._cell_lat = threshold_mi / MI_PER_DEG_LAT
        self._cell_lng = threshold_mi / (
            MI_PER_DEG_LAT * math.cos(math.radians(min(max_abs_lat, 89.0)))
        )
        self._cells: defaultdict[tuple[int, int], list[_Segment]] = defaultdict(list)
        points = list(coords) if len(coords) > 1 else [coords[0], coords[0]]
        rows = [math.floor(lat / self._cell_lat) for _, lat in points]
        cols = [math.floor(lng / self._cell_lng) for lng, _ in points]
        for i in range(len(points) - 1):
            (lng1, lat1), (lng2, lat2) = points[i], points[i + 1]
            if (
                abs(rows[i] - rows[i + 1]) <= 1 and abs(cols[i] - cols[i + 1]) <= 1
            ):  # the usual case
                self._file((lng1, lat1, lng2, lat2), rows[i], cols[i], rows[i + 1], cols[i + 1])
                continue
            d_lng, d_lat = lng2 - lng1, lat2 - lat1
            pieces = math.ceil(max(abs(d_lng) / self._cell_lng, abs(d_lat) / self._cell_lat))
            for k in range(pieces):
                lng_a, lat_a = lng1 + d_lng * k / pieces, lat1 + d_lat * k / pieces
                lng_b, lat_b = lng1 + d_lng * (k + 1) / pieces, lat1 + d_lat * (k + 1) / pieces
                self._file(
                    (lng_a, lat_a, lng_b, lat_b),
                    *self._row_col(lng_a, lat_a),
                    *self._row_col(lng_b, lat_b),
                )

    def _row_col(self, lng: float, lat: float) -> tuple[int, int]:
        return math.floor(lat / self._cell_lat), math.floor(lng / self._cell_lng)

    def _file(self, segment: _Segment, row_a: int, col_a: int, row_b: int, col_b: int) -> None:
        for row in range(min(row_a, row_b), max(row_a, row_b) + 1):
            for col in range(min(col_a, col_b), max(col_a, col_b) + 1):
                self._cells[(row, col)].append(segment)

    def is_within(self, point: LngLat) -> bool:
        lng0, lat0 = point
        kx = MI_PER_DEG_LAT * math.cos(math.radians(lat0))  # local projection centred on the point
        row, col = self._row_col(lng0, lat0)
        for d_row in (-1, 0, 1):
            for d_col in (-1, 0, 1):
                for lng1, lat1, lng2, lat2 in self._cells.get((row + d_row, col + d_col), ()):
                    dist_sq = _origin_to_segment_sq(
                        (lng1 - lng0) * kx,
                        (lat1 - lat0) * MI_PER_DEG_LAT,
                        (lng2 - lng0) * kx,
                        (lat2 - lat0) * MI_PER_DEG_LAT,
                    )
                    if dist_sq <= self._threshold_sq:
                        return True
        return False
