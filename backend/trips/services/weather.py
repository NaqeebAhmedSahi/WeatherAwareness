"""Hourly forecasts for many points at once, matched to arrival times.

Open-Meteo is the primary provider (keyless, or the paid API when ``OPEN_METEO_API_KEY`` is
set). When it is rate-limited or down, the locations it couldn't serve go to the next
provider in ``settings.WEATHER_PROVIDERS`` (see ``weather_fallbacks``), and a provider that
hit a quota is skipped until that quota resets.

The app can also pick a provider (``WeatherChoice``), optionally with the user's own key.
That provider is asked first and the chain above backs it up. Caches and cooldowns for a
user's key are kept apart from the server's, keyed by a hash of the key.

Units are requested from the provider so nothing is converted downstream:

* ``wind_speed_unit=mph`` — ``wind_speed_10m`` (sustained, used for risk) and
  ``wind_gusts_10m`` (informational only; the risk table is defined on sustained wind).
* ``precipitation_unit=inch`` — ``rain``, ``showers`` and ``snowfall`` are sums over the
  *preceding* hour, i.e. in/hr. Rain intensity = ``rain + showers`` (large-scale + convective
  liquid); ``snowfall`` is snow depth in inches.
* ``temperature_unit=fahrenheit``, ``timezone=GMT``, ``timeformat=unixtime`` — all times UTC.

Points are snapped to a 0.05° grid (≈ 3.5 mi) and de-duplicated, fetched in batches of up to
100 locations (≤ 4 batches in flight) restricted to the needed hour window, and each
location's series is cached for 30 min, whichever provider it came from.
"""

from __future__ import annotations

import hashlib
import logging
import math
import time
from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any

from django.conf import settings
from django.core.cache import cache

from .domain import LngLat, WeatherChoice, WeatherSample
from .errors import WeatherUnavailable
from .http import get_json
from .weather_codes import summarize
from .weather_fallbacks import FALLBACK_PROVIDERS
from .weather_series import GRID_DEG, GridKey, HourlySeries

__all__ = [
    "AUTO",
    "GRID_DEG",
    "GridKey",
    "HourlySeries",
    "cache_scope",
    "fetch_hourly",
    "grid_key",
    "provider_catalog",
    "series_for",
    "source_note",
    "probe_provider",
]

logger = logging.getLogger(__name__)

BATCH_SIZE = 100
MAX_PARALLEL_BATCHES = 4
CACHE_TTL_S = 30 * 60
# Open-Meteo accepts start_hour/end_hour from ~3 months back to the end of its 16-day
# forecast (today + 15 days); outside that it answers 400.
FORECAST_LAST_DAY = 15
HISTORY_DAYS = 90
HOURLY_VARIABLES = (
    "wind_speed_10m",
    "wind_gusts_10m",
    "rain",
    "showers",
    "snowfall",
    "temperature_2m",
    "weather_code",
)
SERVICE = "The weather service (Open-Meteo)"
COOLDOWN_KEY = "wx:cooldown:{provider}"
# Why the provider picked in the app didn't serve a trip, so a cached result can still say so.
WHY_KEY = "wx:why:{provider}"
AUTO = "auto"
AUTO_NOTE = "Open-Meteo first, then the backups when it is busy."
# Where "Test key" asks for a forecast: central US, a few hours from now.
TEST_POINT: LngLat = (-94.58, 39.10)


def grid_key(point: LngLat) -> GridKey:
    lng, lat = point
    return (round(lat / GRID_DEG), round(lng / GRID_DEG))


# Precision the API reports weather at (see serializers.weather_json). Risk is classified on
# these same rounded values so a displayed "0.25 in/hr" is always classed as High, never as
# the Moderate a raw 0.248 would give.
WIND_DECIMALS = 1
PRECIP_DECIMALS = 2


