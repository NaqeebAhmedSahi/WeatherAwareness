"""Risk table, load rules, drivers and the continuous heatmap score (README.md "Risk rules")."""

from __future__ import annotations

import math
import time
from itertools import pairwise

import pytest

from trips.services import risk
from trips.services.domain import RiskLevel, WeatherSample

from .factories import weather

LOW, MODERATE, HIGH, SEVERE, NO_TRAVEL = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)


# --------------------------------------------------------------------------- table edges


@pytest.mark.parametrize(
    ("wind", "expected"),
    [
        (0.0, LOW),
        (24.9, LOW),
        (25.0, MODERATE),
        (25.1, MODERATE),
        (34.9, MODERATE),
        (35.0, HIGH),
        (35.1, HIGH),
        (44.9, HIGH),
        (45.0, SEVERE),
        (45.1, SEVERE),
        (54.9, SEVERE),
        (54.999, SEVERE),
        (55.0, NO_TRAVEL),
        (55.1, NO_TRAVEL),
        (120.0, NO_TRAVEL),
    ],
)
def test_wind_table_edges(wind: float, expected: RiskLevel) -> None:
    assert risk.classify_wind(wind) is expected


@pytest.mark.parametrize(
    ("rain", "expected"),
    [
        (0.0, LOW),
        (0.099, LOW),
        (0.10, MODERATE),
        (0.11, MODERATE),
        (0.249, MODERATE),
        (0.25, HIGH),
        (0.26, HIGH),
        (0.499, HIGH),
        (0.50, SEVERE),
        (0.51, SEVERE),
        (0.999, SEVERE),
        (1.00, SEVERE),  # contract: Severe is 0.50 ≤ r ≤ 1.00
        (1.001, NO_TRAVEL),
        (2.5, NO_TRAVEL),
    ],
)
def test_rain_table_edges(rain: float, expected: RiskLevel) -> None:
    assert risk.classify_rain(rain) is expected


@pytest.mark.parametrize(
    ("snow", "expected"),
    [
        (0.0, LOW),
        (0.49, LOW),
        (0.5, MODERATE),
        (0.51, MODERATE),
        (0.99, MODERATE),
        (1.0, HIGH),
        (1.01, HIGH),
        (1.99, HIGH),
        (2.0, SEVERE),
        (2.01, SEVERE),
        (2.99, SEVERE),
        (3.0, SEVERE),  # contract: Severe is 2.0 ≤ s ≤ 3.0
        (3.01, NO_TRAVEL),
        (6.0, NO_TRAVEL),
    ],
)
def test_snow_table_edges(snow: float, expected: RiskLevel) -> None:
    assert risk.classify_snow(snow) is expected


@pytest.mark.parametrize("bad", [None, math.nan, -1.0, -0.01])
def test_missing_or_negative_readings_count_as_calm(bad: float) -> None:
    assert risk.classify_wind(bad) is LOW
    assert risk.classify_rain(bad) is LOW
    assert risk.classify_snow(bad) is LOW
    assert risk.assess(weather(wind=bad, rain=bad, snow=bad), bad).level is LOW
    assert risk.continuous_score(bad, bad, bad, bad) == 0.0


# --------------------------------------------------------------------------- load rules


