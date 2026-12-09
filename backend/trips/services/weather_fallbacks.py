"""Backup weather providers, used when Open-Meteo is rate-limited or down.

Each provider turns one location's forecast into the shared ``HourlySeries`` shape (see
``weather_series``). They are tried in the order of ``settings.WEATHER_PROVIDERS``, and a
provider that needs a key is skipped until its key is set:

=================  ==========================  ============================================
id                 key setting                 notes
=================  ==========================  ============================================
met-norway         none                        global, hourly for ~2.5 days then 6-hourly
weatherapi         WEATHERAPI_KEY              WeatherAPI.com, explicit snowfall
pirate-weather     PIRATE_WEATHER_API_KEY      hourly for 7 days, precipitation type
visual-crossing    VISUAL_CROSSING_API_KEY     hourly for 15 days, explicit snowfall
openweathermap     OPENWEATHERMAP_API_KEY      One Call 3.0, hourly for 48 h only
=================  ==========================  ============================================

Unlike Open-Meteo these take one location per request, so they run a few requests in
parallel and stop early once the provider reports a rate limit or an outage.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any

from django.conf import settings

from .errors import WeatherUnavailable
from .http import get_json
from .weather_series import (
    GRID_DEG,
    HOUR_S,
    MM_PER_IN,
    GridKey,
    HourlySeries,
    Instant,
    build_series,
    c_to_f,
    finite,
    ms_to_mph,
    snow_depth_in,
    snow_water_in,
)

logger = logging.getLogger(__name__)

PARALLEL_REQUESTS = 8


class PointProvider:
    """A provider asked one location at a time."""

    id = ""
    label = ""
    key_setting: str | None = None
    key_url = ""  # where to get a free key (shown in the app's weather source settings)
    note = ""

    @property
    def key(self) -> str:
        """The server's key from the environment ("" when unset or keyless)."""
        return getattr(settings, self.key_setting, "") if self.key_setting else ""

    def available(self) -> bool:
        return self.key_setting is None or bool(self.key)

    @property
    def service(self) -> str:
        return f"The backup weather service ({self.label})"

    def fetch(
        self,
        keys: Sequence[GridKey],
        start_h: datetime,
        end_h: datetime,
        *,
        api_key: str = "",
        chosen: bool = False,
    ) -> tuple[dict[GridKey, HourlySeries], WeatherUnavailable | None]:
        """Series for as many of ``keys`` as the provider can give, plus the first error.

        ``api_key`` is a key the user entered in the app, used instead of the server's.
        ``chosen`` means the user picked this provider, so errors name it directly rather
        than as a backup.
        """
        token = api_key or self.key
        service = self.label if chosen else self.service
        found: dict[GridKey, HourlySeries] = {}
        errors: list[WeatherUnavailable] = []
        stop = threading.Event()

        def one(cell: GridKey) -> None:
            if stop.is_set():
                return
            lat, lng = cell[0] * GRID_DEG, cell[1] * GRID_DEG
            try:
                url, params = self.request(lat, lng, start_h, end_h, token)
                data = get_json(
                    url,
                    params,
                    error_cls=WeatherUnavailable,
                    service=service,
                    secrets=(token,),
                )
                instants, precip = self.parse(data)
                found[cell] = build_series(instants, precip, start_h, end_h, self.label)
            except WeatherUnavailable as exc:
                errors.append(exc)
                if exc.cooldown_s is not None:
                    stop.set()  # rate limit or outage: the rest would fail the same way
            except (KeyError, TypeError, ValueError, IndexError) as exc:
                logger.warning(
                    "%s gave an unusable forecast for %.2f,%.2f: %s", self.label, lat, lng, exc
                )
                errors.append(WeatherUnavailable(f"{service} couldn't cover this trip window."))

        with ThreadPoolExecutor(max_workers=min(PARALLEL_REQUESTS, max(1, len(keys)))) as pool:
            list(pool.map(one, keys))
        return found, (errors[0] if errors else None)

    # Subclasses fill these in.
    def request(
        self, lat: float, lng: float, start_h: datetime, end_h: datetime, key: str
    ) -> tuple[str, dict]:
        """``(url, params)`` for one location. ``key`` is the API key to send ("" if keyless)."""
        raise NotImplementedError

    def parse(self, data: Any) -> tuple[dict[int, Instant], dict[int, tuple[float, float]]]:
        """``(instants, precip)`` as ``build_series`` takes them."""
        raise NotImplementedError


