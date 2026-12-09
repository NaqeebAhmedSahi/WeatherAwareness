"""Open-Meteo client: request shape, batching, dedupe, caching, hour matching, errors."""

from __future__ import annotations

import dataclasses
import json
from datetime import datetime, timedelta, timezone

import pytest
import requests
from django.conf import settings

from trips.services import risk, weather
from trips.services.domain import RiskLevel, WeatherSample
from trips.services.errors import WeatherUnavailable
from trips.services.weather_codes import describe_code, summarize
from trips.tests.provider_mocks import load_fixture, open_meteo_callback, query

FORECAST = f"{settings.OPEN_METEO_BASE_URL}/v1/forecast"
NOW = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)


def forecast_calls(mocked):
    return [c for c in mocked.calls if "/v1/forecast" in c.request.url]


def test_request_asks_for_risk_units_and_exact_hour_window(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    start = NOW + timedelta(hours=2, minutes=40)
    weather.fetch_hourly([(-105.0, 39.75)], start, start + timedelta(hours=3, minutes=5))
    params = query(mocked.calls[0].request)
    assert (
        params["hourly"]
        == "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall,temperature_2m,weather_code"
    )
    assert params["wind_speed_unit"] == "mph"
    assert params["precipitation_unit"] == "inch"
    assert params["temperature_unit"] == "fahrenheit"
    assert params["timezone"] == "GMT"
    assert params["timeformat"] == "unixtime"
    # Whole hours covering [start, end]: floor(start) … ceil(end).
    assert params["start_hour"] == (NOW + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M")
    assert params["end_hour"] == (NOW + timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M")
    assert (params["latitude"], params["longitude"]) == ("39.75", "-105.00")


def test_points_are_deduped_on_a_005_degree_grid(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    points = [(-105.0, 39.75), (-105.01, 39.76), (-104.99, 39.74), (-105.2, 39.75)]
    result = weather.fetch_hourly(points, NOW, NOW + timedelta(hours=2))
    assert len(result) == 2
    assert query(mocked.calls[0].request)["latitude"].count(",") == 1
    assert weather.series_for(result, points[1]) is weather.series_for(result, points[0])


def test_batches_of_at_most_100_locations(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    points = [(-110.0 + 0.1 * i, 40.0 + 0.1 * (i % 7)) for i in range(250)]
    result = weather.fetch_hourly(points, NOW, NOW + timedelta(hours=1))
    sizes = sorted(len(query(c.request)["latitude"].split(",")) for c in forecast_calls(mocked))
    assert sizes == [50, 100, 100]
    assert len(result) == 250
    for p in points:  # every point maps to its own series with the right coordinates
        assert weather.series_for(result, p).times


def test_series_are_cached_per_point_and_window(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    points = [(-105.0, 39.75), (-106.0, 39.75)]
    weather.fetch_hourly(points, NOW, NOW + timedelta(hours=2))
    weather.fetch_hourly(points, NOW, NOW + timedelta(hours=2))
    assert len(forecast_calls(mocked)) == 1
    weather.fetch_hourly(points + [(-107.0, 39.75)], NOW, NOW + timedelta(hours=2))
    assert query(forecast_calls(mocked)[1].request)["latitude"] == "39.75"  # only the new one
    weather.fetch_hourly(points, NOW, NOW + timedelta(hours=5))  # different window → refetch
    assert len(forecast_calls(mocked)) == 3


def test_parses_real_payload_rain_is_rain_plus_showers(mocked):
    payload = load_fixture("open_meteo_two_locations.json")
    payload[0]["hourly"]["rain"] = [0.01, 0.02, 0.0, 0.0]
    payload[0]["hourly"]["showers"] = [0.03, 0.0, 0.1, 0.0]
    mocked.get(FORECAST, json=payload)
    start = datetime.fromtimestamp(payload[0]["hourly"]["time"][0], tz=timezone.utc)
    result = weather.fetch_hourly(
        [(-87.90, 43.05), (-89.40, 43.10)], start, start + timedelta(hours=3)
    )
    series = weather.series_for(result, (-87.90, 43.05))
    assert series.rain_in_hr == pytest.approx((0.04, 0.02, 0.1, 0.0))
    assert series.wind_mph == tuple(payload[0]["hourly"]["wind_speed_10m"])
    assert series.snow_in_hr == tuple(payload[0]["hourly"]["snowfall"])
    assert series.weather_code[0] == payload[0]["hourly"]["weather_code"][0]


def test_single_location_response_is_an_object(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    result = weather.fetch_hourly([(-105.0, 39.75)], NOW, NOW + timedelta(hours=1))
    assert len(result) == 1


def test_missing_values_become_zero_or_none(mocked):
    mocked.add_callback(
        "GET",
        FORECAST,
        callback=open_meteo_callback(
            lambda lat, lng, t: {
                "wind": None,
                "gust": None,
                "rain": None,
                "showers": None,
                "snow": None,
                "temp": None,
                "code": None,
            }
        ),
    )
    result = weather.fetch_hourly([(-105.0, 39.75)], NOW, NOW + timedelta(hours=1))
    _, sample = weather.sample_at(weather.series_for(result, (-105.0, 39.75)), NOW)
    assert sample == WeatherSample(
        wind_mph=0.0,
        rain_in_hr=0.0,
        snow_in_hr=0.0,
        gust_mph=None,
        temperature_f=None,
        weather_code=None,
    )


# --------------------------------------------------------------------------- hour matching


def _series(hours=4):
    t0 = int(NOW.timestamp())
    times = tuple(t0 + 3600 * k for k in range(hours))
    return weather.HourlySeries(
        times=times,
        wind_mph=tuple(float(k) for k in range(hours)),
        gust_mph=(None,) * hours,
        rain_in_hr=(0.0,) * hours,
        snow_in_hr=(0.0,) * hours,
        temperature_f=(None,) * hours,
        weather_code=(None,) * hours,
    )


@pytest.mark.parametrize(
    ("offset", "expected_hour"),
    [
        (timedelta(0), 0),
        (timedelta(minutes=29, seconds=59), 0),
        (timedelta(minutes=30), 1),  # exactly half past rounds up
        (timedelta(hours=2, minutes=10), 2),
        (timedelta(hours=-3), 0),  # before the series → first hour
        (timedelta(hours=9), 3),  # after the series → last hour
    ],
)
def test_nearest_forecast_hour(offset, expected_hour):
    forecast_time, sample = weather.sample_at(_series(), NOW + offset)
    assert forecast_time == NOW + timedelta(hours=expected_hour)
    assert sample.wind_mph == float(expected_hour)


def test_precipitation_comes_from_the_hour_containing_the_eta():
    series = dataclasses.replace(
        _series(), rain_in_hr=(0.0, 0.1, 0.3, 0.6), snow_in_hr=(0.0, 0.5, 1.0, 2.0)
    )
    forecast_time, sample = weather.sample_at(series, NOW + timedelta(hours=1, minutes=10))
    # Wind is instantaneous → nearest hour (1:00)…
    assert forecast_time == NOW + timedelta(hours=1) and sample.wind_mph == 1.0
    # …rain/snow are preceding-hour sums → the 1:00–2:00 total, stamped 2:00.
    assert (sample.rain_in_hr, sample.snow_in_hr) == (0.3, 1.0)
    _, on_the_hour = weather.sample_at(series, NOW + timedelta(hours=2))
    assert on_the_hour.rain_in_hr == 0.3


def test_risk_is_classified_on_the_reported_precision():
    shown = weather.at_report_precision(
        WeatherSample(wind_mph=54.96, rain_in_hr=0.248, snow_in_hr=0.496)
    )
    assert (shown.wind_mph, shown.rain_in_hr, shown.snow_in_hr) == (55.0, 0.25, 0.5)
    assessed = risk.assess(shown, 0)
    # What the driver reads ("0.25 in/hr", "55.0 mph") is exactly what was classified.
    assert assessed.rain_level == RiskLevel.HIGH
    assert assessed.snow_level == RiskLevel.MODERATE
    assert assessed.wind_level == RiskLevel.NO_TRAVEL


def test_same_point_different_departures_match_different_hours():
    series = _series()
    first, _ = weather.sample_at(series, NOW + timedelta(minutes=10))
    later, _ = weather.sample_at(series, NOW + timedelta(hours=1, minutes=50))
    assert first != later


def test_window_is_clamped_to_the_provider_horizon(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    start = NOW + timedelta(days=14)
    weather.fetch_hourly([(-105.0, 39.75)], start, start + timedelta(days=5))
    params = query(mocked.calls[0].request)
    last = datetime.strptime(params["end_hour"], "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)
    today = NOW.replace(hour=0)
    assert last == today + timedelta(days=weather.FORECAST_LAST_DAY, hours=23)


# --------------------------------------------------------------------------- errors


def test_open_meteo_error_body_maps_to_weather_unavailable(mocked):
    mocked.get(
        FORECAST,
        status=400,
        json={"error": True, "reason": "Parameter 'start_hour' is out of allowed range"},
    )
    with pytest.raises(WeatherUnavailable) as excinfo:
        weather.fetch_hourly([(-105.0, 39.75)], NOW, NOW + timedelta(hours=1))
    assert "forecast" in excinfo.value.message
    assert excinfo.value.http_status == 502


def test_rate_limit_message(mocked):
    mocked.get(
        FORECAST, status=429, json={"error": True, "reason": "Minutely API request limit exceeded"}
    )
    with pytest.raises(WeatherUnavailable) as excinfo:
        weather.fetch_hourly([(-105.0, 39.75)], NOW, NOW + timedelta(hours=1))
    assert "rate-limiting" in excinfo.value.message


def test_server_error_and_timeout(mocked):
    mocked.get(FORECAST, status=500)
    with pytest.raises(WeatherUnavailable):
        weather.fetch_hourly([(-105.0, 39.75)], NOW, NOW + timedelta(hours=1))
    mocked.replace("GET", FORECAST, body=requests.exceptions.ReadTimeout("slow"))
    with pytest.raises(WeatherUnavailable):
        weather.fetch_hourly([(-105.0, 39.75)], NOW, NOW + timedelta(hours=1))


def test_location_count_mismatch_is_an_error(mocked):
    mocked.add_callback("GET", FORECAST, callback=open_meteo_callback())
    one = json.loads(open_meteo_callback()(_FakeRequest([39.75], [-105.0]))[2])
    mocked.replace("GET", FORECAST, json=[one])
    with pytest.raises(WeatherUnavailable):
        weather.fetch_hourly([(-105.0, 39.75), (-106.0, 39.75)], NOW, NOW + timedelta(hours=1))


def test_failure_in_one_parallel_batch_fails_the_fetch(mocked):
    calls = {"n": 0}
    ok = open_meteo_callback()

    def flaky(request):
        calls["n"] += 1
        return (500, {}, "boom") if calls["n"] == 2 else ok(request)

    mocked.add_callback("GET", FORECAST, callback=flaky)
    points = [(-110.0 + 0.1 * i, 40.0) for i in range(250)]
    with pytest.raises(WeatherUnavailable):
        weather.fetch_hourly(points, NOW, NOW + timedelta(hours=1))


class _FakeRequest:
    def __init__(self, lats, lngs):
        hour = NOW.strftime("%Y-%m-%dT%H:%M")
        self.url = (
            f"{FORECAST}?latitude={','.join(map(str, lats))}&longitude={','.join(map(str, lngs))}"
            f"&start_hour={hour}&end_hour={hour}"
        )


# --------------------------------------------------------------------------- summaries


def test_wmo_codes():
    assert describe_code(71) == "Slight snow"
    assert describe_code(95) == "Thunderstorm"
    assert describe_code(None) is None
    assert describe_code(12345) is None


def test_summary_prefers_severe_amounts_and_notes_wind():
    calm = WeatherSample(wind_mph=12.3, rain_in_hr=0.0, snow_in_hr=0.02, weather_code=71)
    assert summarize(calm) == "Slight snow"
    assert (
        summarize(WeatherSample(wind_mph=30, rain_in_hr=0, snow_in_hr=0, weather_code=0))
        == "Clear sky, windy"
    )
    assert (
        summarize(WeatherSample(wind_mph=60, rain_in_hr=0, snow_in_hr=2.5, weather_code=0))
        == "Blizzard"
    )
    assert (
        summarize(WeatherSample(wind_mph=5, rain_in_hr=0.7, snow_in_hr=0, weather_code=3))
        == "Heavy rain"
    )
    assert (
        summarize(WeatherSample(wind_mph=40, rain_in_hr=0, snow_in_hr=0))
        == "No precipitation, high winds"
    )


@pytest.mark.live
def test_live_open_meteo_batch():
    start = datetime.now(timezone.utc)
    result = weather.fetch_hourly(
        [(-105.0, 39.75), (-111.9, 40.76)], start, start + timedelta(hours=3)
    )
    assert len(result) == 2
    for series in result.values():
        assert len(series.times) >= 4
