"""Weather provider failover: Open-Meteo first, then backups, with quota cooldowns."""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone

import pytest
import responses
from django.core.cache import cache

from trips.services import weather
from trips.services.errors import WeatherUnavailable
from trips.services.http import _rate_limit_cooldown_s
from trips.services.weather_fallbacks import (
    MetNorway,
    OpenWeatherMap,
    PirateWeather,
    VisualCrossing,
    WeatherApi,
    split_precip_mm,
    wmo_from_owm,
    wmo_from_text,
)
from trips.services.weather_series import Instant, build_series

OPEN_METEO = re.compile(r"https://api\.open-meteo\.com/v1/forecast.*")
MET = re.compile(r"https://api\.met\.no/weatherapi/locationforecast/2\.0/complete.*")
DAILY = {"error": True, "reason": "Daily API request limit exceeded. Please try again tomorrow."}


def hour(dt: datetime) -> int:
    return int(dt.timestamp())


@pytest.fixture
def now_h():
    return datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)


def met_payload(
    start: datetime, hours: int = 70, wind_ms: float = 10.0, precip_mm: float = 2.0, symbol="snow"
):
    steps = []
    for i in range(hours):
        t = start + timedelta(hours=i)
        steps.append(
            {
                "time": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "data": {
                    "instant": {"details": {"wind_speed": wind_ms, "air_temperature": -2.0}},
                    "next_1_hours": {
                        "summary": {"symbol_code": symbol},
                        "details": {"precipitation_amount": precip_mm},
                    },
                },
            }
        )
    # Then 6-hourly steps, like the real feed after ~2.5 days.
    t = start + timedelta(hours=hours)
    for _ in range(8):
        steps.append(
            {
                "time": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "data": {
                    "instant": {"details": {"wind_speed": wind_ms, "air_temperature": 5.0}},
                    "next_6_hours": {
                        "summary": {"symbol_code": "rain"},
                        "details": {"precipitation_amount": 6.0},
                    },
                },
            }
        )
        t += timedelta(hours=6)
    return {"properties": {"timeseries": steps}}


# --------------------------------------------------------------------------- the chain


@responses.activate
def test_open_meteo_quota_falls_back_to_met_norway_and_cools_down(settings, now_h):
    settings.WEATHER_PROVIDERS = ["open-meteo", "met-norway"]
    om = responses.get(OPEN_METEO, json=DAILY, status=429)
    met = responses.get(MET, json=met_payload(now_h - timedelta(hours=1)))
    points = [(-87.65, 41.85), (-90.2, 38.63)]

    series = weather.fetch_hourly(points, now_h, now_h + timedelta(hours=6))

    assert {s.source for s in series.values()} == {"MET Norway"}
    assert met.call_count == 2  # one request per location
    s = weather.series_for(series, points[0])
    assert s.wind_mph[0] == pytest.approx(22.37, abs=0.01)  # 10 m/s
    assert s.snow_in_hr[1] == pytest.approx(2.0 * 0.7 / 2.54, abs=1e-6)  # 2 mm water as snow
    assert s.rain_in_hr[1] == 0.0
    assert cache.get("wx:cooldown:open-meteo")

    calls = om.call_count
    weather.fetch_hourly([(-100.0, 40.0)], now_h, now_h + timedelta(hours=6))
    assert om.call_count == calls  # Open-Meteo skipped while cooling down


@responses.activate
def test_partial_failure_only_sends_the_missing_locations_to_the_backup(
    settings, now_h, monkeypatch
):
    settings.WEATHER_PROVIDERS = ["open-meteo", "met-norway"]

    def flaky(keys, start_h, end_h):
        if len(keys) == 1 and keys[0][0] > 900:  # the second batch
            raise WeatherUnavailable("busy", cooldown_s=60)
        return [
            build_series(
                {hour(start_h): Instant(5.0), hour(end_h): Instant(5.0)},
                {},
                start_h,
                end_h,
                "Open-Meteo",
            )
            for _ in keys
        ]

    monkeypatch.setattr(weather, "_fetch_batch", flaky)
    monkeypatch.setattr(weather, "BATCH_SIZE", 1)
    met = responses.get(MET, json=met_payload(now_h - timedelta(hours=1)))
    series = weather.fetch_hourly(
        [(-87.65, 41.85), (-87.65, 46.0)], now_h, now_h + timedelta(hours=3)
    )
    assert sorted(s.source for s in series.values()) == ["MET Norway", "Open-Meteo"]
    assert met.call_count == 1
    assert weather.sources_of(series) == ["Open-Meteo", "MET Norway"]


