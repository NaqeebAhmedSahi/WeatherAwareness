"""Place search + resolution.

Photon (OpenStreetMap, keyless) is the primary geocoder, biased toward the continental US.

- ``suggest`` (autocomplete, one call per keystroke pause) uses Photon only: Nominatim's usage
  policy forbids autocomplete.
- ``search`` / ``resolve`` (one lookup per submitted trip) fall back to Nominatim when Photon
  errors or finds nothing.

After a Photon failure it is skipped for ``PHOTON_COOLDOWN_S``, so an outage costs one short
timeout rather than one per keystroke. Results are cached for 24 h.
"""

from __future__ import annotations

import hashlib
import logging
import math
from collections.abc import Iterable
from typing import Any

from django.conf import settings
from django.core.cache import cache

from .domain import Place, PlaceQuery
from .errors import GeocodeNotFound, GeocodingUnavailable
from .http import get_json

logger = logging.getLogger(__name__)

CACHE_TTL_S = 24 * 3600
MAX_LIMIT = 10
# Photon answers in well under a second when healthy; don't let an outage stall the form.
PHOTON_TIMEOUT_S = 4.0
PHOTON_COOLDOWN_S = 120
PHOTON_DOWN_KEY = "geocode:photon-down"
# Centre of the contiguous US; zoom 4 widens Photon's bias radius to roughly the whole
# country so "Chicago" is the city, not a nearby "Chicago Avenue".
US_BIAS = {"lat": 39.8, "lon": -98.6, "zoom": 4}

# Photon "type" values that denote an area / settlement (label = name, state, country).
_AREA_TYPES = {
    "city",
    "town",
    "village",
    "hamlet",
    "locality",
    "district",
    "county",
    "state",
    "country",
}


def _normalise(q: str, limit: int) -> tuple[str, int]:
    return " ".join((q or "").split()), max(1, min(MAX_LIMIT, int(limit)))


def _cache_key(kind: str, q: str, limit: int) -> str:
    return f"geocode:v2:{kind}:" + hashlib.sha1(f"{q.lower()}|{limit}".encode()).hexdigest()


def _photon(q: str, limit: int) -> list[Place]:
    """Photon search, remembered under the "suggest" key; a failure starts the cooldown."""
    try:
        places = _photon_search(q, limit)
    except GeocodingUnavailable:
        cache.set(PHOTON_DOWN_KEY, True, PHOTON_COOLDOWN_S)
        raise
    cache.set(_cache_key("suggest", q, limit), places, CACHE_TTL_S)
    return places


def suggest(q: str, limit: int = 5) -> list[Place]:
    """Autocomplete: up to ``limit`` Photon matches for ``q``. ``q`` < 2 chars → ``[]``.

    Raises ``GeocodingUnavailable`` straight away while Photon is cooling down after a failure
    (the form then says suggestions are unavailable and the trip is resolved on submit).
    """
    q, limit = _normalise(q, limit)
    if len(q) < 2:
        return []
    cached = cache.get(_cache_key("suggest", q, limit))
    if cached is not None:
        return cached
    if cache.get(PHOTON_DOWN_KEY):
        raise GeocodingUnavailable()
    return _photon(q, limit)


def search(q: str, limit: int = 5) -> list[Place]:
    """Up to ``limit`` places matching ``q`` (best first), for resolving a submitted trip.
    ``q`` < 2 chars → ``[]``.

    Reuses what the suggestions showed, else asks Photon (unless it is cooling down), then
    Nominatim. Raises ``GeocodingUnavailable`` only when both providers fail.
    """
    q, limit = _normalise(q, limit)
    if len(q) < 2:
        return []

    key = _cache_key("search", q, limit)
    cached = cache.get(key)
    if cached is not None:
        return cached
    suggested = cache.get(_cache_key("suggest", q, limit))
    if suggested:
        return suggested

    places: list[Place] | None = suggested  # [] = Photon already found nothing
    provider_failed = False
    if places is None:
        if cache.get(PHOTON_DOWN_KEY):
            provider_failed = True
        else:
            try:
                places = _photon(q, limit)
            except GeocodingUnavailable:
                provider_failed = True
                logger.warning("Photon failed for %r; falling back to Nominatim", q)

    if not places:
        try:
            places = _nominatim_search(q, limit)
        except GeocodingUnavailable:
            if places is None:  # both providers failed: surface the outage
                raise
            provider_failed = True
            logger.warning("Nominatim fallback failed for %r; Photon had no results", q)
            places = []

    # An empty answer while a provider was down isn't a real "not found": don't remember it.
    if places or not provider_failed:
        cache.set(key, places, CACHE_TTL_S)
    return places