def at_report_precision(sample: WeatherSample) -> WeatherSample:
    """The sample rounded to the precision the API reports (and the driver sees)."""
    return WeatherSample(
        wind_mph=round(sample.wind_mph, WIND_DECIMALS),
        rain_in_hr=round(sample.rain_in_hr, PRECIP_DECIMALS),
        snow_in_hr=round(sample.snow_in_hr, PRECIP_DECIMALS),
        gust_mph=None if sample.gust_mph is None else round(sample.gust_mph, WIND_DECIMALS),
        temperature_f=None if sample.temperature_f is None else round(sample.temperature_f, 1),
        weather_code=sample.weather_code,
    )


def sample_at(series: HourlySeries, when: datetime) -> tuple[datetime, WeatherSample]:
    """``(forecast_time, sample)`` for a truck passing at ``when``.

    Instantaneous fields (wind, gusts, temperature, weather code) come from the nearest hour,
    which is ``forecast_time``. Rain and snow are preceding-hour sums, so they come from the
    hour that *contains* ``when`` (``accumulation_index_at``) — nearest-hour matching would
    read the total of an hour that ended before the truck arrived.
    """
    i = series.index_at(when)
    j = series.accumulation_index_at(when)
    sample = series.sample(i)
    if j != i:
        sample = WeatherSample(
            wind_mph=sample.wind_mph,
            rain_in_hr=series.rain_in_hr[j],
            snow_in_hr=series.snow_in_hr[j],
            gust_mph=sample.gust_mph,
            temperature_f=sample.temperature_f,
            weather_code=sample.weather_code,
        )
    return series.time_at(i), sample


def series_for(series_by_key: dict[GridKey, HourlySeries], point: LngLat) -> HourlySeries:
    return series_by_key[grid_key(point)]


def fetch_hourly(
    points: Iterable[LngLat],
    start: datetime,
    end: datetime,
    choice: WeatherChoice | None = None,
) -> dict[GridKey, HourlySeries]:
    """Hourly series covering [start, end] (widened to whole hours) for every point.

    ``choice`` is the source picked in the app (default: automatic). Returns a mapping keyed
    by ``grid_key(point)``; look points up with ``series_for``. Raises ``WeatherUnavailable``
    if every provider fails.
    """
    started = time.perf_counter()
    choice = choice or WeatherChoice()
    start_h, end_h = _window(start, end)
    points = list(points)
    keys = list(dict.fromkeys(grid_key(p) for p in points))
    scope = cache_scope(choice)
    window = f"{int(start_h.timestamp())}:{int(end_h.timestamp())}"
    cache_keys = {k: f"wx:v3:{scope}:{k[0]}:{k[1]}:{window}" for k in keys}

    found = cache.get_many(list(cache_keys.values()))
    result = {k: found[ck] for k, ck in cache_keys.items() if ck in found}
    missing = [k for k in keys if k not in result]

    sources: list[str] = []
    if missing:
        fresh, sources, chosen_error = _fetch_with_failover(missing, start_h, end_h, choice)
        cache.set_many({cache_keys[k]: s for k, s in fresh.items()}, CACHE_TTL_S)
        if chosen_error is not None:
            cache.set(WHY_KEY.format(provider=scope), chosen_error.message, CACHE_TTL_S)
        result.update(fresh)

    logger.info(
        "weather: %d point(s) → %d location(s), %d cached, %d fetched from %s, %s → %s, %.0f ms",
        len(points),
        len(keys),
        len(keys) - len(missing),
        len(missing),
        " + ".join(sources) or "-",
        start_h.strftime("%Y-%m-%dT%H:%MZ"),
        end_h.strftime("%Y-%m-%dT%H:%MZ"),
        (time.perf_counter() - started) * 1000,
    )
    return result


def sources_of(
    series_by_key: dict[GridKey, HourlySeries], choice: WeatherChoice | None = None
) -> list[str]:
    """Provider labels behind ``series_by_key``: the chosen provider (or Open-Meteo) first."""
    picked = PROVIDERS.get(choice.provider) if choice else None
    first = (picked or OPEN_METEO).label
    labels = {s.source for s in series_by_key.values()}
    return sorted(labels, key=lambda label: (label != first, label))