@responses.activate
def test_all_providers_failing_raises_open_meteos_message(settings, now_h):
    settings.WEATHER_PROVIDERS = ["open-meteo", "met-norway"]
    responses.get(OPEN_METEO, json=DAILY, status=429)
    responses.get(MET, status=503)
    with pytest.raises(WeatherUnavailable) as excinfo:
        weather.fetch_hourly([(-87.65, 41.85)], now_h, now_h + timedelta(hours=3))
    assert "daily request limit" in excinfo.value.message
    assert "backup weather services" in excinfo.value.message


def test_keyed_providers_are_skipped_until_their_key_is_set(settings):
    settings.WEATHER_PROVIDERS = [
        "open-meteo",
        "weatherapi",
        "pirate-weather",
        "met-norway",
        "nope",
    ]
    settings.WEATHERAPI_KEY = ""
    settings.PIRATE_WEATHER_API_KEY = ""
    assert [p.id for p in weather.configured_providers()] == ["open-meteo", "met-norway"]
    settings.PIRATE_WEATHER_API_KEY = "k"
    assert [p.id for p in weather.configured_providers()] == [
        "open-meteo",
        "pirate-weather",
        "met-norway",
    ]


@responses.activate
def test_short_horizon_provider_hands_long_windows_to_the_next(settings, now_h):
    settings.WEATHER_PROVIDERS = ["openweathermap", "met-norway"]
    settings.OPENWEATHERMAP_API_KEY = "owm-secret"
    hourly = [
        {"dt": hour(now_h + timedelta(hours=i)), "wind_speed": 5, "temp": 30} for i in range(48)
    ]
    responses.get(re.compile(r"https://api\.openweathermap\.org/.*"), json={"hourly": hourly})
    responses.get(MET, json=met_payload(now_h - timedelta(hours=1)))
    series = weather.fetch_hourly([(-87.65, 41.85)], now_h, now_h + timedelta(hours=60))
    assert next(iter(series.values())).source == "MET Norway"


@responses.activate
def test_api_keys_never_reach_the_logs(settings, now_h, caplog):
    settings.WEATHER_PROVIDERS = ["weatherapi"]
    settings.WEATHERAPI_KEY = "super-secret-key"
    responses.get(
        re.compile(r"https://api\.weatherapi\.com/.*"), status=500, body="boom super-secret-key"
    )
    with caplog.at_level(logging.DEBUG), pytest.raises(WeatherUnavailable):
        weather.fetch_hourly([(-87.65, 41.85)], now_h, now_h + timedelta(hours=3))
    assert "super-secret-key" not in caplog.text
    assert "***" in caplog.text


@pytest.mark.parametrize(
    ("reason", "minimum", "maximum"),
    [
        ("Daily API request limit exceeded", 60, 24 * 3600),
        ("Hourly API request limit exceeded", 60, 3600),
        ("Minutely API request limit exceeded", 60, 60),
    ],
)
def test_cooldown_lasts_until_the_quota_resets(reason, minimum, maximum):
    now = datetime(2026, 12, 9, 13, 20, tzinfo=timezone.utc)
    cooldown = _rate_limit_cooldown_s(reason, now)
    assert minimum <= cooldown <= maximum
    if "Daily" in reason:
        assert cooldown == pytest.approx((10 * 60 + 40) * 60)  # until 00:00 UTC


# --------------------------------------------------------------------------- series building


def test_build_series_backfills_the_past_hour_and_interpolates_gaps(now_h):
    instants = {
        hour(now_h): Instant(10.0, None, 30.0, 3),
        hour(now_h + timedelta(hours=6)): Instant(40.0, None, 42.0, 71),
    }
    precip = {hour(now_h + timedelta(hours=1)): (0.1, 0.0)}
    s = build_series(instants, precip, now_h - timedelta(hours=1), now_h + timedelta(hours=6), "X")
    assert s.times[0] == hour(now_h - timedelta(hours=1))
    assert s.wind_mph[0] == 10.0  # backfilled
    assert s.wind_mph[4] == pytest.approx(25.0)  # 3 h into a 6 h gap
    assert s.rain_in_hr[2] == 0.1  # the hour ending now+1h