def resolve(query: PlaceQuery) -> Place:
    """Turn a request place into coordinates.

    Both ``lat`` and ``lng`` given → used as-is (the label is the one the user picked);
    otherwise the label's best search hit.
    """
    label = " ".join(query.label.split())
    if query.lat is not None and query.lng is not None:
        lat, lng = float(query.lat), float(query.lng)
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0) or not (
            math.isfinite(lat) and math.isfinite(lng)
        ):
            raise GeocodeNotFound(f"Coordinates for “{label}” are out of range.")
        return Place(label=label, lat=lat, lng=lng)

    hits = search(label, limit=5)  # reuses the autocomplete answer when the user picked one
    if not hits:
        raise GeocodeNotFound(f"Couldn't find “{label}”. Try a city and state.")
    return hits[0]


# --------------------------------------------------------------------------- providers


def _photon_search(q: str, limit: int) -> list[Place]:
    data = get_json(
        f"{settings.PHOTON_BASE_URL.rstrip('/')}/api/",
        {"q": q, "limit": limit, "lang": "en", **US_BIAS},
        error_cls=GeocodingUnavailable,
        service="The place search service (Photon)",
        timeout=PHOTON_TIMEOUT_S,
    )
    features = data.get("features") if isinstance(data, dict) else None
    if not isinstance(features, list):
        raise GeocodingUnavailable()
    places = []
    for feature in features:
        try:
            lng, lat = feature["geometry"]["coordinates"][:2]
            props = feature.get("properties") or {}
        except (KeyError, TypeError, ValueError):
            continue
        label = photon_label(props)
        if label:
            places.append(Place(label=label, lat=float(lat), lng=float(lng)))
    return _dedupe(places)[:limit]


def _nominatim_search(q: str, limit: int) -> list[Place]:
    data = get_json(
        f"{settings.NOMINATIM_BASE_URL.rstrip('/')}/search",
        {"q": q, "format": "jsonv2", "limit": limit, "addressdetails": 1, "accept-language": "en"},
        error_cls=GeocodingUnavailable,
        service="The place search service (Nominatim)",
    )
    if not isinstance(data, list):
        raise GeocodingUnavailable()
    places = []
    for item in data:
        try:
            lat, lng = float(item["lat"]), float(item["lon"])
        except (KeyError, TypeError, ValueError):
            continue
        label = nominatim_label(item)
        if label:
            places.append(Place(label=label, lat=lat, lng=lng))
    return _dedupe(places)[:limit]


# --------------------------------------------------------------------------- labels


def join_label(parts: Iterable[Any]) -> str:
    """Comma-join non-empty parts, dropping case-insensitive duplicates (keeps first)."""
    seen: set[str] = set()
    out: list[str] = []
    for part in parts:
        text = " ".join(str(part).split()) if part is not None else ""
        if text and text.lower() not in seen:
            seen.add(text.lower())
            out.append(text)
    return ", ".join(out)


def photon_label(props: dict) -> str:
    """ "Denver, Colorado, United States" for settlements; "name, city, state, country" for
    streets, addresses and POIs."""
    name = props.get("name")
    if props.get("type") in _AREA_TYPES or props.get("osm_key") == "place":
        return join_label([name, props.get("state"), props.get("country")])
    street = " ".join(p for p in (props.get("housenumber"), props.get("street")) if p)
    return join_label([name or street, props.get("city"), props.get("state"), props.get("country")])


def nominatim_label(item: dict) -> str:
    address = item.get("address") or {}
    city = (
        address.get("city")
        or address.get("town")
        or address.get("village")
        or address.get("hamlet")
    )
    name = item.get("name") or ""
    if not name:
        street = " ".join(p for p in (address.get("house_number"), address.get("road")) if p)
        name = street or (item.get("display_name") or "").split(",")[0]
    if item.get("addresstype") in _AREA_TYPES or item.get("category") in {"place", "boundary"}:
        return join_label([name, address.get("state"), address.get("country")])
    return join_label([name, city, address.get("state"), address.get("country")])


def _dedupe(places: list[Place]) -> list[Place]:
    """Drop repeated labels (e.g. a city and its station both called "Chicago, Illinois…") and
    repeated points (same ~100 m cell)."""
    seen_labels: set[str] = set()
    seen_points: set[tuple[float, float]] = set()
    out: list[Place] = []
    for place in places:
        point = (round(place.lat, 3), round(place.lng, 3))
        if place.label in seen_labels or point in seen_points:
            continue
        seen_labels.add(place.label)
        seen_points.add(point)
        out.append(place)
    return out
