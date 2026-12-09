"""Shared HTTP client: retries, error mapping, headers."""

from __future__ import annotations

import pytest
import requests
from django.conf import settings

from trips.services.errors import RoutingUnavailable, WeatherUnavailable
from trips.services.http import get_json, get_session

URL = "https://provider.test/data"


def test_returns_decoded_json_and_sends_user_agent(mocked):
    mocked.get(URL, json={"ok": True})
    assert get_json(URL, {"a": 1}, error_cls=WeatherUnavailable, service="Test") == {"ok": True}
    request = mocked.calls[0].request
    assert request.headers["User-Agent"] == settings.HTTP_USER_AGENT
    assert "a=1" in request.url


def test_retries_transient_5xx_then_succeeds(mocked):
    mocked.get(URL, status=503)
    mocked.get(URL, status=502)
    mocked.get(URL, json={"ok": 1})
    assert get_json(URL, error_cls=WeatherUnavailable, service="Test") == {"ok": 1}
    assert len(mocked.calls) == 3


def test_gives_up_after_two_retries(mocked):
    mocked.get(URL, status=504)
    with pytest.raises(RoutingUnavailable):
        get_json(URL, error_cls=RoutingUnavailable, service="Test")
    assert len(mocked.calls) == 3  # 1 try + 2 retries


def test_rate_limit_message_mentions_waiting(mocked):
    mocked.get(URL, status=429, headers={"Retry-After": "0"})
    with pytest.raises(WeatherUnavailable) as excinfo:
        get_json(URL, error_cls=WeatherUnavailable, service="The weather service")
    assert "rate-limiting" in excinfo.value.message
    assert excinfo.value.code == "weather_unavailable"


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("Daily API request limit exceeded. Please try again tomorrow.", "daily request limit"),
        ("Hourly API request limit exceeded. Please try again in the next hour.", "hourly"),
        ("Minutely API request limit exceeded. Please try again in one minute.", "wait a minute"),
    ],
)
def test_rate_limit_message_names_the_exhausted_quota(mocked, reason, expected):
    mocked.get(
        URL, status=429, json={"error": True, "reason": reason}, headers={"Retry-After": "0"}
    )
    with pytest.raises(WeatherUnavailable) as excinfo:
        get_json(URL, error_cls=WeatherUnavailable, service="Open-Meteo")
    assert expected in excinfo.value.message


def test_non_2xx_maps_to_error_class_with_default_message(mocked):
    mocked.get(URL, status=500, body="<html>boom</html>")
    with pytest.raises(RoutingUnavailable) as excinfo:
        get_json(URL, error_cls=RoutingUnavailable, service="Test")
    assert excinfo.value.message == RoutingUnavailable.default_message
    assert len(mocked.calls) == 1  # 500 is not retried


def test_passthrough_status_returns_body(mocked):
    mocked.get(URL, status=400, json={"code": "NoRoute"})
    body = get_json(URL, error_cls=RoutingUnavailable, service="Test", passthrough_statuses=(400,))
    assert body == {"code": "NoRoute"}


def test_bad_json_maps_to_error(mocked):
    mocked.get(URL, body="not json", status=200)
    with pytest.raises(WeatherUnavailable):
        get_json(URL, error_cls=WeatherUnavailable, service="Test")


def test_timeout_maps_to_error_with_human_message(mocked):
    mocked.get(URL, body=requests.exceptions.ReadTimeout("slow"))
    with pytest.raises(WeatherUnavailable) as excinfo:
        get_json(URL, error_cls=WeatherUnavailable, service="The weather service")
    assert "did not respond in time" in excinfo.value.message


def test_connection_error_maps_to_error(mocked):
    mocked.get(URL, body=requests.exceptions.ConnectionError("refused"))
    with pytest.raises(RoutingUnavailable):
        get_json(URL, error_cls=RoutingUnavailable, service="Test")


def test_session_is_shared_and_retries_get_only():
    session = get_session()
    assert session is get_session()
    retry = session.get_adapter("https://x.test").max_retries
    assert retry.total == 2
    assert set(retry.allowed_methods) == {"GET"}
    assert {429, 502, 503, 504} <= set(retry.status_forcelist)


def test_retry_after_is_capped():
    """A provider asking us to come back in an hour must not stall the request."""

    class StubResponse:
        headers = {"Retry-After": "3600"}

    retry = get_session().get_adapter("https://x.test").max_retries
    assert retry.get_retry_after(StubResponse()) == 5.0
