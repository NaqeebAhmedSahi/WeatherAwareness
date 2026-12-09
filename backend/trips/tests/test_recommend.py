"""Route ranking order (README.md "Route recommendation") and the explanation copy."""

from __future__ import annotations

import pytest

from trips.services.domain import AnalyzedRoute
from trips.services.recommend import build_recommendation, rank_routes, ranking_key

from .factories import route


def _winner(routes: list[AnalyzedRoute]) -> str:
    return build_recommendation(routes).route_id


# --------------------------------------------------------------------------- ranking order


def test_fewer_severe_miles_wins() -> None:
    assert _winner([route("A", severe=40.0), route("B", severe=10.0, duration=700.0)]) == "B"


def test_equal_severe_fewer_high_miles_wins() -> None:
    routes = [
        route("A", severe=10.0, high=30.0),
        route("B", severe=10.0, high=12.0, duration=700.0),
    ]
    assert _winner(routes) == "B"


def test_equal_severe_and_high_lower_average_risk_wins() -> None:
    routes = [
        route("A", severe=10.0, high=12.0, average=0.80),
        route("B", severe=10.0, high=12.0, average=0.50, duration=700.0),
    ]
    assert _winner(routes) == "B"


def test_equal_risk_shorter_duration_wins() -> None:
    routes = [route("A", average=0.3, duration=640.0), route("B", average=0.3, duration=600.0)]
    assert _winner(routes) == "B"


def test_full_tie_falls_back_to_provider_order() -> None:
    routes = [route("A"), route("B"), route("C")]
    assert build_recommendation(routes).ranking == ["A", "B", "C"]


def test_no_travel_miles_rank_before_severe_miles() -> None:
    routes = [route("A", no_travel=5.0), route("B", severe=200.0, duration=900.0)]
    assert _winner(routes) == "B"


def test_full_lexicographic_ranking() -> None:
    routes = [
        route("A", no_travel=5.0),
        route("B", severe=20.0),
        route("C", severe=20.0, high=5.0),
    ]
    assert build_recommendation(routes).ranking == ["B", "C", "A"]


def test_rounding_noise_never_decides() -> None:
    # 10.04 vs 10.01 Severe miles round to the same 10.0, so High miles decide.
    routes = [route("A", severe=10.04, high=30.0), route("B", severe=10.01, high=31.0)]
    assert _winner(routes) == "A"
    # 0.304 vs 0.296 average risk both round to 0.30, so duration decides.
    routes = [route("A", average=0.304, duration=600.0), route("B", average=0.296, duration=610.0)]
    assert _winner(routes) == "A"


def test_ranking_key_rounds_each_criterion() -> None:
    key = ranking_key(
        route("B", no_travel=1.04, severe=2.06, high=3.16, average=0.666, duration=605.04), 1
    )
    assert key == (1.0, 2.1, 3.2, 0.67, 605.0, 1)


def test_rank_routes_sets_rank_and_exactly_one_recommendation() -> None:
    routes = [route("A", severe=30.0), route("B"), route("C", high=10.0)]
    ranked = rank_routes(routes)
    assert [r.id for r in ranked] == ["B", "C", "A"]
    assert [r.id for r in routes] == ["A", "B", "C"]  # input order untouched
    assert {r.id: r.rank for r in routes} == {"A": 3, "B": 1, "C": 2}
    assert [r.is_recommended for r in routes] == [False, True, False]


def test_reranking_resets_previous_flags() -> None:
    routes = [route("A"), route("B", severe=5.0)]
    rank_routes(routes)
    routes[0].risk_summary = route("A", severe=50.0).risk_summary
    rank_routes(routes)
    assert sum(r.is_recommended for r in routes) == 1
    assert routes[1].is_recommended


# --------------------------------------------------------------------------- explanation copy


def test_safer_but_slower_route_explains_every_comparison() -> None:
    routes = [
        route("A", no_travel=75.0, duration=600.0),
        route("B", duration=645.0),
        route("C", severe=40.0, duration=620.0),
    ]
    rec = build_recommendation(routes)
    assert rec.route_id == "B"
    assert rec.ranking == ["B", "C", "A"]
    assert rec.headline == "Route B avoids 75.0 mi of No Travel conditions for +45 min"
    assert rec.reasons == [
        "Route C has 40.0 mi of Severe weather; Route B has none",
        "Route A crosses 75.0 mi of No Travel conditions; Route B has none",
        "Adds 45 min vs the fastest route (Route A)",
        "No High-risk weather or worse expected on Route B",
    ]
    assert rec.all_routes_no_travel is False