def source_note(choice: WeatherChoice | None, sources: Sequence[str]) -> str | None:
    """A warning for the trip when forecasts didn't all come from the expected provider."""
    picked = PROVIDERS.get(choice.provider) if choice else None
    if picked is None:
        backups = [label for label in sources if label != OPEN_METEO.label]
        if not backups:
            return None
        return f"Open-Meteo is busy right now, so forecasts came from {' and '.join(backups)}."
    others = [label for label in sources if label != picked.label]
    if not others:
        return None
    why = cache.get(WHY_KEY.format(provider=cache_scope(choice))) or (
        f"{picked.label} couldn't serve this trip."
    )
    if picked.label in sources:
        return f"{why} {picked.label} covered part of it and {' and '.join(others)} the rest."
    return f"{why} Forecasts came from {' and '.join(others)} instead."


def provider_catalog() -> list[dict[str, Any]]:
    """The weather sources the app offers, for its settings screen."""
    entries: list[dict[str, Any]] = [
        {
            "id": AUTO,
            "label": "Automatic",
            "needs_key": False,
            "server_key": False,
            "key_url": "",
            "note": AUTO_NOTE,
        }
    ]
    for provider in PROVIDERS.values():
        needs_key = provider.key_setting is not None
        entries.append(
            {
                "id": provider.id,
                "label": provider.label,
                "needs_key": needs_key,
                "server_key": needs_key and bool(provider.key),
                "key_url": provider.key_url,
                "note": provider.note,
            }
        )
    return entries


def probe_provider(choice: WeatherChoice) -> dict[str, Any]:
    """Ask the chosen source for a few hours of forecast at ``TEST_POINT``, bypassing caches
    and cooldowns, so the app can check a key before using it. Raises ``WeatherUnavailable``
    with the provider's own reason (e.g. a rejected key)."""
    now = datetime.now(timezone.utc)
    start_h, end_h = _window(now, now + timedelta(hours=3))
    key = grid_key(TEST_POINT)
    picked = PROVIDERS.get(choice.provider)
    if picked is None:
        series_by_key, used, _ = _fetch_with_failover([key], start_h, end_h, choice)
        label = " + ".join(used)
    else:
        got, error = picked.fetch(
            [key], start_h, end_h, api_key=_user_key(picked, choice), chosen=True
        )
        if key not in got:
            raise error or WeatherUnavailable()
        series_by_key, label = got, picked.label
    series = series_by_key[key]
    i = series.index_at(now)
    sample = at_report_precision(series.sample(i))
    return {
        "provider": label,
        "time": series.time_at(i),
        "wind_mph": sample.wind_mph,
        "temperature_f": sample.temperature_f,
        "summary": summarize(sample),
    }


class OpenMeteo:
    """The primary provider: up to 100 locations per request, 4 requests in flight. Keyless
    for users (a paid key can only be set on the server, ``OPEN_METEO_API_KEY``)."""

    id = "open-meteo"
    label = "Open-Meteo"
    key_setting = None
    key_url = ""
    note = "Free, no key. Hourly for 16 days. The default source."

    @property
    def key(self) -> str:
        return ""

    def available(self) -> bool:
        return True

    def fetch(
        self,
        keys: Sequence[GridKey],
        start_h: datetime,
        end_h: datetime,
        *,
        api_key: str = "",
        chosen: bool = False,
    ) -> tuple[dict[GridKey, HourlySeries], WeatherUnavailable | None]:
        batches = [keys[i : i + BATCH_SIZE] for i in range(0, len(keys), BATCH_SIZE)]

        def run(batch: Sequence[GridKey]):
            try:
                return batch, _fetch_batch(batch, start_h, end_h), None
            except WeatherUnavailable as exc:
                return batch, [], exc

        if len(batches) == 1:
            outcomes = [run(batches[0])]
        else:
            with ThreadPoolExecutor(max_workers=min(MAX_PARALLEL_BATCHES, len(batches))) as pool:
                outcomes = list(pool.map(run, batches))
        found = {k: s for batch, series, _ in outcomes for k, s in zip(batch, series)}
        error = next((exc for _, _, exc in outcomes if exc is not None), None)
        return found, error


OPEN_METEO = OpenMeteo()
PROVIDERS = {OPEN_METEO.id: OPEN_METEO, **FALLBACK_PROVIDERS}