def test_build_series_rejects_windows_it_cannot_cover(now_h):
    instants = {hour(now_h + timedelta(hours=i)): Instant(5.0) for i in range(10)}
    with pytest.raises(ValueError):
        build_series(instants, {}, now_h, now_h + timedelta(hours=20), "X")
    with pytest.raises(ValueError):
        build_series(instants, {}, now_h - timedelta(hours=8), now_h + timedelta(hours=5), "X")


# --------------------------------------------------------------------------- adapters


def test_met_norway_expands_six_hourly_steps(now_h):
    start = now_h - timedelta(hours=1)
    instants, precip = MetNorway().parse(met_payload(start, hours=10))
    s = build_series(instants, precip, now_h, now_h + timedelta(hours=30), "MET Norway")
    six_hourly_hour = s.times.index(hour(start + timedelta(hours=12)))
    assert s.rain_in_hr[six_hourly_hour] == pytest.approx(1.0 / 25.4)  # 6 mm over 6 h, as rain
    assert s.snow_in_hr[six_hourly_hour] == 0.0
    assert s.temperature_f[1] == pytest.approx(28.4)  # -2 °C


def test_weatherapi_units_and_alignment(now_h):
    t = hour(now_h)
    data = {"forecast": {"forecastday": [{"hour": [
        {"time_epoch": t, "wind_mph": 30.5, "gust_mph": 41.0, "precip_in": 0.2, "snow_cm": 2.54, "temp_f": 30.0, "condition": {"text": "Moderate snow"}},
        {"time_epoch": t + 3600, "wind_mph": 31.0, "precip_in": 0.0, "snow_cm": 0.0, "temp_f": 31.0, "condition": {"text": "Overcast"}},
    ]}]}}  # fmt: skip
    instants, precip = WeatherApi().parse(data)
    assert instants[t].wind_mph == 30.5 and instants[t].weather_code == 73
    rain, snow = precip[t + 3600]  # the hour starting at t ends at t+1h
    assert snow == pytest.approx(1.0)
    assert rain == pytest.approx(0.2 - 1.0 / 7)


def test_pirate_weather_snow_and_rain():
    data = {"hourly": {"data": [
        {"time": 0, "windSpeed": 12, "windGust": 20, "precipIntensity": 0.05, "precipType": "snow", "precipAccumulation": 0.6, "temperature": 28, "icon": "snow"},
        {"time": 3600, "windSpeed": 14, "precipIntensity": 0.3, "precipType": "rain", "temperature": 40, "icon": "rain"},
    ]}}  # fmt: skip
    instants, precip = PirateWeather().parse(data)
    assert precip[3600] == (0.0, 0.6)
    assert precip[7200] == (0.3, 0.0)
    assert instants[0].weather_code == 73 and instants[3600].weather_code == 63


def test_visual_crossing_and_openweathermap_units():
    vc = {
        "days": [
            {
                "hours": [
                    {
                        "datetimeEpoch": 0,
                        "windspeed": 20,
                        "windgust": 30,
                        "precip": 0.5,
                        "snow": 0.0,
                        "temp": 50,
                        "conditions": "Rain, Overcast",
                    }
                ]
            }
        ]
    }
    instants, precip = VisualCrossing().parse(vc)
    assert precip[3600] == (0.5, 0.0) and instants[0].weather_code == 63
    owm = {
        "hourly": [
            {
                "dt": 0,
                "wind_speed": 25,
                "wind_gust": 35,
                "temp": 20,
                "snow": {"1h": 10.0},
                "weather": [{"id": 601}],
            }
        ]
    }
    instants, precip = OpenWeatherMap().parse(owm)
    assert precip[3600] == (0.0, pytest.approx(10 * 0.7 / 2.54))
    assert instants[0].weather_code == 73


def test_condition_text_maps_to_wmo_codes():
    assert wmo_from_text("lightsnowshowers_day") == 85
    assert wmo_from_text("partlycloudy_night") == 2
    assert wmo_from_text("Light freezing rain") == 66
    assert wmo_from_text("clear-day") == 0
    assert wmo_from_text("heavyrainandthunder") == 95
    assert wmo_from_text("lightsleet") == 68
    assert wmo_from_text(None) is None
    assert wmo_from_owm(502) == 65 and wmo_from_owm("x") is None


def test_precipitation_split_by_symbol_or_temperature():
    assert split_precip_mm(2.54, "rain", 5.0) == (0.1, 0.0)
    rain, snow = split_precip_mm(2.54, "sleet", 0.0)
    assert rain == pytest.approx(0.05) and snow > 0
    assert split_precip_mm(2.54, None, -3.0)[0] == 0.0
