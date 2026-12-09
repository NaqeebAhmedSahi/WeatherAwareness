"""Hourly forecasts from Open-Meteo for many points at once, matched to arrival times.

Units are requested from the provider so nothing is converted downstream:

* ``wind_speed_unit=mph`` — ``wind_speed_10m`` (sustained, used for risk) and
  ``wind_gusts_10m`` (informational only; the risk table is defined on sustained wind).
* ``precipitation_unit=inch`` — ``rain``, ``showers`` and ``snowfall`` are sums over the
  *preceding* hour, i.e. in/hr. Rain intensity = ``rain + showers`` (large-scale + convective
  liquid); ``snowfall`` is snow depth in inches.
* ``temperature_unit=fahrenheit``, ``timezone=GMT``, ``timeformat=unixtime`` — all times UTC.

Points are snapped to a 0.05° grid (≈ 3.5 mi) and de-duplicated, fetched in batches of up to
100 locations (≤ 4 batches in flight) restricted to the needed hour window, and each
location's series is cached for 30 min.
"""

from __future__ import annotations

import bisect
import logging
import math
import time
from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from django.conf import settings
from django.core.cache import cache

from .domain import LngLat, WeatherSample
from .errors import WeatherUnavailable
from .http import get_json

logger = logging.getLogger(__name__)

GRID_DEG = 0.05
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

GridKey = tuple[int, int]  # (round(lat / GRID_DEG), round(lng / GRID_DEG))


@dataclass(frozen=True)
class HourlySeries:
    """One location's hourly forecast; every tuple has one entry per element of ``times``."""

    times: tuple[int, ...]  # unix seconds (UTC), ascending, hourly
    wind_mph: tuple[float, ...]
    gust_mph: tuple[float | None, ...]
    rain_in_hr: tuple[float, ...]
    snow_in_hr: tuple[float, ...]
    temperature_f: tuple[float | None, ...]
    weather_code: tuple[int | None, ...]

    def index_at(self, when: datetime) -> int:
        """Index of the forecast hour nearest to ``when`` (exactly half past rounds up);
        clamped to the first/last available hour when ``when`` is outside the series."""
        ts = when.timestamp()
        target = math.floor((ts + 1800) / 3600) * 3600
        i = bisect.bisect_left(self.times, target)
        if i >= len(self.times):
            return len(self.times) - 1
        if i == 0 or self.times[i] == target:
            return i
        return i if self.times[i] - ts <= ts - self.times[i - 1] else i - 1  # gap in series

    def accumulation_index_at(self, when: datetime) -> int:
        """Index of the hour whose *preceding-hour* sums (rain, showers, snowfall) cover
        ``when``: the first forecast hour at or after it (14:10 → the 15:00 value, which is the
        14:00–15:00 total). Clamped to the series like ``index_at``."""
        i = bisect.bisect_left(self.times, when.timestamp())
        return min(i, len(self.times) - 1)

    def time_at(self, index: int) -> datetime:
        return datetime.fromtimestamp(self.times[index], tz=timezone.utc)

    def sample(self, index: int) -> WeatherSample:
        return WeatherSample(
            wind_mph=self.wind_mph[index],
            rain_in_hr=self.rain_in_hr[index],
            snow_in_hr=self.snow_in_hr[index],
            gust_mph=self.gust_mph[index],
            temperature_f=self.temperature_f[index],
            weather_code=self.weather_code[index],
        )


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
    points: Iterable[LngLat], start: datetime, end: datetime
) -> dict[GridKey, HourlySeries]:
    """Hourly series covering [start, end] (widened to whole hours) for every point.

    Returns a mapping keyed by ``grid_key(point)``; look points up with ``series_for``.
    Raises ``WeatherUnavailable`` if the provider fails.
    """
    started = time.perf_counter()
    start_h, end_h = _window(start, end)
    points = list(points)
    keys = list(dict.fromkeys(grid_key(p) for p in points))
    cache_keys = {
        k: f"wx:v1:{k[0]}:{k[1]}:{int(start_h.timestamp())}:{int(end_h.timestamp())}" for k in keys
    }

    found = cache.get_many(list(cache_keys.values()))
    result = {k: found[ck] for k, ck in cache_keys.items() if ck in found}
    missing = [k for k in keys if k not in result]

    if missing:
        batches = [missing[i : i + BATCH_SIZE] for i in range(0, len(missing), BATCH_SIZE)]
        if len(batches) == 1:
            fetched = [_fetch_batch(batches[0], start_h, end_h)]
        else:
            with ThreadPoolExecutor(max_workers=min(MAX_PARALLEL_BATCHES, len(batches))) as pool:
                fetched = list(pool.map(lambda b: _fetch_batch(b, start_h, end_h), batches))
        fresh = {k: s for batch, series in zip(batches, fetched) for k, s in zip(batch, series)}
        cache.set_many({cache_keys[k]: s for k, s in fresh.items()}, CACHE_TTL_S)
        result.update(fresh)

    logger.info(
        "weather: %d point(s) → %d location(s), %d cached, %d fetched in %d request(s), "
        "%s → %s, %.0f ms",
        len(points),
        len(keys),
        len(keys) - len(missing),
        len(missing),
        math.ceil(len(missing) / BATCH_SIZE),
        start_h.strftime("%Y-%m-%dT%H:%MZ"),
        end_h.strftime("%Y-%m-%dT%H:%MZ"),
        (time.perf_counter() - started) * 1000,
    )
    return result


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
    data = get_json(
        f"{settings.OPEN_METEO_BASE_URL.rstrip('/')}/v1/forecast",
        {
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