def configured_providers() -> list:
    """Providers to try, in ``settings.WEATHER_PROVIDERS`` order, skipping unknown ids and
    providers whose key isn't set."""
    chosen = []
    for pid in settings.WEATHER_PROVIDERS:
        provider = PROVIDERS.get(pid.strip().lower())
        if provider is None:
            logger.warning("Unknown weather provider %r in WEATHER_PROVIDERS", pid)
        elif provider.available() and provider not in chosen:
            chosen.append(provider)
    return chosen or [OPEN_METEO]


def _fetch_with_failover(
    keys: Sequence[GridKey], start_h: datetime, end_h: datetime, choice: WeatherChoice
) -> tuple[dict[GridKey, HourlySeries], list[str], WeatherUnavailable | None]:
    """Fetch ``keys`` from the first provider that can serve them; locations a provider
    misses go to the next one. The provider picked in the app goes first, with the user's
    key. Returns ``(found, provider labels used, the picked provider's error)`` and raises
    the first error if any locations are left over."""
    picked = PROVIDERS.get(choice.provider)
    chain = configured_providers()
    if picked is not None:
        chain = [picked, *(p for p in chain if p is not picked)]
    remaining = list(keys)
    found: dict[GridKey, HourlySeries] = {}
    used: list[str] = []
    first_error: WeatherUnavailable | None = None
    chosen_error: WeatherUnavailable | None = None
    tried = 0
    for provider in chain:
        if not remaining:
            break
        chosen = provider is picked
        user_key = _user_key(provider, choice) if chosen else ""
        if not (user_key or provider.available()):
            continue
        cooldown_key = COOLDOWN_KEY.format(provider=_cooldown_scope(provider, user_key))
        resting = cache.get(cooldown_key)
        if resting:
            logger.info("weather: skipping %s (cooling down after a failure)", provider.label)
            if isinstance(resting, str):
                skipped = WeatherUnavailable(resting)
                first_error = first_error or skipped
                chosen_error = chosen_error or (skipped if chosen else None)
            continue
        tried += 1
        got, error = provider.fetch(remaining, start_h, end_h, api_key=user_key, chosen=chosen)
        if got:
            found.update(got)
            used.append(provider.label)
            remaining = [k for k in remaining if k not in got]
        if error is not None:
            first_error = first_error or error
            if chosen:
                chosen_error = error
            if error.cooldown_s:
                cache.set(cooldown_key, error.message, error.cooldown_s)
            logger.warning(
                "weather: %s served %d of %d location(s): %s",
                provider.label,
                len(got),
                len(got) + len(remaining),
                error.message,
            )
    if remaining:
        if first_error is None:
            raise WeatherUnavailable(cooldown_s=None)
        if tried > 1:
            raise WeatherUnavailable(
                f"{first_error.message} The backup weather services couldn't help either."
            )
        raise first_error
    return found, used, chosen_error


def _user_key(provider, choice: WeatherChoice) -> str:
    """The user's key, for a provider that takes one."""
    return choice.api_key if provider.key_setting else ""


def _key_tag(api_key: str) -> str:
    """Short, one-way tag of a user's key, to keep its caches and cooldowns separate."""
    return hashlib.sha256(api_key.encode()).hexdigest()[:16]


def cache_scope(choice: WeatherChoice) -> str:
    """Cache scope for a choice: ``auto``, a provider id, or a provider id plus key tag."""
    picked = PROVIDERS.get(choice.provider)
    if picked is None:
        return AUTO
    user_key = _user_key(picked, choice)
    return f"{picked.id}:{_key_tag(user_key)}" if user_key else picked.id


def _cooldown_scope(provider, user_key: str) -> str:
    """A user's key is rate-limited or rejected on its own; the server's key and keyless
    providers (limited per server IP) share one cooldown."""
    return f"{provider.id}:{_key_tag(user_key)}" if user_key else provider.id


# --------------------------------------------------------------------------- internals


