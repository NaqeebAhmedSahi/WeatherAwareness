"""Route ranking + human explanation (pure).

Order (all ascending): no_travel mi, severe mi, high mi, average risk, total duration,
provider order. See README.md "Route recommendation".

The explanation is built from the same rounded ranking keys as the ranking itself, so the
copy can never cite a difference the ranking ignored (or miss one it used).
"""

from __future__ import annotations

import math
from collections.abc import Sequence

from .domain import AnalyzedRoute, Recommendation, RiskLevel

RankingKey = tuple[float, float, float, float, float, int]

# Positions inside a RankingKey.
_NO_TRAVEL, _SEVERE, _HIGH, _AVERAGE, _DURATION, _PROVIDER = range(6)
_MILE_CRITERIA: dict[int, tuple[str, str]] = {  # position → (verb, what the miles are of)
    _NO_TRAVEL: ("crosses", "No Travel conditions"),
    _SEVERE: ("has", "Severe weather"),
    _HIGH: ("has", "High-risk weather"),
}
# The contract allows at most 3 routes; the winner is explained against the next two at most.
_MAX_COMPARISONS = 2


def ranking_key(route: AnalyzedRoute, provider_index: int) -> RankingKey:
    """Rounded so floating-point noise (e.g. 10.04 vs 10.01 mi) never decides a ranking."""
    summary = route.risk_summary
    return (
        round(summary.miles(RiskLevel.NO_TRAVEL), 1),
        round(summary.miles(RiskLevel.SEVERE), 1),
        round(summary.miles(RiskLevel.HIGH), 1),
        round(summary.average_risk, 2),
        round(route.total_duration_min, 1),
        provider_index,
    )


def rank_routes(routes: Sequence[AnalyzedRoute]) -> list[AnalyzedRoute]:
    """Return routes best-first; sets ``rank`` (1..n) and ``is_recommended`` (exactly one) in
    place. ``routes`` must be in provider order."""
    order = sorted(range(len(routes)), key=lambda i: ranking_key(routes[i], i))
    ranked = [routes[i] for i in order]
    for rank, route in enumerate(ranked, start=1):
        route.rank = rank
        route.is_recommended = rank == 1
    return ranked


def build_recommendation(routes: Sequence[AnalyzedRoute]) -> Recommendation:
    """Rank (via ``rank_routes``) and explain the winner in plain driver language."""
    if not routes:
        raise ValueError("At least one route is required for a recommendation.")
    ranked = rank_routes(routes)
    keys = {route.id: ranking_key(route, i) for i, route in enumerate(routes)}
    winner = ranked[0]
    all_no_travel = all(route.risk_summary.has_no_travel for route in routes)
    return Recommendation(
        route_id=winner.id,
        ranking=[route.id for route in ranked],
        headline=_headline(ranked, keys, all_no_travel),
        reasons=_reasons(ranked, keys),
        all_routes_no_travel=all_no_travel,
    )


# --------------------------------------------------------------------------- copy


def _headline(ranked: list[AnalyzedRoute], keys: dict[str, RankingKey], all_no_travel: bool) -> str:
    winner = ranked[0]
    if all_no_travel:
        if len(ranked) == 1:
            return f"{winner.name} crosses No Travel weather — delay departure if you can"
        return f"No route is safe right now — delay departure if you can ({winner.name} is the least risky)"
    if len(ranked) == 1:
        return f"{winner.name} is the only route available"
    if len({key[:_DURATION] for key in keys.values()}) == 1:
        if len({key[:_PROVIDER] for key in keys.values()}) == 1:
            return (
                f"All routes have similar weather risk and travel time — "
                f"{winner.name} is the provider's first choice"
            )
        return f"All routes have similar weather risk — {winner.name} is fastest"
    fastest = _fastest(ranked, keys)
    win_key, fast_key = keys[winner.id], keys[fastest.id]
    delay = win_key[_DURATION] - fast_key[_DURATION]
    if _whole_minutes(delay) == 0:
        return f"{winner.name} is both the safest and the fastest option"
    criterion = _first_difference(win_key, fast_key)  # a risk criterion: the winner ranks above it
    if criterion in _MILE_CRITERIA:
        _, label = _MILE_CRITERIA[criterion]
        won, lost = win_key[criterion], fast_key[criterion]
        gain = (
            f"avoids {lost:.1f} mi of {label}"
            if won == 0
            else f"cuts {label} from {lost:.1f} to {won:.1f} mi"
        )
    else:
        gain = "has calmer weather overall"
    return f"{winner.name} {gain} for +{_format_minutes(delay)}"