# --------------------------------------------------------------------------- MET Norway


class MetNorway(PointProvider):
    """api.met.no Locationforecast 2.0. Keyless, asks only for an identifying User-Agent
    (``HTTP_USER_AGENT``). Precipitation comes as one amount, split into rain and snow by the
    symbol code (``*snow*``, ``*sleet*``) or, without one, by temperature."""

    id = "met-norway"
    label = "MET Norway"
    note = "Free, no key. Hourly for about 2.5 days, then every 6 hours."

    def request(self, lat, lng, start_h, end_h, key):
        base = settings.MET_NORWAY_BASE_URL.rstrip("/")
        return f"{base}/weatherapi/locationforecast/2.0/complete", {
            "lat": f"{lat:.4f}",
            "lon": f"{lng:.4f}",
        }

    def parse(self, data):
        instants: dict[int, Instant] = {}
        precip: dict[int, tuple[float, float]] = {}
        for step in data["properties"]["timeseries"]:
            t = _epoch(step["time"])
            body = step["data"]
            now = body["instant"]["details"]
            temp_c = finite(now.get("air_temperature"))
            period = body.get("next_1_hours") and 1 or body.get("next_6_hours") and 6
            nxt = body.get("next_1_hours") or body.get("next_6_hours") or {}
            symbol = (nxt.get("summary") or {}).get("symbol_code")
            instants[t] = Instant(
                wind_mph=ms_to_mph(finite(now["wind_speed"])) or 0.0,
                gust_mph=ms_to_mph(finite(now.get("wind_speed_of_gust"))),
                temperature_f=c_to_f(temp_c),
                weather_code=wmo_from_text(symbol),
            )
            if period:
                amount = finite((nxt.get("details") or {}).get("precipitation_amount")) or 0.0
                per_hour = split_precip_mm(amount / period, symbol, temp_c)
                for h in range(1, period + 1):
                    precip.setdefault(t + h * HOUR_S, per_hour)
        return instants, precip


# --------------------------------------------------------------------------- WeatherAPI.com


class WeatherApi(PointProvider):
    """WeatherAPI.com forecast (free plan: 3 days). Hourly ``precip_in`` is liquid and
    ``snow_cm`` is snow depth for the hour starting at ``time_epoch``."""

    id = "weatherapi"
    label = "WeatherAPI.com"
    key_setting = "WEATHERAPI_KEY"
    key_url = "https://www.weatherapi.com/signup.aspx"
    note = "Free key. Hourly for 3 days, with snowfall."

    def request(self, lat, lng, start_h, end_h, key):
        today = datetime.now(timezone.utc).date()
        days = min(max((end_h.date() - today).days + 2, 1), 14)
        return f"{settings.WEATHERAPI_BASE_URL.rstrip('/')}/v1/forecast.json", {
            "key": key,
            "q": f"{lat:.4f},{lng:.4f}",
            "days": days,
            "aqi": "no",
            "alerts": "no",
        }

    def parse(self, data):
        instants: dict[int, Instant] = {}
        precip: dict[int, tuple[float, float]] = {}
        for day in data["forecast"]["forecastday"]:
            for hour in day["hour"]:
                t = int(hour["time_epoch"])
                condition = hour.get("condition") or {}
                instants[t] = Instant(
                    wind_mph=finite(hour["wind_mph"]) or 0.0,
                    gust_mph=finite(hour.get("gust_mph")),
                    temperature_f=finite(hour.get("temp_f")),
                    weather_code=wmo_from_text(condition.get("text")),
                )
                liquid = finite(hour.get("precip_in")) or 0.0
                snow = (finite(hour.get("snow_cm")) or 0.0) / 2.54
                precip[t + HOUR_S] = (max(liquid - snow_water_in(snow), 0.0), snow)
        return instants, precip


# --------------------------------------------------------------------------- Pirate Weather


