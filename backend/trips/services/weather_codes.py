"""WMO weather interpretation codes (as used by Open-Meteo) → short driver-facing summaries."""

from __future__ import annotations

from .domain import WeatherSample

WMO_SUMMARIES: dict[int, str] = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Freezing fog",
    51: "Light drizzle",
    53: "Drizzle",
    55: "Dense drizzle",
    56: "Light freezing drizzle",
    57: "Freezing drizzle",
    61: "Slight rain",
    63: "Moderate rain",
    65: "Heavy rain",
    66: "Light freezing rain",
    67: "Heavy freezing rain",
    68: "Rain and snow",  # not sent by Open-Meteo; backup providers' "sleet"
    71: "Slight snow",
    73: "Moderate snow",
    75: "Heavy snow",
    77: "Snow grains",
    80: "Slight rain showers",
    81: "Rain showers",
    82: "Violent rain showers",
    85: "Slight snow showers",
    86: "Heavy snow showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Thunderstorm with heavy hail",
}

_HEAVY_SNOW_CODES = {75, 86}
_HEAVY_RAIN_CODES = {65, 67, 82, 95, 96, 99}


def describe_code(code: int | None) -> str | None:
    """The WMO summary for ``code``, or ``None`` if missing/unknown."""
    return WMO_SUMMARIES.get(code) if code is not None else None


def summarize(sample: WeatherSample) -> str:
    """One short phrase for a checkpoint / tooltip.

    Uses the provider's WMO code, but lets the hourly amounts win when they are clearly more
    severe than the code says (e.g. the simulated storm overlay adds snow and wind to a live
    "Clear sky" hour), and appends a wind note from 25 mph (the Moderate wind threshold).
    """
    wind, rain, snow = sample.wind_mph, sample.rain_in_hr, sample.snow_in_hr
    if snow >= 1.0 and wind >= 35:
        return "Blizzard"
    text = describe_code(sample.weather_code)
    if snow >= 1.0 and sample.weather_code not in _HEAVY_SNOW_CODES:
        text = "Heavy snow"
    elif rain >= 0.5 and sample.weather_code not in _HEAVY_RAIN_CODES:
        text = "Heavy rain"
    elif text is None:
        text = "Snow" if snow > 0 else "Rain" if rain > 0 else "No precipitation"
    if wind >= 35:
        return f"{text}, high winds"
    if wind >= 25:
        return f"{text}, windy"
    return text