def _window(start: datetime, end: datetime) -> tuple[datetime, datetime]:
    """Whole UTC hours covering [start, end], clamped to what the provider can serve."""
    start_utc = start.astimezone(timezone.utc)
    end_utc = max(end, start).astimezone(timezone.utc)
    start_h = start_utc.replace(minute=0, second=0, microsecond=0)
    end_h = end_utc.replace(minute=0, second=0, microsecond=0)
    if end_h < end_utc:
        end_h += timedelta(hours=1)
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    last = today + timedelta(days=FORECAST_LAST_DAY, hours=23)
    first = today - timedelta(days=HISTORY_DAYS)
    end_h = min(max(end_h, first), last)
    start_h = min(max(start_h, first), end_h)
    return start_h, end_h


def _fetch_batch(keys: Sequence[GridKey], start_h: datetime, end_h: datetime) -> list[HourlySeries]:
    api_key = settings.OPEN_METEO_API_KEY
    base = settings.OPEN_METEO_CUSTOMER_URL if api_key else settings.OPEN_METEO_BASE_URL
    data = get_json(
        f"{base.rstrip('/')}/v1/forecast",
        {
            **({"apikey": api_key} if api_key else {}),
            "latitude": ",".join(f"{k[0] * GRID_DEG:.2f}" for k in keys),
            "longitude": ",".join(f"{k[1] * GRID_DEG:.2f}" for k in keys),
            "hourly": ",".join(HOURLY_VARIABLES),
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "temperature_unit": "fahrenheit",
            "timezone": "GMT",
            "timeformat": "unixtime",
            "start_hour": start_h.strftime("%Y-%m-%dT%H:%M"),
            "end_hour": end_h.strftime("%Y-%m-%dT%H:%M"),
        },
        error_cls=WeatherUnavailable,
        service=SERVICE,
        passthrough_statuses=(400,),
        secrets=(api_key,),
    )
    if isinstance(data, dict) and data.get("error"):
        logger.warning("Open-Meteo rejected the request: %s", data.get("reason"))
        raise WeatherUnavailable(
            f"{SERVICE} couldn't provide a forecast for this trip window. Please retry, or pick "
            "a departure within the next 7 days."
        )
    locations = data if isinstance(data, list) else [data]
    if len(locations) != len(keys):
        logger.warning(
            "Open-Meteo returned %d locations for %d requested", len(locations), len(keys)
        )
        raise WeatherUnavailable()
    try:
        return [_parse_location(loc) for loc in locations]
    except (KeyError, TypeError, ValueError) as exc:
        logger.exception("Unexpected Open-Meteo payload")
        raise WeatherUnavailable() from exc


def _parse_location(data: dict[str, Any]) -> HourlySeries:
    hourly = data["hourly"]
    times = tuple(int(t) for t in hourly["time"])
    if not times:
        raise ValueError("empty hourly series")
    n = len(times)

    def column(name: str) -> list[float | None]:
        values = hourly.get(name)
        if values is None:
            return [None] * n
        if len(values) != n:
            raise ValueError(f"{name} has {len(values)} values for {n} hours")
        return [None if v is None else float(v) for v in values]

    missing = 0

    def required(values: Iterable[float | None]) -> tuple[float, ...]:
        nonlocal missing
        out = []
        for v in values:
            if v is None or not math.isfinite(v):
                missing += 1
                out.append(0.0)
            else:
                out.append(v)
        return tuple(out)

    rain, showers = column("rain"), column("showers")
    rain_total = [
        None if r is None and s is None else (r or 0.0) + (s or 0.0) for r, s in zip(rain, showers)
    ]
    codes = column("weather_code")
    series = HourlySeries(
        times=times,
        wind_mph=required(column("wind_speed_10m")),
        gust_mph=tuple(column("wind_gusts_10m")),
        rain_in_hr=required(rain_total),
        snow_in_hr=required(column("snowfall")),
        temperature_f=tuple(column("temperature_2m")),
        weather_code=tuple(None if c is None else int(c) for c in codes),
    )
    if missing:
        logger.warning(
            "Open-Meteo omitted %d wind/rain/snow value(s) near %s,%s; treated as 0",
            missing,
            data.get("latitude"),
            data.get("longitude"),
        )
    return series