class PirateWeather(PointProvider):
    """Pirate Weather (Dark Sky compatible). ``precipIntensity`` is a liquid rate in in/hr,
    ``precipType`` says rain, snow or sleet, ``precipAccumulation`` is snowfall in inches."""

    id = "pirate-weather"
    label = "Pirate Weather"
    key_setting = "PIRATE_WEATHER_API_KEY"
    key_url = "https://pirate-weather.apiable.io/"
    note = "Free key. Hourly for 7 days, with precipitation type."

    def request(self, lat, lng, start_h, end_h, key):
        base = settings.PIRATE_WEATHER_BASE_URL.rstrip("/")
        return f"{base}/forecast/{key}/{lat:.4f},{lng:.4f}", {
            "units": "us",
            "exclude": "currently,minutely,daily,alerts,flags",
            "extend": "hourly",
        }

    def parse(self, data):
        instants: dict[int, Instant] = {}
        precip: dict[int, tuple[float, float]] = {}
        for hour in data["hourly"]["data"]:
            t = int(hour["time"])
            instants[t] = Instant(
                wind_mph=finite(hour["windSpeed"]) or 0.0,
                gust_mph=finite(hour.get("windGust")),
                temperature_f=finite(hour.get("temperature")),
                weather_code=wmo_from_text(hour.get("icon") or hour.get("summary")),
            )
            rate = finite(hour.get("precipIntensity")) or 0.0
            kind = (hour.get("precipType") or "").lower()
            if kind == "snow":
                snow = finite(hour.get("precipAccumulation"))
                precip[t + HOUR_S] = (
                    0.0,
                    snow if snow is not None else snow_depth_in(rate * MM_PER_IN),
                )
            elif kind == "sleet":
                precip[t + HOUR_S] = (rate / 2, snow_depth_in(rate / 2 * MM_PER_IN))
            else:
                precip[t + HOUR_S] = (rate, 0.0)
        return instants, precip


# --------------------------------------------------------------------------- Visual Crossing


class VisualCrossing(PointProvider):
    """Visual Crossing Timeline API (US units). Hourly ``precip`` is liquid in inches and
    ``snow`` is snow depth in inches for the hour starting at ``datetimeEpoch``."""

    id = "visual-crossing"
    label = "Visual Crossing"
    key_setting = "VISUAL_CROSSING_API_KEY"
    key_url = "https://www.visualcrossing.com/sign-up"
    note = "Free key with a small daily quota. Hourly for 15 days."

    def request(self, lat, lng, start_h, end_h, key):
        base = settings.VISUAL_CROSSING_BASE_URL.rstrip("/")
        first = (start_h - timedelta(days=1)).date().isoformat()
        last = (end_h + timedelta(days=1)).date().isoformat()
        path = (
            f"VisualCrossingWebServices/rest/services/timeline/{lat:.4f},{lng:.4f}/{first}/{last}"
        )
        return f"{base}/{path}", {
            "unitGroup": "us",
            "include": "hours",
            "contentType": "json",
            "elements": "datetimeEpoch,windspeed,windgust,precip,snow,temp,conditions",
            "key": key,
        }

    def parse(self, data):
        instants: dict[int, Instant] = {}
        precip: dict[int, tuple[float, float]] = {}
        for day in data["days"]:
            for hour in day.get("hours") or []:
                t = int(hour["datetimeEpoch"])
                instants[t] = Instant(
                    wind_mph=finite(hour.get("windspeed")) or 0.0,
                    gust_mph=finite(hour.get("windgust")),
                    temperature_f=finite(hour.get("temp")),
                    weather_code=wmo_from_text(hour.get("conditions")),
                )
                liquid = finite(hour.get("precip")) or 0.0
                snow = finite(hour.get("snow")) or 0.0
                precip[t + HOUR_S] = (max(liquid - snow_water_in(snow), 0.0), snow)
        return instants, precip


# --------------------------------------------------------------------------- OpenWeatherMap


