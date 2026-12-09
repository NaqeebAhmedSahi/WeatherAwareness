"""The weather source picked in the app, with the user's own API key."""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import pytest
import responses
from django.core.cache import cache

from trips.services import weather
from trips.services.domain import WeatherChoice
from trips.services.errors import WeatherUnavailable

WEATHERAPI = re.compile(r"https://api\.weatherapi\.com/v1/forecast\.json.*")
USER_KEY = "userKey1234567890abcdef"
OTHER_KEY = "otherKey0987654321fedcba"
NOW = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)


def weatherapi_payload(start: datetime, hours: int = 80, wind_mph: float = 12.0) -> dict:
    t0 = int(start.timestamp())
    return {
        "forecast": {
            "forecastday": [
                {
                    "hour": [
                        {
                            "time_epoch": t0 + h * 3600,
                            "wind_mph": wind_mph,
                            "gust_mph": wind_mph + 8,
                            "precip_in": 0.0,
                            "snow_cm": 0.0,
                            "temp_f": 38.0,
                            "condition": {"text": "Overcast"},
                        }
                        for h in range(hours)
                    ]
                }
            ]
        }
    }


def post(client, url, payload, key=None):
    headers = {"X-Weather-Api-Key": key} if key is not None else {}
    return client.post(
        url, data=json.dumps(payload), content_type="application/json", headers=headers
    )


