"""Midpoint mileage attribution and route risk summaries."""

from __future__ import annotations

from itertools import pairwise

import pytest

from trips.services.domain import ALL_LEVELS, RiskLevel
from trips.services.scoring import attribute_segments, summarize_route

from .factories import checkpoint


def test_midpoint_rule_segments() -> None:
    segments = attribute_segments([0.0, 25.0, 50.0, 60.0], 60.0)
    assert segments == [(0.0, 12.5), (12.5, 37.5), (37.5, 55.0), (55.0, 60.0)]


@pytest.mark.parametrize(
    ("miles", "total"),
    [
        ([0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 57.3], 57.3),
        ([0.0, 25.0, 50.0, 75.0, 104.0], 104.0),
        ([0.0, 3.7], 3.7),
        ([0.0, 50.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 450.0, 521.4], 521.4),
    ],
)
def test_segments_are_contiguous_and_cover_the_route(miles: list[float], total: float) -> None:
    segments = attribute_segments(miles, total)
    assert len(segments) == len(miles)
    assert segments[0][0] == 0.0
    assert segments[-1][1] == total
    for (_, end), (start, _) in pairwise(segments):
        assert end == start
    for mile, (start, end) in zip(miles, segments):
        assert start <= mile <= end
    assert sum(end - start for start, end in segments) == pytest.approx(total)


def test_degenerate_segment_inputs() -> None:
    assert attribute_segments([], 10.0) == []
    assert attribute_segments([0.0], 0.0) == [(0.0, 0.0)]
    assert attribute_segments([0.0], 12.0) == [(0.0, 12.0)]


def _route_checkpoints(levels: list[RiskLevel], miles: list[float], total: float) -> list:
    segments = attribute_segments(miles, total)
    return [
        checkpoint(i, mile, start, end, level)
        for i, (mile, (start, end), level) in enumerate(zip(miles, segments, levels))
    ]


def test_summary_miles_by_level_and_weighted_average() -> None:
    miles = [0.0, 25.0, 50.0, 75.0, 100.0]
    levels = [RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.SEVERE, RiskLevel.HIGH, RiskLevel.LOW]
    summary = summarize_route(_route_checkpoints(levels, miles, 100.0))
    assert set(summary.miles_by_level) == set(ALL_LEVELS)
    assert summary.miles_by_level == {
        RiskLevel.LOW: 25.0,  # 12.5 at each end
        RiskLevel.MODERATE: 25.0,
        RiskLevel.HIGH: 25.0,
        RiskLevel.SEVERE: 25.0,
        RiskLevel.NO_TRAVEL: 0.0,
    }
    assert summary.average_risk == pytest.approx((0 * 25 + 1 * 25 + 3 * 25 + 2 * 25) / 100)
    assert summary.max_level is RiskLevel.SEVERE
    assert summary.checkpoint_count == 5
    assert not summary.has_no_travel


def test_summary_miles_add_up_to_route_distance() -> None:
    miles = [0.0, 25.0, 50.0, 75.0, 100.0, 125.0, 150.0, 175.0, 200.0, 226.8]
    levels = [ALL_LEVELS[i % 5] for i in range(len(miles))]
    summary = summarize_route(_route_checkpoints(levels, miles, 226.8))
    assert sum(summary.miles_by_level.values()) == pytest.approx(226.8)
    assert summary.has_no_travel
    assert summary.max_level is RiskLevel.NO_TRAVEL


def test_summary_weights_by_distance_not_checkpoint_count() -> None:
    # The last checkpoint covers a short final leg, so its No Travel weighs little.
    miles = [0.0, 50.0, 60.0]
    levels = [RiskLevel.LOW, RiskLevel.LOW, RiskLevel.NO_TRAVEL]
    summary = summarize_route(_route_checkpoints(levels, miles, 60.0))
    assert summary.miles(RiskLevel.NO_TRAVEL) == pytest.approx(5.0)
    assert summary.average_risk == pytest.approx(4 * 5.0 / 60.0)


def test_summary_of_empty_or_zero_length_route() -> None:
    empty = summarize_route([])
    assert empty.average_risk == 0.0
    assert empty.max_level is RiskLevel.LOW
    assert empty.checkpoint_count == 0
    assert sum(empty.miles_by_level.values()) == 0.0

    zero = summarize_route([checkpoint(0, 0.0, 0.0, 0.0, RiskLevel.HIGH)])
    assert zero.average_risk == 0.0
    assert zero.max_level is RiskLevel.HIGH
    assert zero.checkpoint_count == 1
