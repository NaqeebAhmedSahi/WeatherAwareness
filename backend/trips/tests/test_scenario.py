"""Simulated storm scenario: radius, moving Gaussian intensity and the weather overlay."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

import pytest

from trips.services import risk
from trips.services.domain import LngLat, RiskLevel, StormScenario, WeatherSample
from trips.services.geo import destination_point
from trips.services.scenario import (
    GUST_BOOST_MPH,
    SNOW_BOOST_IN_HR,
    WIND_BOOST_MPH,
    apply_storm,
    build_storm_scenario,
    storm_intensity,
)

CENTER: LngLat = (-108.2, 39.4)
PEAK = datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc)


def _intensity_at(storm: StormScenario, point: LngLat, when: datetime) -> float:
    lng, lat = point
    return storm_intensity(storm, lat, lng, when)


@pytest.fixture
def storm() -> StormScenario:
    return build_storm_scenario(CENTER, PEAK, route_distance_mi=521.4)


@pytest.mark.parametrize(
    ("distance", "radius"),
    [
        (0.0, 35.0),
        (100.0, 35.0),
        (291.0, 35.0),
        (500.0, 60.0),
        (521.4, 62.568),
        (750.0, 90.0),
        (2000.0, 90.0),
    ],
)
def test_radius_is_twelve_percent_of_route_clamped(distance: float, radius: float) -> None:
    assert build_storm_scenario(CENTER, PEAK, distance).radius_mi == pytest.approx(radius)


def test_scenario_defaults_and_utc_peak() -> None:
    peak_mountain = datetime(2026, 12, 9, 20, 0, tzinfo=timezone(timedelta(hours=-7)))
    scenario = build_storm_scenario(CENTER, peak_mountain, 521.4)
    assert scenario.type == "storm_demo"
    assert scenario.center == CENTER
    assert scenario.peak_time == PEAK
    assert scenario.peak_time.utcoffset() == timedelta(0)
    assert (scenario.speed_mph, scenario.bearing_deg, scenario.time_sigma_h) == (22.0, 70.0, 5.0)
    with pytest.raises(ValueError):
        build_storm_scenario(CENTER, datetime(2026, 12, 10, 3, 0), 521.4)


def test_intensity_peaks_at_centre_and_peak_time(storm: StormScenario) -> None:
    assert _intensity_at(storm, CENTER, PEAK) == pytest.approx(1.0)


def test_intensity_decays_with_distance(storm: StormScenario) -> None:
    values = [
        _intensity_at(storm, destination_point(CENTER, 160.0, d), PEAK)
        for d in (0.0, 10.0, 30.0, storm.radius_mi, 150.0)
    ]
    assert values == sorted(values, reverse=True)
    assert values[3] == pytest.approx(math.exp(-1.0))  # one radius away → e⁻¹
    assert values[4] < 0.01


def test_intensity_decays_with_time_while_following_the_storm(storm: StormScenario) -> None:
    for hours in (1.0, 3.0, 5.0, -2.0, -5.0):
        moved = destination_point(CENTER, storm.bearing_deg, storm.speed_mph * hours)
        intensity = _intensity_at(storm, moved, PEAK + timedelta(hours=hours))
        assert intensity == pytest.approx(math.exp(-((hours / 5.0) ** 2)))


def test_storm_centre_moves_along_bearing(storm: StormScenario) -> None:
    later = PEAK + timedelta(hours=2)
    ahead = destination_point(CENTER, storm.bearing_deg, 44.0)
    behind = destination_point(CENTER, storm.bearing_deg + 180.0, 44.0)
    # Two hours after the peak the storm is 44 mi down-track: much stronger there than behind it.
    at_ahead, at_center, at_behind = (
        _intensity_at(storm, p, later) for p in (ahead, CENTER, behind)
    )
    assert at_ahead > at_center > at_behind
    # Before the peak the centre is up-track (negative elapsed time moves it backwards).
    earlier = PEAK - timedelta(hours=2)
    assert _intensity_at(storm, behind, earlier) > _intensity_at(storm, ahead, earlier)


def test_apply_storm_adds_boosts_scaled_by_intensity() -> None:
    sample = WeatherSample(
        wind_mph=10.0,
        rain_in_hr=0.05,
        snow_in_hr=0.1,
        gust_mph=18.0,
        temperature_f=28.0,
        weather_code=71,
    )
    boosted = apply_storm(sample, 0.5)
    assert boosted.wind_mph == pytest.approx(10.0 + 0.5 * WIND_BOOST_MPH)
    assert boosted.gust_mph == pytest.approx(18.0 + 0.5 * GUST_BOOST_MPH)
    assert boosted.snow_in_hr == pytest.approx(0.1 + 0.5 * SNOW_BOOST_IN_HR)
    assert (boosted.rain_in_hr, boosted.temperature_f, boosted.weather_code) == (0.05, 28.0, 71)
    assert sample.wind_mph == 10.0  # original untouched


def test_apply_storm_missing_gust_uses_wind() -> None:
    boosted = apply_storm(WeatherSample(wind_mph=12.0, rain_in_hr=0.0, snow_in_hr=0.0), 1.0)
    assert boosted.gust_mph == pytest.approx(12.0 + GUST_BOOST_MPH)


def test_zero_intensity_leaves_sample_unchanged() -> None:
    sample = WeatherSample(wind_mph=12.0, rain_in_hr=0.0, snow_in_hr=0.0)
    assert apply_storm(sample, 0.0) == sample


def test_full_storm_makes_a_calm_checkpoint_no_travel() -> None:
    calm = WeatherSample(wind_mph=8.0, rain_in_hr=0.0, snow_in_hr=0.0)
    assert risk.assess(apply_storm(calm, 1.0), 10_000).level is RiskLevel.NO_TRAVEL