def test_safest_and_fastest() -> None:
    routes = [
        route("A", severe=12.0, duration=620.0),
        route("B", duration=590.0),
        route("C", high=8.0, duration=640.0),
    ]
    rec = build_recommendation(routes)
    assert rec.headline == "Route B is both the safest and the fastest option"
    assert rec.reasons == [
        "Route C has 8.0 mi of High-risk weather; Route B has none",
        "Route A has 12.0 mi of Severe weather; Route B has none",
        "Also the fastest option (9 h 50 min total)",
        "No High-risk weather or worse expected on Route B",
    ]


def test_winner_with_some_bad_weather_reports_reduction_and_heads_up() -> None:
    routes = [route("A", severe=42.0, duration=600.0), route("B", severe=10.0, duration=665.0)]
    rec = build_recommendation(routes)
    assert rec.headline == "Route B cuts Severe weather from 42.0 to 10.0 mi for +1 h 05 min"
    assert rec.reasons == [
        "Route A has 42.0 mi of Severe weather vs 10.0 mi on Route B",
        "Adds 1 h 05 min vs the fastest route (Route A)",
        "Expect 10.0 mi of Severe weather on Route B",
    ]


def test_average_risk_comparison_copy() -> None:
    routes = [
        route("A", high=12.0, average=0.8, duration=600.0),
        route("B", high=12.0, average=0.5, duration=610.0),
    ]
    rec = build_recommendation(routes)
    assert rec.headline == "Route B has calmer weather overall for +10 min"
    assert rec.reasons[0] == (
        "Route A: same High/Severe/No Travel mileage, but rougher weather overall (average risk 0.80 vs 0.50)"
    )
    assert rec.reasons[-1] == "Expect 12.0 mi of High-risk weather on Route B"


def test_all_routes_tie_on_risk_fastest_wins() -> None:
    routes = [
        route(route_id, average=0.2, duration=minutes)
        for route_id, minutes in zip("ABC", (600.0, 615.0, 630.0))
    ]
    rec = build_recommendation(routes)
    assert rec.headline == "All routes have similar weather risk — Route A is fastest"
    assert rec.reasons[:2] == [
        "Route B: same weather risk, but 15 min slower",
        "Route C: same weather risk, but 30 min slower",
    ]


def test_complete_tie_copy() -> None:
    rec = build_recommendation([route("A"), route("B")])
    assert rec.headline == (
        "All routes have similar weather risk and travel time — Route A is the provider's first choice"
    )
    assert (
        rec.reasons[0]
        == "Route B: same weather risk and travel time — ties go to the routing provider's order"
    )


def test_every_route_has_no_travel() -> None:
    routes = [
        route("A", no_travel=20.0),
        route("B", no_travel=5.0, duration=700.0),
        route("C", no_travel=50.0),
    ]
    rec = build_recommendation(routes)
    assert rec.all_routes_no_travel is True
    assert rec.route_id == "B"
    assert (
        rec.headline
        == "No route is safe right now — delay departure if you can (Route B is the least risky)"
    )
    assert "Expect 5.0 mi of No Travel conditions on Route B" in rec.reasons
    assert sum(r.is_recommended for r in routes) == 1


def test_single_route() -> None:
    rec = build_recommendation([route("A", high=30.5, duration=590.2)])
    assert (rec.route_id, rec.ranking) == ("A", ["A"])
    assert rec.headline == "Route A is the only route available"
    assert rec.reasons == [
        "Only one distinct route was found for this trip",
        "Expect 30.5 mi of High-risk weather on Route A",
        "Estimated trip time 9 h 50 min",
    ]


def test_single_route_with_no_travel() -> None:
    rec = build_recommendation([route("A", no_travel=12.0)])
    assert rec.all_routes_no_travel is True
    assert rec.headline == "Route A crosses No Travel weather — delay departure if you can"


def test_slower_by_less_than_a_minute_counts_as_fastest() -> None:
    routes = [route("A", severe=5.0, duration=600.0), route("B", duration=600.3)]
    rec = build_recommendation(routes)
    assert rec.headline == "Route B is both the safest and the fastest option"


@pytest.mark.parametrize(
    "routes",
    [
        [route("A")],
        [route("A"), route("B")],
        [route("A", no_travel=3.0), route("B", severe=9.0), route("C", high=2.0, duration=700.0)],
        [route("A", no_travel=3.0), route("B", no_travel=4.0), route("C", no_travel=1.0)],
    ],
)
def test_reasons_are_two_to_four_lines_and_deterministic(routes: list[AnalyzedRoute]) -> None:
    first = build_recommendation(routes)
    assert 2 <= len(first.reasons) <= 4
    assert build_recommendation(routes) == first
    assert first.criteria == (
        "no_travel_miles",
        "severe_miles",
        "high_miles",
        "average_risk",
        "total_duration_min",
    )


def test_empty_input_is_rejected() -> None:
    with pytest.raises(ValueError):
        build_recommendation([])
