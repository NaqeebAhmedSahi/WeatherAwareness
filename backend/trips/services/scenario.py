"""Clearly-labelled simulated storm used by the "storm_demo" scenario (pure).

The storm is a Gaussian blob in space and time whose centre drifts along a fixed bearing, so
a truck that reaches the storm's area well before or after the peak sees much less of it —
which is exactly what makes ETA-aware sampling visible in the demo.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime, timezone

from .domain import LngLat, StormScenario, WeatherSample
from .geo import destination_point, haversine_mi

WIND_BOOST_MPH = 58.0
GUST_BOOST_MPH = 70.0
SNOW_BOOST_IN_HR = 3.4

RADIUS_SHARE_OF_ROUTE = 0.12
MIN_RADIUS_MI = 35.0
MAX_RADIUS_MI = 90.0
# The demo places up to this many storms, one per route (A, B, C), fastest route first.
MAX_STORMS = 3


def build_storm_scenario(
    center: LngLat, peak_time: datetime, route_distance_mi: float
) -> StormScenario:
    """radius = clamp(0.12 × route distance, 35, 90) mi.

    ``peak_time`` must be timezone-aware; it is stored in UTC.
    """
    if peak_time.tzinfo is None or peak_time.utcoffset() is None:
        raise ValueError("peak_time must be timezone-aware.")
    radius = min(max(RADIUS_SHARE_OF_ROUTE * route_distance_mi, MIN_RADIUS_MI), MAX_RADIUS_MI)
    return StormScenario(
        center=center, peak_time=peak_time.astimezone(timezone.utc), radius_mi=radius
    )


def storm_intensity(scenario: StormScenario, lat: float, lng: float, when: datetime) -> float:
    """0–1 intensity of the storm described by ``scenario`` (echoed in the analyze response).

    ``I = exp(-(d / radius)²) · exp(-(Δt / sigma)²)`` where ``d`` is measured to the centre
    moved ``speed × Δt`` along the bearing (backwards before the peak).
    """
    hours_from_peak = (when - scenario.peak_time).total_seconds() / 3600.0
    moved_center = destination_point(
        scenario.center, scenario.bearing_deg, scenario.speed_mph * hours_from_peak
    )
    distance = haversine_mi((lng, lat), moved_center)
    return math.exp(-((distance / scenario.radius_mi) ** 2)) * math.exp(
        -((hours_from_peak / scenario.time_sigma_h) ** 2)
    )


def strongest_intensity(
    storms: Sequence[StormScenario], lat: float, lng: float, when: datetime
) -> float:
    """Intensity where several storms may overlap: the strongest one counts, so two storms
    never add up to more than one storm at its peak."""
    return max((storm_intensity(s, lat, lng, when) for s in storms), default=0.0)


def apply_storm(sample: WeatherSample, intensity: float) -> WeatherSample:
    """Live sample + boosts × intensity (returns a new sample; intensity 0 → unchanged).

    A missing gust reading is taken to equal the sustained wind before boosting, so the demo
    always reports a gust when the storm is present.
    """
    if intensity <= 0:
        return sample
    base_gust = sample.gust_mph if sample.gust_mph is not None else sample.wind_mph
    return replace(
        sample,
        wind_mph=sample.wind_mph + WIND_BOOST_MPH * intensity,
        gust_mph=base_gust + GUST_BOOST_MPH * intensity,
        snow_in_hr=sample.snow_in_hr + SNOW_BOOST_IN_HR * intensity,
    )