def _reasons(ranked: list[AnalyzedRoute], keys: dict[str, RankingKey]) -> list[str]:
    winner = ranked[0]
    win_key = keys[winner.id]
    if len(ranked) == 1:
        return [
            "Only one distinct route was found for this trip",
            _exposure(winner, win_key),
            f"Estimated trip time {_format_minutes(winner.total_duration_min)}",
        ]
    reasons = [
        _why_better(winner, win_key, other, keys[other.id])
        for other in ranked[1 : 1 + _MAX_COMPARISONS]
    ]
    fastest = _fastest(ranked, keys)
    delay = win_key[_DURATION] - keys[fastest.id][_DURATION]
    if _whole_minutes(delay) == 0:
        reasons.append(
            f"Also the fastest option ({_format_minutes(winner.total_duration_min)} total)"
        )
    else:
        reasons.append(f"Adds {_format_minutes(delay)} vs the fastest route ({fastest.name})")
    reasons.append(_exposure(winner, win_key))
    return reasons


def _why_better(
    winner: AnalyzedRoute, win_key: RankingKey, other: AnalyzedRoute, other_key: RankingKey
) -> str:
    """Explain the first ranking criterion on which ``winner`` beats ``other``."""
    criterion = _first_difference(win_key, other_key)
    if criterion in _MILE_CRITERIA:
        verb, label = _MILE_CRITERIA[criterion]
        won, lost = win_key[criterion], other_key[criterion]
        head = f"{other.name} {verb} {lost:.1f} mi of {label}"
        return (
            f"{head}; {winner.name} has none"
            if won == 0
            else f"{head} vs {won:.1f} mi on {winner.name}"
        )
    if criterion == _AVERAGE:
        return (
            f"{other.name}: same High/Severe/No Travel mileage, but rougher weather overall "
            f"(average risk {other_key[_AVERAGE]:.2f} vs {win_key[_AVERAGE]:.2f})"
        )
    if criterion == _DURATION:
        slower = other_key[_DURATION] - win_key[_DURATION]
        return f"{other.name}: same weather risk, but {_format_minutes(slower)} slower"
    return (
        f"{other.name}: same weather risk and travel time — ties go to the routing provider's order"
    )


def _exposure(route: AnalyzedRoute, key: RankingKey) -> str:
    """What the driver should expect on ``route``: its worst band with any mileage."""
    for criterion, (_, label) in _MILE_CRITERIA.items():  # ordered worst first
        if key[criterion] > 0:
            return f"Expect {key[criterion]:.1f} mi of {label} on {route.name}"
    return f"No High-risk weather or worse expected on {route.name}"


def _fastest(ranked: list[AnalyzedRoute], keys: dict[str, RankingKey]) -> AnalyzedRoute:
    return min(ranked, key=lambda route: (keys[route.id][_DURATION], keys[route.id][_PROVIDER]))


def _first_difference(a: RankingKey, b: RankingKey) -> int:
    return next(i for i, (x, y) in enumerate(zip(a, b)) if x != y)


def _whole_minutes(minutes: float) -> int:
    return math.floor(minutes + 0.5)  # half-up, unlike round()'s banker's rounding


def _format_minutes(minutes: float) -> str:
    """Driver-friendly duration: "45 min", "1 h 05 min", "under 1 min"."""
    if 0 < minutes < 0.5:
        return "under 1 min"
    hours, mins = divmod(_whole_minutes(minutes), 60)
    return f"{mins} min" if hours == 0 else f"{hours} h {mins:02d} min"
