"""The hourly forecast shape every weather provider is turned into, and the helpers the
fallback providers use to build it (unit conversion, hour alignment, coverage checks).

Conventions, matching Open-Meteo's: times are whole UTC hours; wind, gusts, temperature and
the weather code are values *at* that hour; rain and snow are totals for the hour *ending* at
that time, in inches. Snow is depth: 0.7 cm of snow per mm of water, Open-Meteo's own ratio.
"""

from __future__ import annotations

import bisect
import math
from dataclasses import dataclass
from datetime import datetime, timezone

from .domain import WeatherSample

GRID_DEG = 0.05
GridKey = tuple[int, int]  # (round(lat / GRID_DEG), round(lng / GRID_DEG))

HOUR_S = 3600
MPH_PER_MS = 2.236936
MM_PER_IN = 25.4
SNOW_CM_PER_MM_WATER = 0.7
# A provider's first hour is "now"; trips may depart up to 2 h ago and the weather window
# starts 1 h before departure, so up to this many earlier hours reuse the first value.
MAX_BACKFILL_H = 4
# Longest gap between provider time steps that is interpolated (MET Norway: 6 h after day 2).
MAX_INTERPOLATION_GAP_H = 6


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
    source: str = "Open-Meteo"  # provider label, shown as the weather source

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


@dataclass(frozen=True)
class Instant:
    """Values a provider reports *at* a time step."""

    wind_mph: float
    gust_mph: float | None = None
    temperature_f: float | None = None
    weather_code: int | None = None


def c_to_f(celsius: float | None) -> float | None:
    return None if celsius is None else celsius * 9 / 5 + 32


def ms_to_mph(ms: float | None) -> float | None:
    return None if ms is None else ms * MPH_PER_MS


def snow_depth_in(water_mm: float) -> float:
    """Snow depth (inches) from its water equivalent (mm)."""
    return water_mm * SNOW_CM_PER_MM_WATER / 2.54


def snow_water_in(depth_in: float) -> float:
    """Water equivalent (inches) of a snow depth (inches)."""
    return depth_in / (SNOW_CM_PER_MM_WATER * 10)


def build_series(
    instants: dict[int, Instant],
    precip: dict[int, tuple[float, float]],
    start_h: datetime,
    end_h: datetime,
    source: str,
) -> HourlySeries:
    """Hourly series over ``[start_h, end_h]`` from a provider's time steps.

    ``instants``: unix time of a step → values at that time (any spacing, interpolated
    linearly across gaps up to ``MAX_INTERPOLATION_GAP_H``). ``precip``: unix time of the *end*
    of an hour → ``(rain_in, snow_in)`` for that hour. Raises ``ValueError`` when the steps
    don't cover the window, so the caller can try the next provider.
    """
    if not instants:
        raise ValueError("no forecast steps")
    steps = sorted(instants)
    first, last = steps[0], steps[-1]
    start, end = int(start_h.timestamp()), int(end_h.timestamp())
    if first - start > MAX_BACKFILL_H * HOUR_S or end > last + HOUR_S:
        raise ValueError(f"forecast covers {first}..{last}, window is {start}..{end}")

    times, wind, gust, temp, code, rain, snow = [], [], [], [], [], [], []
    for t in range(start, end + 1, HOUR_S):
        at = _instant_at(instants, steps, t)
        rain_in, snow_in = precip.get(t) or precip.get(max(t, first) + HOUR_S) or (0.0, 0.0)
        times.append(t)
        wind.append(at.wind_mph)
        gust.append(at.gust_mph)
        temp.append(at.temperature_f)
        code.append(at.weather_code)
        rain.append(max(rain_in, 0.0))
        snow.append(max(snow_in, 0.0))
    return HourlySeries(
        times=tuple(times),
        wind_mph=tuple(wind),
        gust_mph=tuple(gust),
        rain_in_hr=tuple(rain),
        snow_in_hr=tuple(snow),
        temperature_f=tuple(temp),
        weather_code=tuple(code),
        source=source,
    )


def _instant_at(instants: dict[int, Instant], steps: list[int], t: int) -> Instant:
    if t in instants:
        return instants[t]
    i = bisect.bisect_left(steps, t)
    if i == 0:
        return instants[steps[0]]  # backfill before the provider's first step
    if i == len(steps):
        return instants[steps[-1]]  # at most one hour past the last step (checked above)
    lo, hi = steps[i - 1], steps[i]
    if hi - lo > MAX_INTERPOLATION_GAP_H * HOUR_S:
        raise ValueError(f"gap of {(hi - lo) / HOUR_S:.0f} h in the forecast")
    a, b = instants[lo], instants[hi]
    f = (t - lo) / (hi - lo)

    def mix(x: float | None, y: float | None) -> float | None:
        return None if x is None or y is None else x + (y - x) * f

    return Instant(
        wind_mph=a.wind_mph + (b.wind_mph - a.wind_mph) * f,
        gust_mph=mix(a.gust_mph, b.gust_mph),
        temperature_f=mix(a.temperature_f, b.temperature_f),
        weather_code=a.weather_code,
    )


def finite(value: object) -> float | None:
    """``value`` as a float, or ``None`` when it is missing or not a finite number."""
    if value is None:
        return None
    try:
        out = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None
