"""Place search (Photon, Nominatim fallback on lookup only), cooldown, labels, caching, resolution."""

from __future__ import annotations

import json

import pytest
import responses
from django.conf import settings
from django.core.cache import cache

from trips.services import geocoding
from trips.services.domain import Place, PlaceQuery
from trips.services.errors import GeocodeNotFound, GeocodingUnavailable
from trips.tests.provider_mocks import load_fixture, photon_callback, query

PHOTON = f"{settings.PHOTON_BASE_URL}/api/"
NOMINATIM = f"{settings.NOMINATIM_BASE_URL}/search"


def feature(lng, lat, **props):
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lng, lat]},
        "properties": props,
    }


def collection(*features):
    return {"type": "FeatureCollection", "features": list(features)}


def test_search_uses_photon_with_us_bias_and_builds_city_labels(mocked):
    mocked.add_callback("GET", PHOTON, callback=photon_callback())
    places = geocoding.search("Milwaukee, WI")
    assert places[0] == Place("Milwaukee, Wisconsin, United States", 43.0386475, -87.9090751)
    params = query(mocked.calls[0].request)
    assert params["q"] == "Milwaukee, WI"
    assert params["lang"] == "en"
    assert (params["lat"], params["lon"], params["zoom"]) == ("39.8", "-98.6", "4")
    assert params["limit"] == "5"


def test_labels_for_pois_streets_and_dedupe(mocked):
    mocked.get(
        PHOTON,
        json=collection(
            feature(
                -104.98486,
                39.73924,
                name="Denver",
                type="city",
                state="Colorado",
                country="United States",
            ),
            # Same label as the city (a station) → dropped.
            feature(
                -104.99,
                39.75,
                name="Denver",
                type="city",
                state="Colorado",
                country="United States",
            ),
            feature(
                -104.6853,
                39.8606,
                name="Denver International Airport",
                type="house",
                city="Denver",
                state="Colorado",
                country="United States",
                housenumber="8500",
            ),
            feature(
                -93.37,
                44.96,
                housenumber="1600",
                street="Pennsylvania Avenue South",
                type="house",
                city="Saint Louis Park",
                state="Minnesota",
                country="United States",
            ),
            feature(
                -98.55,
                39.80,
                name="Chicago Avenue",
                type="street",
                state="Kansas",
                country="United States",
            ),
            feature(
                -74.0, 40.7, name="New York", type="city", state="New York", country="United States"
            ),
        ),
    )
    labels = [p.label for p in geocoding.search("denver")]
    assert labels == [
        "Denver, Colorado, United States",
        "Denver International Airport, Denver, Colorado, United States",
        "1600 Pennsylvania Avenue South, Saint Louis Park, Minnesota, United States",
        "Chicago Avenue, Kansas, United States",
        "New York, United States",  # duplicate parts collapse
    ]


def test_short_query_returns_empty_without_calling_provider(mocked):
    assert geocoding.search(" d ") == []
    assert len(mocked.calls) == 0


def test_limit_is_clamped(mocked):
    mocked.get(PHOTON, json=collection())
    mocked.get(NOMINATIM, json=[])
    geocoding.search("Denver", limit=50)
    assert query(mocked.calls[0].request)["limit"] == "10"


def test_falls_back_to_nominatim_when_photon_finds_nothing(mocked):
    mocked.get(PHOTON, json=collection())
    mocked.get(NOMINATIM, json=load_fixture("nominatim_denver.json"))
    places = geocoding.search("Denver, CO")
    assert places[0].label == "Denver, Colorado, United States"
    assert places[0].lat == pytest.approx(39.739, abs=0.01)
    assert query(mocked.calls[1].request)["format"] == "jsonv2"


def test_falls_back_to_nominatim_when_photon_errors(mocked):
    mocked.get(PHOTON, status=500)
    mocked.get(NOMINATIM, json=load_fixture("nominatim_denver.json"))
    assert geocoding.search("Denver, CO")[0].label.startswith("Denver")


def test_both_providers_down_raises_geocoding_unavailable(mocked):
    mocked.get(PHOTON, status=500)
    mocked.get(NOMINATIM, status=500)
    with pytest.raises(GeocodingUnavailable):
        geocoding.search("Denver, CO")


def test_photon_empty_and_nominatim_down_is_just_no_results(mocked):
    mocked.get(PHOTON, json=collection())
    mocked.get(NOMINATIM, status=500)
    assert geocoding.search("Atlantis") == []


def test_empty_answer_during_an_outage_is_not_cached(mocked):
    mocked.get(PHOTON, status=500)
    mocked.get(NOMINATIM, json=[])
    assert geocoding.search("Denver, CO") == []
    calls = len(mocked.calls)
    geocoding.search("Denver, CO")
    assert len(mocked.calls) > calls  # retried rather than "not found" for 24 h


