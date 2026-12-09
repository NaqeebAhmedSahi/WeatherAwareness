"""Builders for provider-shaped payloads used with ``responses`` (no network).

* ``osrm_route`` / ``osrm_body`` — synthetic OSRM ``/route`` answers (polyline6 geometry,
  per-leg annotations and steps) from plain coordinate lists.
* ``open_meteo_callback`` — answers any Open-Meteo multi-location request for the exact
  points and hour window asked for, with conditions from a function of (lat, lng, unix time).
* ``captured_osrm_callback`` / ``photon_callback`` — replay real captured payloads.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Sequence
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from trips.services.domain import LngLat
from trips.services.geo import METERS_PER_MILE, haversine_mi

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- geometry


def encode_polyline(coords: Sequence[LngLat], precision: int = 6) -> str:
    factor = 10**precision
    out: list[str] = []
    prev_lat = prev_lng = 0
    for lng, lat in coords:
        ilat, ilng = round(lat * factor), round(lng * factor)
        for delta in (ilat - prev_lat, ilng - prev_lng):
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                out.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            out.append(chr(value + 63))
        prev_lat, prev_lng = ilat, ilng
    return "".join(out)


def line(a: LngLat, b: LngLat, step_mi: float = 0.5) -> list[LngLat]:
    """Densified straight segment a→b (inclusive)."""
    n = max(1, math.ceil(haversine_mi(a, b) / step_mi))
    return [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(n + 1)]


def path(*points: LngLat, step_mi: float = 0.5) -> list[LngLat]:
    """Densified polyline through ``points``."""
    out: list[LngLat] = [points[0]]
    for a, b in zip(points, points[1:]):
        out.extend(line(a, b, step_mi)[1:])
    return out


def arc(
    center: LngLat, radius_mi: float, start_deg: float, end_deg: float, n: int = 24
) -> list[LngLat]:
    """Points on a circle (bearing-style angles: 0 = north, 90 = east)."""
    kx = 69.09 * math.cos(math.radians(center[1]))
    pts = []
    for k in range(n + 1):
        ang = math.radians(start_deg + (end_deg - start_deg) * k / n)
        pts.append(
            (
                center[0] + radius_mi * math.sin(ang) / kx,
                center[1] + radius_mi * math.cos(ang) / 69.09,
            )
        )
    return pts


# --------------------------------------------------------------------------- OSRM


def osrm_route(
    legs: Sequence[Sequence[LngLat]],
    *,
    speed_mph: float = 60.0,
    refs: Sequence[str] = ("I 80",),
) -> dict:
    """An OSRM route whose consecutive ``legs`` share their join vertex (like real via routes).

    Each leg gets one step per ref (distance split evenly) so via labels can be tested.
    """
    speed_mps = speed_mph * METERS_PER_MILE / 3600
    coords: list[LngLat] = list(legs[0])
    leg_json = []
    for i, leg in enumerate(legs):
        if i:
            coords.extend(leg[1:])
        dist = [haversine_mi(a, b) * METERS_PER_MILE for a, b in zip(leg, leg[1:])]
        dur = [d / speed_mps for d in dist]
        total = sum(dist)
        steps = [
            {
                "name": f"Road {ref}",
                "ref": ref,
                "distance": total / len(refs),
                "duration": sum(dur) / len(refs),
            }
            for ref in refs
        ]
        leg_json.append(
            {
                "distance": total,
                "duration": sum(dur),
                "summary": "",
                "annotation": {"distance": dist, "duration": dur},
                "steps": steps,
            }
        )
    return {
        "geometry": encode_polyline(coords),
        "distance": sum(leg["distance"] for leg in leg_json),
        "duration": sum(leg["duration"] for leg in leg_json),
        "weight": sum(leg["duration"] for leg in leg_json),
        "weight_name": "routability",
        "legs": leg_json,
    }


def osrm_body(*routes: dict) -> dict:
    return {"code": "Ok", "routes": list(routes), "waypoints": []}


def osrm_points(request) -> list[LngLat]:
    """Coordinates of an OSRM ``/route/v1/driving/{lng,lat;...}`` request."""
    coords = urlsplit(request.url).path.rsplit("/", 1)[-1]
    return [tuple(float(v) for v in pair.split(",")) for pair in coords.split(";")]  # type: ignore[misc]


def query(request) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(urlsplit(request.url).query).items()}


def captured_osrm_callback(fixture_name: str = "osrm_milwaukee_madison.json"):
    """Replay a recorded OSRM sequence by request path (unknown paths → NoRoute)."""
    recorded = load_fixture(fixture_name)["responses"]

    def callback(request):
        body = recorded.get(urlsplit(request.url).path)
        if body is None:
            return (400, {}, json.dumps({"code": "NoRoute", "message": "not recorded"}))
        return (200, {}, json.dumps(body))

    return callback


def photon_callback(fixture_name: str = "photon_search.json"):
    """Replay captured Photon answers keyed by the exact query text (else no results)."""
    recorded = load_fixture(fixture_name)

    def callback(request):
        body = recorded.get(query(request).get("q"), {"type": "FeatureCollection", "features": []})
        return (200, {}, json.dumps(body))

    return callback


# --------------------------------------------------------------------------- Open-Meteo

CALM = {
    "wind": 8.0,
    "gust": 15.0,
    "rain": 0.0,
    "showers": 0.0,
    "snow": 0.0,
    "temp": 30.0,
    "code": 1,
}
Conditions = Callable[[float, float, int], dict]


def open_meteo_callback(conditions: Conditions | None = None):
    """Answer any Open-Meteo request with one hourly series per requested location.

    ``conditions(lat, lng, unix_time)`` returns overrides for keys in ``CALM``; values may be
    ``None`` to simulate gaps. The response is a list for >1 location, an object for one,
    exactly like the real API.
    """

    def callback(request):
        q = query(request)
        lats = [float(v) for v in q["latitude"].split(",")]
        lngs = [float(v) for v in q["longitude"].split(",")]
        start = _parse_hour(q["start_hour"])
        end = _parse_hour(q["end_hour"])
        times = list(range(start, end + 1, 3600))
        locations = []
        for i, (lat, lng) in enumerate(zip(lats, lngs)):
            rows = [{**CALM, **(conditions(lat, lng, t) if conditions else {})} for t in times]
            loc = {
                "latitude": lat,
                "longitude": lng,
                "utc_offset_seconds": 0,
                "timezone": "GMT",
                "hourly_units": {"time": "unixtime", "wind_speed_10m": "mp/h", "snowfall": "inch"},
                "hourly": {
                    "time": times,
                    "wind_speed_10m": [r["wind"] for r in rows],
                    "wind_gusts_10m": [r["gust"] for r in rows],
                    "rain": [r["rain"] for r in rows],
                    "showers": [r["showers"] for r in rows],
                    "snowfall": [r["snow"] for r in rows],
                    "temperature_2m": [r["temp"] for r in rows],
                    "weather_code": [r["code"] for r in rows],
                },
            }
            if i:
                loc["location_id"] = i
            locations.append(loc)
        body = locations if len(locations) > 1 else locations[0]
        return (200, {}, json.dumps(body))

    return callback


def _parse_hour(text: str) -> int:
    return int(datetime.strptime(text, "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc).timestamp())
