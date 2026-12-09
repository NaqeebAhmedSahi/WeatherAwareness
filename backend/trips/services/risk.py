"""Weather + load risk classification (pure, no I/O).

Implements the assignment's tables exactly — see README.md "Risk rules".
Every threshold lives in the ``WIND`` / ``RAIN`` / ``SNOW`` scales below, and both the discrete
classifier and the continuous heatmap score read from them, so the two can never disagree.

Input hygiene: ``None``, NaN and negative readings are treated as 0. A provider gap must not
crash an analysis, and reporting "no data" as calm is preferable to inventing a hazard; the
weather layer is responsible for flagging genuinely missing forecasts.
"""

from __future__ import annotations

from bisect import bisect_right
from dataclasses import dataclass

from .domain import ALL_LEVELS, LoadRule, RiskAssessment, RiskLevel, WeatherSample


@dataclass(frozen=True)
class ConditionScale:
    """Thresholds for one weather condition.

    ``knots[k]`` is the value at which level score ``k`` starts (Low=0 … No Travel=4); levels
    are half-open with an inclusive lower bound. The No Travel boundary differs per condition
    in the contract: wind is No Travel *at* 55 mph, whereas rain/snow Severe still includes
    1.00 in/hr / 3.0 in/hr and only values strictly above are No Travel.
    """

    knots: tuple[float, float, float, float, float]
    no_travel_inclusive: bool

    def level_score(self, value: float) -> int:
        """Discrete 0–4 level for a sanitised (non-negative) value."""
        knots = self.knots
        if value > knots[4] or (self.no_travel_inclusive and value == knots[4]):
            return 4
        return (
            bisect_right(knots, value, 1, 4) - 1
        )  # how many of Moderate/High/Severe starts ≤ value

    def continuous(self, value: float) -> float:
        """Piecewise-linear 0–4 through the knots (capped at 4) for smooth heatmap colours."""
        knots = self.knots
        if value >= knots[4]:
            return 4.0
        score = bisect_right(knots, value, 0, 4) - 1  # knots[score] ≤ value < knots[score + 1]
        return score + (value - knots[score]) / (knots[score + 1] - knots[score])


WIND = ConditionScale(knots=(0.0, 25.0, 35.0, 45.0, 55.0), no_travel_inclusive=True)  # mph
RAIN = ConditionScale(knots=(0.0, 0.10, 0.25, 0.50, 1.00), no_travel_inclusive=False)  # in/hr
SNOW = ConditionScale(knots=(0.0, 0.5, 1.0, 2.0, 3.0), no_travel_inclusive=False)  # in/hr

# Load rules escalate the wind level only, and only for loads strictly above these weights.
NO_TRAVEL_LOAD_OVER_LB = 30_000  # base-Severe wind (45–54 mph) → No Travel
SEVERE_LOAD_OVER_LB = 40_000  # base-High wind (35–44 mph) → Severe

_RULE_EXPLANATIONS: dict[LoadRule, str] = {
    "wind_55_plus_any_load": "≥ 55 mph: no travel for any load",
    "wind_45_54_over_30k_no_travel": "load rule: 45–54 mph & > 30,000 lb",
    "wind_35_44_over_40k_severe": "load rule: 35–44 mph & > 40,000 lb",
}
_ALL_LOW_DRIVER = "All conditions within Low thresholds"
# The continuous score stays strictly below the next integer so floor(score) == level.
_MAX_FRACTION = 0.99

# Plain ints for the hot path (``RiskLevel.score`` is a property lookup).
_LOW, _HIGH, _SEVERE, _NO_TRAVEL = (
    level.score for level in (RiskLevel.LOW, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL)
)


def _clean(value: float | None) -> float:
    return float(value) if value is not None and value > 0 else 0.0  # NaN > 0 is False


def _wind_with_load_score(wind_mph: float, load_lb: float) -> tuple[int, LoadRule | None]:
    """Load-aware wind score on sanitised inputs. The contract's mph bands coincide with the
    base wind levels (45–54 = Severe, 35–44 = High), so the rules key off the base level."""
    base = WIND.level_score(wind_mph)
    if base == _NO_TRAVEL:
        return _NO_TRAVEL, "wind_55_plus_any_load"
    if base == _SEVERE and load_lb > NO_TRAVEL_LOAD_OVER_LB:
        return _NO_TRAVEL, "wind_45_54_over_30k_no_travel"
    if base == _HIGH and load_lb > SEVERE_LOAD_OVER_LB:
        return _SEVERE, "wind_35_44_over_40k_severe"
    return base, None