@pytest.mark.parametrize(
    ("wind", "load", "expected", "rule"),
    [
        # 45–54 mph: > 30,000 lb → No Travel
        (50.0, 30_000, SEVERE, None),
        (50.0, 30_001, NO_TRAVEL, "wind_45_54_over_30k_no_travel"),
        (45.0, 30_000, SEVERE, None),
        (45.0, 30_001, NO_TRAVEL, "wind_45_54_over_30k_no_travel"),
        (54.9, 30_000, SEVERE, None),
        (54.9, 30_001, NO_TRAVEL, "wind_45_54_over_30k_no_travel"),
        (45.0, 40_001, NO_TRAVEL, "wind_45_54_over_30k_no_travel"),
        # 35–44 mph: > 40,000 lb → Severe
        (40.0, 40_000, HIGH, None),
        (40.0, 40_001, SEVERE, "wind_35_44_over_40k_severe"),
        (35.0, 40_000, HIGH, None),
        (35.0, 40_001, SEVERE, "wind_35_44_over_40k_severe"),
        (44.9, 40_000, HIGH, None),
        (44.9, 40_001, SEVERE, "wind_35_44_over_40k_severe"),
        (40.0, 35_000, HIGH, None),  # over 30k does not matter below 45 mph
        # ≥ 55 mph: No Travel for any load
        (55.0, 0, NO_TRAVEL, "wind_55_plus_any_load"),
        (55.0, 1, NO_TRAVEL, "wind_55_plus_any_load"),
        (70.0, 80_000, NO_TRAVEL, "wind_55_plus_any_load"),
        # below 35 mph no rule applies, however heavy
        (34.9, 200_000, MODERATE, None),
        (10.0, 200_000, LOW, None),
    ],
)
def test_load_rules(wind: float, load: float, expected: RiskLevel, rule: str | None) -> None:
    assert risk.wind_level_with_load(wind, load) == (expected, rule)
    assessment = risk.assess(weather(wind=wind), load)
    assert assessment.wind_level_with_load is expected
    assert assessment.load_rule == rule
    assert assessment.level is expected
    assert assessment.wind_level is risk.classify_wind(wind)  # base level is reported unescalated


def test_load_rule_escalates_wind_only() -> None:
    assessment = risk.assess(weather(wind=10.0, rain=0.3, snow=1.5), 80_000)
    assert assessment.load_rule is None
    assert assessment.rain_level is HIGH
    assert assessment.snow_level is HIGH
    assert assessment.level is HIGH


# --------------------------------------------------------------------------- overall level


@pytest.mark.parametrize(
    ("sample", "expected"),
    [
        (weather(wind=10.0, rain=0.6), SEVERE),
        (weather(wind=10.0, rain=1.2), NO_TRAVEL),
        (weather(wind=30.0, snow=1.0), HIGH),
        (weather(wind=10.0, snow=3.5), NO_TRAVEL),
        (weather(wind=40.0, rain=1.01), NO_TRAVEL),
    ],
)
def test_rain_or_snow_alone_can_raise_overall_risk_above_wind(
    sample: WeatherSample, expected: RiskLevel
) -> None:
    assessment = risk.assess(sample, 20_000)
    assert assessment.level is expected
    assert assessment.wind_level_with_load < expected


def test_level_is_max_of_load_adjusted_wind_rain_and_snow() -> None:
    assessment = risk.assess(weather(wind=38.0, snow=0.6), 42_000)
    assert assessment.wind_level is HIGH
    assert assessment.wind_level_with_load is SEVERE
    assert assessment.snow_level is MODERATE
    assert assessment.level is SEVERE
    assert assessment.score == 3


# --------------------------------------------------------------------------- drivers


@pytest.mark.parametrize(
    ("sample", "load", "drivers"),
    [
        (weather(wind=38.0), 20_000, ["Wind 38.0 mph → High"]),
        (
            weather(wind=38.0, snow=0.6),
            42_000,
            [
                "Wind 38.0 mph with 42,000 lb load → Severe (load rule: 35–44 mph & > 40,000 lb)",
                "Snow 0.60 in/hr → Moderate",
            ],
        ),
        (
            weather(wind=47.0),
            32_000,
            ["Wind 47.0 mph with 32,000 lb load → No Travel (load rule: 45–54 mph & > 30,000 lb)"],
        ),
        (
            weather(wind=57.0),
            10_000,
            ["Wind 57.0 mph → No Travel (≥ 55 mph: no travel for any load)"],
        ),
        (weather(rain=0.3), 10_000, ["Rain 0.30 in/hr → High"]),
        (weather(snow=0.6), 10_000, ["Snow 0.60 in/hr → Moderate"]),
        (weather(wind=12.0, rain=0.05, snow=0.2), 80_000, ["All conditions within Low thresholds"]),
    ],
)
def test_driver_text(sample: WeatherSample, load: float, drivers: list[str]) -> None:
    assert risk.assess(sample, load).drivers == drivers