class OpenWeatherMap(PointProvider):
    """OpenWeatherMap One Call 3.0 (imperial units). Hourly ``rain.1h`` and ``snow.1h`` are
    millimetres of water for the hour starting at ``dt``. Only 48 hours ahead, so longer
    windows fall through to the next provider."""

    id = "openweathermap"
    label = "OpenWeatherMap"
    key_setting = "OPENWEATHERMAP_API_KEY"
    key_url = "https://home.openweathermap.org/users/sign_up"
    note = "Key with the One Call 3.0 plan. Hourly for 48 hours."

    def request(self, lat, lng, start_h, end_h, key):
        return f"{settings.OPENWEATHERMAP_BASE_URL.rstrip('/')}/data/3.0/onecall", {
            "lat": f"{lat:.4f}",
            "lon": f"{lng:.4f}",
            "exclude": "current,minutely,daily,alerts",
            "units": "imperial",
            "appid": key,
        }

    def parse(self, data):
        instants: dict[int, Instant] = {}
        precip: dict[int, tuple[float, float]] = {}
        for hour in data["hourly"]:
            t = int(hour["dt"])
            weather = (hour.get("weather") or [{}])[0]
            instants[t] = Instant(
                wind_mph=finite(hour["wind_speed"]) or 0.0,
                gust_mph=finite(hour.get("wind_gust")),
                temperature_f=finite(hour.get("temp")),
                weather_code=wmo_from_owm(weather.get("id")),
            )
            rain_mm = finite((hour.get("rain") or {}).get("1h")) or 0.0
            snow_mm = finite((hour.get("snow") or {}).get("1h")) or 0.0
            precip[t + HOUR_S] = (rain_mm / MM_PER_IN, snow_depth_in(snow_mm))
        return instants, precip


FALLBACK_PROVIDERS: dict[str, PointProvider] = {
    p.id: p
    for p in (MetNorway(), WeatherApi(), PirateWeather(), VisualCrossing(), OpenWeatherMap())
}


# --------------------------------------------------------------------------- helpers


def _epoch(iso: str) -> int:
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def split_precip_mm(
    water_mm: float, symbol: str | None, temp_c: float | None
) -> tuple[float, float]:
    """``(rain_in, snow_in)`` for one hour of precipitation given as water (mm)."""
    text = (symbol or "").lower()
    if "sleet" in text:
        snow_share = 0.5
    elif "snow" in text:
        snow_share = 1.0
    elif text:
        snow_share = 0.0
    else:
        snow_share = 1.0 if temp_c is not None and temp_c <= 0 else 0.0
    snow_mm = water_mm * snow_share
    return (water_mm - snow_mm) / MM_PER_IN, snow_depth_in(snow_mm)


# Order matters: the first phrase found wins (e.g. "heavy snow" before "snow").
_TEXT_TO_WMO: tuple[tuple[tuple[str, ...], int], ...] = (
    (("thunder",), 95),
    (("blizzard",), 75),
    (("heavy snow", "heavysnow"), 75),
    (("snow shower", "snowshower"), 85),
    (("light snow", "lightsnow", "flurr"), 71),
    (("snow",), 73),
    (("freezing",), 66),
    (("sleet", "ice pellet"), 68),
    (("heavy rain", "heavyrain", "torrential"), 65),
    (("rain shower", "rainshower", "showers"), 80),
    (("drizzle",), 51),
    (("light rain", "lightrain", "patchy rain"), 61),
    (("rain",), 63),
    (("fog", "mist", "haze"), 45),
    (("overcast", "cloudy-night", "cloudy"), 3),
    (("partly", "partlycloudy"), 2),
    (("fair", "mostly clear", "mostly sunny"), 1),
    (("clear", "sunny"), 0),
)


def wmo_from_text(text: str | None) -> int | None:
    """Closest WMO weather code for a provider's condition text or icon name, so the app's
    existing summaries ("Light snow", "Overcast", ...) work for every provider."""
    if not text:
        return None
    t = text.lower().replace("_", " ").replace("-", " ")
    if "partly" in t:
        return 2
    for phrases, code in _TEXT_TO_WMO:
        if any(p.replace("-", " ") in t for p in phrases):
            return code
    return None


def wmo_from_owm(code: Any) -> int | None:
    """WMO code for an OpenWeatherMap condition id."""
    try:
        c = int(code)
    except (TypeError, ValueError):
        return None
    table = [
        (200, 299, 95), (300, 399, 51), (500, 500, 61), (501, 501, 63), (502, 504, 65),
        (511, 511, 66), (520, 531, 81), (600, 600, 71), (601, 601, 73), (602, 602, 75),
        (611, 616, 68), (620, 622, 85), (700, 799, 45), (800, 800, 0), (801, 801, 1),
        (802, 802, 2), (803, 804, 3),
    ]  # fmt: skip
    return next((wmo for lo, hi, wmo in table if lo <= c <= hi), None)