def test_results_are_cached(mocked):
    mocked.add_callback("GET", PHOTON, callback=photon_callback())
    first = geocoding.search("Madison, WI")
    second = geocoding.search("  madison,   WI ")  # normalised to the same key
    assert first == second
    assert len(mocked.calls) == 1


def test_resolve_with_coordinates_skips_geocoding(mocked):
    place = geocoding.resolve(PlaceQuery("My depot", lat=39.5, lng=-105.1))
    assert place == Place("My depot", 39.5, -105.1)
    assert len(mocked.calls) == 0


def test_resolve_rejects_out_of_range_coordinates(mocked):
    with pytest.raises(GeocodeNotFound):
        geocoding.resolve(PlaceQuery("Nowhere", lat=95.0, lng=0.0))


def test_resolve_uses_top_hit(mocked):
    mocked.add_callback("GET", PHOTON, callback=photon_callback())
    assert geocoding.resolve(PlaceQuery("Madison, WI")).label == "Madison, Wisconsin, United States"


def test_resolve_not_found_message(mocked):
    mocked.get(PHOTON, json=collection())
    mocked.get(NOMINATIM, json=[])
    with pytest.raises(GeocodeNotFound) as excinfo:
        geocoding.resolve(PlaceQuery("Atlantis"))
    assert excinfo.value.message == "Couldn't find “Atlantis”. Try a city and state."
    assert excinfo.value.http_status == 422


def test_photon_payload_without_features_is_an_outage_then_fallback(mocked):
    mocked.get(PHOTON, body=json.dumps({"message": "oops"}))
    mocked.get(NOMINATIM, json=load_fixture("nominatim_denver.json"))
    assert geocoding.search("Denver, CO")


# --------------------------------------------------------------------------- autocomplete vs lookup


def test_suggest_uses_photon_only(mocked):
    mocked.get(PHOTON, json=collection())
    mocked.get(NOMINATIM, json=load_fixture("nominatim_denver.json"))
    assert geocoding.suggest("Denver, CO") == []
    assert [c.request.url.split("?")[0] for c in mocked.calls] == [
        PHOTON
    ]  # Nominatim forbids autocomplete


def test_suggest_fails_fast_while_photon_cools_down(mocked):
    mocked.get(PHOTON, status=500)
    with pytest.raises(GeocodingUnavailable):
        geocoding.suggest("Denver")
    calls = len(mocked.calls)
    with pytest.raises(GeocodingUnavailable):
        geocoding.suggest("Denve")  # another keystroke during the outage
    assert len(mocked.calls) == calls  # no second wait on Photon


def test_lookup_skips_photon_while_it_cools_down(mocked):
    mocked.get(PHOTON, status=500)
    mocked.get(NOMINATIM, json=load_fixture("nominatim_denver.json"))
    with pytest.raises(GeocodingUnavailable):
        geocoding.suggest("Denver")
    photon_calls = sum(PHOTON in c.request.url for c in mocked.calls)
    assert geocoding.search("Denver, CO")[0].label.startswith("Denver")
    assert sum(PHOTON in c.request.url for c in mocked.calls) == photon_calls


def test_photon_is_tried_again_after_the_cooldown(mocked):
    mocked.get(PHOTON, status=500)
    with pytest.raises(GeocodingUnavailable):
        geocoding.suggest("Denver")
    cache.delete(geocoding.PHOTON_DOWN_KEY)  # cooldown over
    mocked.replace(
        responses.GET, PHOTON, json=collection(feature(-104.98, 39.74, name="Denver", type="city"))
    )
    assert geocoding.suggest("Denver")[0].label.startswith("Denver")


def test_lookup_reuses_the_suggestions_the_user_saw(mocked):
    mocked.add_callback("GET", PHOTON, callback=photon_callback())
    shown = geocoding.suggest("Madison, WI")
    calls = len(mocked.calls)
    assert geocoding.resolve(PlaceQuery("Madison, WI")) == shown[0]
    assert len(mocked.calls) == calls


def test_lookup_falls_back_when_the_suggestions_were_empty(mocked):
    mocked.get(PHOTON, json=collection())
    mocked.get(NOMINATIM, json=load_fixture("nominatim_denver.json"))
    assert geocoding.suggest("Denver, CO") == []
    assert geocoding.search("Denver, CO")[0].label.startswith("Denver")


def test_photon_gets_a_short_timeout(mocked, monkeypatch):
    seen = {}

    def fake_get_json(url, params=None, **kwargs):
        seen.update(kwargs)
        return collection()

    monkeypatch.setattr(geocoding, "get_json", fake_get_json)
    geocoding.suggest("Denver")
    assert seen["timeout"] == geocoding.PHOTON_TIMEOUT_S < settings.HTTP_TIMEOUT_SECONDS


@pytest.mark.live
def test_live_photon_search():
    places = geocoding.search("Salt Lake City, UT")
    assert places and places[0].label.startswith("Salt Lake City")