def test_drivers_are_most_severe_first() -> None:
    drivers = risk.assess(weather(wind=30.0, rain=0.6, snow=1.5), 0).drivers
    assert drivers == [
        "Rain 0.60 in/hr → Severe",
        "Snow 1.50 in/hr → High",
        "Wind 30.0 mph → Moderate",
    ]


def test_driver_ties_order_wind_then_snow_then_rain() -> None:
    drivers = risk.assess(weather(wind=40.0, rain=0.3, snow=1.5), 0).drivers
    assert drivers == ["Wind 40.0 mph → High", "Snow 1.50 in/hr → High", "Rain 0.30 in/hr → High"]


# --------------------------------------------------------------------------- continuous score


def _edges(knots: tuple[float, ...], extra: float) -> list[float]:
    values = {0.0, extra}
    for knot in knots:
        values.update({knot - 1e-9, knot, knot + 1e-9})
    for low, high in pairwise(knots):
        values.add((low + high) / 2)
    return sorted(v for v in values if v >= 0)


WIND_SWEEP = _edges(risk.WIND.knots, 80.0)
RAIN_SWEEP = _edges(risk.RAIN.knots, 2.0)
SNOW_SWEEP = _edges(risk.SNOW.knots, 5.0)
LOAD_SWEEP = [0, 30_000, 30_001, 40_000, 40_001, 80_000]


def test_continuous_score_floor_always_equals_discrete_level() -> None:
    checked = 0
    for load in LOAD_SWEEP:
        for wind in WIND_SWEEP:
            for rain in RAIN_SWEEP:
                for snow in SNOW_SWEEP:
                    score = risk.continuous_score(wind, rain, snow, load)
                    level = risk.assess(weather(wind=wind, rain=rain, snow=snow), load).level
                    assert math.floor(score) == level.score, (wind, rain, snow, load, score, level)
                    assert 0.0 <= score < 5.0
                    checked += 1
    assert checked > 40_000


def test_continuous_score_dense_single_condition_sweep() -> None:
    for step in range(0, 8001):
        wind = step / 100.0  # 0.00 … 80.00 mph
        for load in LOAD_SWEEP:
            score = risk.continuous_score(wind, 0.0, 0.0, load)
            assert math.floor(score) == risk.wind_level_with_load(wind, load)[0].score


@pytest.mark.parametrize(
    ("wind", "rain", "snow", "load", "expected"),
    [
        (0.0, 0.0, 0.0, 0, 0.0),
        (12.5, 0.0, 0.0, 0, 0.5),
        (25.0, 0.0, 0.0, 0, 1.0),
        (30.0, 0.0, 0.0, 0, 1.5),
        (50.0, 0.0, 0.0, 0, 3.5),
        (55.0, 0.0, 0.0, 0, 4.0),
        (90.0, 0.0, 0.0, 0, 4.0),
        (0.0, 0.375, 0.0, 0, 2.5),
        (0.0, 1.0, 0.0, 0, 3.99),  # rain 1.00 is still Severe → clamped below 4
        (0.0, 0.0, 3.0, 0, 3.99),
        (0.0, 0.0, 1.5, 0, 2.5),
        (40.0, 0.0, 0.0, 42_000, 3.0),  # load rule lifts High (2.5) to Severe
        (50.0, 0.0, 0.0, 32_000, 4.0),
        (30.0, 0.375, 0.0, 0, 2.5),  # worst condition wins
    ],
)
def test_continuous_score_values(
    wind: float, rain: float, snow: float, load: float, expected: float
) -> None:
    assert risk.continuous_score(wind, rain, snow, load) == pytest.approx(expected)


def test_continuous_score_increases_within_a_level() -> None:
    scores = [risk.continuous_score(w, 0.0, 0.0, 0) for w in (35.0, 37.5, 40.0, 42.5, 44.9)]
    assert scores == sorted(scores)
    assert len(set(scores)) == len(scores)


def test_continuous_score_is_fast_enough_for_the_heatmap() -> None:
    started = time.perf_counter()
    for i in range(25_000):
        risk.continuous_score(i % 70, (i % 13) / 10, (i % 7) / 2, 38_000)
    assert time.perf_counter() - started < 1.0
