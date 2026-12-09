"""Shared pytest setup.

* ``live`` marker: tests that call the real public providers. Skipped unless ``RUN_LIVE=1``.
* Every test starts with an empty cache (provider results, throttle counters).
* ``providers`` fixture: a ``responses`` mock with Photon / OSRM / Open-Meteo answering from
  captured real payloads (Milwaukee → Madison) and synthetic calm weather.
"""

from __future__ import annotations

import os
import re

import pytest
import responses
from django.conf import settings
from django.core.cache import cache

from trips.tests import provider_mocks


def pytest_configure(config):
    config.addinivalue_line("markers", "live: calls real public providers (set RUN_LIVE=1 to run)")
    # WhiteNoise warns once per request when STATIC_ROOT hasn't been collected (dev/test only).
    config.addinivalue_line("filterwarnings", "ignore:No directory at:UserWarning")


def pytest_collection_modifyitems(config, items):
    if os.environ.get("RUN_LIVE") == "1":
        return
    skip_live = pytest.mark.skip(reason="live provider test; set RUN_LIVE=1 to run")
    for item in items:
        if "live" in item.keywords:
            item.add_marker(skip_live)


@pytest.fixture(autouse=True)
def _empty_cache():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture(autouse=True)
def _open_meteo_only(settings):
    """Tests talk to mocked Open-Meteo only. The failover tests set their own provider list."""
    settings.WEATHER_PROVIDERS = ["open-meteo"]


@pytest.fixture
def mocked():
    """A bare ``responses`` mock (unmatched requests raise ConnectionError)."""
    with responses.RequestsMock(assert_all_requests_are_fired=False) as rsps:
        yield rsps


class Providers:
    """Handles to the mocked providers; tweak ``weather`` per test."""

    def __init__(self, rsps: responses.RequestsMock):
        self.rsps = rsps
        self.weather_conditions = None
        rsps.add_callback(
            responses.GET,
            f"{settings.PHOTON_BASE_URL}/api/",
            callback=provider_mocks.photon_callback(),
        )
        rsps.add_callback(
            responses.GET,
            re.compile(re.escape(settings.OSRM_BASE_URL) + r"/route/v1/driving/.*"),
            callback=provider_mocks.captured_osrm_callback(),
        )
        rsps.add_callback(
            responses.GET,
            f"{settings.OPEN_METEO_BASE_URL}/v1/forecast",
            callback=lambda request: provider_mocks.open_meteo_callback(self.weather_conditions)(
                request
            ),
        )

    def calls_to(self, host_fragment: str) -> int:
        return sum(1 for call in self.rsps.calls if host_fragment in call.request.url)


@pytest.fixture
def providers(mocked):
    return Providers(mocked)