def classify_wind(wind_mph: float) -> RiskLevel:
    """Base wind level from the table (no load rules)."""
    return ALL_LEVELS[WIND.level_score(_clean(wind_mph))]


def classify_rain(rain_in_hr: float) -> RiskLevel:
    return ALL_LEVELS[RAIN.level_score(_clean(rain_in_hr))]


def classify_snow(snow_in_hr: float) -> RiskLevel:
    return ALL_LEVELS[SNOW.level_score(_clean(snow_in_hr))]


def wind_level_with_load(wind_mph: float, load_lb: float) -> tuple[RiskLevel, LoadRule | None]:
    """Wind level after the load rules, plus which rule fired (None if no rule applies).

    Loads of exactly 30,000 / 40,000 lb do not trigger a rule (the contract says "> load").
    """
    score, rule = _wind_with_load_score(_clean(wind_mph), _clean(load_lb))
    return ALL_LEVELS[score], rule


def assess(weather: WeatherSample, load_lb: float) -> RiskAssessment:
    """Full checkpoint assessment: level = max(wind-with-load, rain, snow) + human drivers."""
    wind, rain, snow, load = (
        _clean(weather.wind_mph),
        _clean(weather.rain_in_hr),
        _clean(weather.snow_in_hr),
        _clean(load_lb),
    )
    wind_score, rule = _wind_with_load_score(wind, load)
    rain_score = RAIN.level_score(rain)
    snow_score = SNOW.level_score(snow)
    return RiskAssessment(
        level=ALL_LEVELS[max(wind_score, rain_score, snow_score)],
        wind_level=ALL_LEVELS[WIND.level_score(wind)],
        rain_level=ALL_LEVELS[rain_score],
        snow_level=ALL_LEVELS[snow_score],
        wind_level_with_load=ALL_LEVELS[wind_score],
        load_rule=rule,
        drivers=_drivers(wind, rain, snow, load, wind_score, rain_score, snow_score, rule),
    )


def continuous_score(
    wind_mph: float, rain_in_hr: float, snow_in_hr: float, load_lb: float
) -> float:
    """Continuous 0–4 risk for the heatmap; ``floor(result) == assess(...).level.score``.

    Each condition is interpolated linearly between its thresholds and the worst one wins; the
    result is then clamped into ``[level, level + 0.99]`` of the load-aware discrete level, so a
    load-rule escalation lifts the colour and the fractional part never crosses a level.
    Hot path (~25k calls per heatmap): no objects or strings are built here.
    """
    wind, rain, snow, load = (
        _clean(wind_mph),
        _clean(rain_in_hr),
        _clean(snow_in_hr),
        _clean(load_lb),
    )
    wind_score, _ = _wind_with_load_score(wind, load)
    level = max(wind_score, RAIN.level_score(rain), SNOW.level_score(snow))
    raw = max(WIND.continuous(wind), RAIN.continuous(rain), SNOW.continuous(snow))
    return min(max(raw, float(level)), level + _MAX_FRACTION)


def _drivers(
    wind: float,
    rain: float,
    snow: float,
    load: float,
    wind_score: int,
    rain_score: int,
    snow_score: int,
    rule: LoadRule | None,
) -> list[str]:
    """One line per condition above Low, most severe first (ties: wind, snow, rain)."""
    candidates = [  # listed in tie-break order; sorted() is stable
        (wind_score, _wind_driver(wind, load, wind_score, rule)),
        (snow_score, f"Snow {snow:.2f} in/hr → {ALL_LEVELS[snow_score].label}"),
        (rain_score, f"Rain {rain:.2f} in/hr → {ALL_LEVELS[rain_score].label}"),
    ]
    elevated = sorted((c for c in candidates if c[0] > _LOW), key=lambda c: -c[0])
    return [text for _, text in elevated] or [_ALL_LOW_DRIVER]


def _wind_driver(wind: float, load: float, score: int, rule: LoadRule | None) -> str:
    label = ALL_LEVELS[score].label
    if rule is None:
        return f"Wind {wind:.1f} mph → {label}"
    if rule == "wind_55_plus_any_load":
        return f"Wind {wind:.1f} mph → {label} ({_RULE_EXPLANATIONS[rule]})"
    return f"Wind {wind:.1f} mph with {load:,.0f} lb load → {label} ({_RULE_EXPLANATIONS[rule]})"