def analyze_payload(**overrides):
    payload = {
        "origin": {"label": "Milwaukee, WI", "lat": None, "lng": None},
        "destination": {"label": "Madison, WI", "lat": None, "lng": None},
        "departure_time": (NOW + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "load_lb": 38000,
        "sample_interval_mi": 25,
        "apply_hos": True,
        "scenario": "live",
    }
    payload.update(overrides)
    return payload


def heatmap_payload(**overrides):
    payload = {
        "routes": [[[-87.9, 43.04], [-88.6, 43.1], [-89.38, 43.07]]],
        "departure_time": NOW.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "load_lb": 38000,
        "scenario": None,
    }
    payload.update(overrides)
    return payload


def keys_sent(calls) -> set[str]:
    return {parse_qs(urlparse(c.request.url).query)["key"][0] for c in calls}


# --------------------------------------------------------------------------- catalog


def test_providers_endpoint_lists_every_source_in_order(client, settings):
    settings.VISUAL_CROSSING_API_KEY = "server-side-key"
    body = client.get("/api/weather/providers/").json()

    assert body["default"] == "auto"
    ids = [p["id"] for p in body["providers"]]
    assert ids == [
        "auto",
        "open-meteo",
        "met-norway",
        "weatherapi",
        "pirate-weather",
        "visual-crossing",
        "openweathermap",
    ]
    by_id = {p["id"]: p for p in body["providers"]}
    assert not by_id["open-meteo"]["needs_key"] and not by_id["met-norway"]["needs_key"]
    assert by_id["weatherapi"]["needs_key"] and not by_id["weatherapi"]["server_key"]
    assert by_id["weatherapi"]["key_url"].startswith("https://")
    assert by_id["visual-crossing"]["server_key"]  # the server's key, never the key itself
    assert "server-side-key" not in json.dumps(body)


# --------------------------------------------------------------------------- validation


def test_keyed_source_without_a_key_is_a_validation_error(client):
    response = post(client, "/api/heatmap/", heatmap_payload(weather_provider="weatherapi"))

    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    assert error["fields"] == {"weather_api_key": ["Enter your WeatherAPI.com API key."]}
    assert error["message"] == "Weather API key: Enter your WeatherAPI.com API key."


def test_a_server_key_makes_the_users_key_optional(settings):
    from trips.api.serializers import HeatmapRequestSerializer

    settings.WEATHERAPI_KEY = "server-side-key"
    payload = HeatmapRequestSerializer(data=heatmap_payload(weather_provider="weatherapi"))
    assert payload.is_valid(), payload.errors
    assert payload.weather_choice() == WeatherChoice("weatherapi", "")


@pytest.mark.parametrize("key", ["short", "has space 12345", "../../etc/passwd", "a" * 129])
def test_malformed_keys_are_rejected(client, key):
    response = post(
        client, "/api/heatmap/", heatmap_payload(weather_provider="weatherapi"), key=key
    )
    assert response.status_code == 400
    assert "weather_api_key" in response.json()["error"]["fields"]


def test_unknown_source_is_rejected(client):
    response = post(client, "/api/heatmap/", heatmap_payload(weather_provider="accuweather"))
    assert response.status_code == 400
    assert "weather_provider" in response.json()["error"]["fields"]


def test_keyless_source_ignores_the_key_header():
    from trips.api.serializers import HeatmapRequestSerializer

    payload = HeatmapRequestSerializer(
        data=heatmap_payload(weather_provider="met-norway"),
        context={"weather_api_key": USER_KEY},
    )
    assert payload.is_valid(), payload.errors
    assert payload.weather_choice() == WeatherChoice("met-norway", "")


def test_the_key_never_shows_in_repr():
    assert USER_KEY not in repr(WeatherChoice("weatherapi", USER_KEY))


# --------------------------------------------------------------------------- analyze


def test_analyze_uses_the_chosen_provider_with_the_users_key(client, providers):
    wapi = providers.rsps.get(WEATHERAPI, json=weatherapi_payload(NOW - timedelta(hours=3)))

    response = post(
        client, "/api/analyze/", analyze_payload(weather_provider="weatherapi"), key=USER_KEY
    )

    assert response.status_code == 200, response.content
    body = response.json()
    assert body["sources"]["weather"] == "WeatherAPI.com"
    assert body["trip"]["weather_provider"] == "weatherapi"
    assert not any("forecasts came from" in w.lower() for w in body["warnings"])
    assert wapi.call_count > 0 and keys_sent(wapi.calls) == {USER_KEY}
    assert providers.calls_to("open-meteo") == 0
    assert USER_KEY not in response.content.decode()


def test_a_rejected_key_falls_back_and_says_why(client, providers, caplog):
    providers.rsps.get(WEATHERAPI, status=401, json={"error": {"code": 2006}})

    with caplog.at_level(logging.DEBUG):
        response = post(
            client, "/api/analyze/", analyze_payload(weather_provider="weatherapi"), key=USER_KEY
        )

    assert response.status_code == 200, response.content
    body = response.json()
    assert body["sources"]["weather"] == "Open-Meteo"
    assert (
        "WeatherAPI.com rejected the API key. Check the key and that your plan includes this "
        "API. Forecasts came from Open-Meteo instead." in body["warnings"]
    )
    assert USER_KEY not in response.content.decode()
    assert USER_KEY not in caplog.text


def test_auto_keeps_the_open_meteo_first_chain(client, providers):
    response = post(client, "/api/analyze/", analyze_payload())
    assert response.status_code == 200
    assert response.json()["trip"]["weather_provider"] == "auto"
    assert response.json()["sources"]["weather"] == "Open-Meteo"


# --------------------------------------------------------------------------- caches and cooldowns


def test_each_key_gets_its_own_cache_and_cooldown(mocked):
    def weatherapi(request):
        if parse_qs(urlparse(request.url).query)["key"] == [USER_KEY]:
            return 401, {}, json.dumps({"error": {"code": 2006}})
        return 200, {}, json.dumps(weatherapi_payload(NOW - timedelta(hours=3)))

    wapi = mocked.add_callback(responses.GET, WEATHERAPI, callback=weatherapi)
    mocked.get(
        re.compile(r"https://api\.open-meteo\.com/.*"),
        status=400,
        json={"error": True, "reason": "test"},
    )
    point = [(-87.65, 41.85)]
    bad = WeatherChoice("weatherapi", USER_KEY)

    with pytest.raises(WeatherUnavailable) as raised:
        weather.fetch_hourly(point, NOW, NOW + timedelta(hours=3), bad)
    assert "rejected the API key" in str(raised.value)

    tag_scope = weather.cache_scope(bad)
    assert tag_scope.startswith("weatherapi:") and USER_KEY not in tag_scope
    assert cache.get(f"wx:cooldown:{tag_scope}")  # this key rests...
    assert cache.get("wx:cooldown:weatherapi") is None  # ...the server's key does not
    assert weather.cache_scope(WeatherChoice("weatherapi", OTHER_KEY)) != tag_scope
    assert weather.cache_scope(WeatherChoice("met-norway", USER_KEY)) == "met-norway"
    assert weather.cache_scope(WeatherChoice()) == "auto"

    calls = wapi.call_count
    with pytest.raises(WeatherUnavailable):  # the rejected key rests: not asked again
        weather.fetch_hourly(point, NOW, NOW + timedelta(hours=3), bad)
    assert wapi.call_count == calls

    other = WeatherChoice("weatherapi", OTHER_KEY)
    good = weather.fetch_hourly(point, NOW, NOW + timedelta(hours=3), other)
    assert {s.source for s in good.values()} == {"WeatherAPI.com"}  # a new key is tried at once
    assert wapi.call_count == calls + 1


def test_switching_source_does_not_reuse_another_sources_forecast(mocked):
    mocked.get(WEATHERAPI, json=weatherapi_payload(NOW - timedelta(hours=3), wind_mph=40.0))
    mocked.get(
        re.compile(r"https://api\.met\.no/.*"),
        json={"properties": {"timeseries": []}},
    )
    point = [(-87.65, 41.85)]
    first = weather.fetch_hourly(
        point, NOW, NOW + timedelta(hours=3), WeatherChoice("weatherapi", USER_KEY)
    )
    assert {s.source for s in first.values()} == {"WeatherAPI.com"}
    # The same cell and window from a different source is fetched again, not read from cache.
    with pytest.raises(WeatherUnavailable):
        weather.fetch_hourly(point, NOW, NOW + timedelta(hours=3), WeatherChoice("met-norway"))


# --------------------------------------------------------------------------- key test endpoint


def test_key_test_endpoint_reports_a_sample(client, mocked):
    mocked.get(WEATHERAPI, json=weatherapi_payload(NOW - timedelta(hours=3), wind_mph=7.24))

    response = post(client, "/api/weather/test/", {"weather_provider": "weatherapi"}, USER_KEY)

    assert response.status_code == 200, response.content
    body = response.json()
    assert body["ok"] is True and body["provider"] == "WeatherAPI.com"
    assert body["sample"]["wind_mph"] == 7.2
    assert body["sample"]["temperature_f"] == 38.0
    assert body["sample"]["summary"] == "Overcast"
    assert body["sample"]["time"].endswith("Z")


def test_key_test_endpoint_explains_a_rejected_key(client, mocked):
    mocked.get(WEATHERAPI, status=403, json={"error": {"code": 2008}})

    response = post(client, "/api/weather/test/", {"weather_provider": "weatherapi"}, USER_KEY)

    assert response.status_code == 502
    error = response.json()["error"]
    assert error["code"] == "weather_unavailable"
    assert error["message"] == (
        "WeatherAPI.com rejected the API key. Check the key and that your plan includes this API."
    )
    assert USER_KEY not in response.content.decode()


def test_key_test_endpoint_needs_a_key_for_keyed_sources(client):
    response = post(client, "/api/weather/test/", {"weather_provider": "pirate-weather"})
    assert response.status_code == 400
    assert response.json()["error"]["fields"] == {
        "weather_api_key": ["Enter your Pirate Weather API key."]
    }
