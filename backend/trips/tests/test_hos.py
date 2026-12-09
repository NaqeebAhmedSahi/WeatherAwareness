"""Simplified hours-of-service rest planning and wall-clock offsets."""

from __future__ import annotations

import math

import pytest

from trips.services.hos import (
    BREAK_DURATION_S,
    REST_DURATION_S,
    PlannedRest,
    plan_rests,
    wall_clock_offset,
)

H = 3600.0


@pytest.mark.parametrize(
    ("total_hours", "expected"),
    [
        (0.0, []),
        (5.0, []),
        (8.0, []),  # no rest at the moment the trip ends
        (8.0 + 1 / 3600, [("break_30m", 8.0)]),
        (9.0, [("break_30m", 8.0)]),
        (11.0, [("break_30m", 8.0)]),
        (12.0, [("break_30m", 8.0), ("rest_10h", 11.0)]),
        (19.0, [("break_30m", 8.0), ("rest_10h", 11.0)]),
        (
            25.0,
            [("break_30m", 8.0), ("rest_10h", 11.0), ("break_30m", 19.0), ("rest_10h", 22.0)],
        ),
        (
            34.0,
            [
                ("break_30m", 8.0),
                ("rest_10h", 11.0),
                ("break_30m", 19.0),
                ("rest_10h", 22.0),
                ("break_30m", 30.0),
                ("rest_10h", 33.0),
            ],
        ),
    ],
)
def test_plan_rests(total_hours: float, expected: list[tuple[str, float]]) -> None:
    rests = plan_rests(total_hours * H)
    assert [(r.kind, r.at_drive_seconds / H) for r in rests] == expected
    for rest in rests:
        assert rest.duration_s == (
            BREAK_DURATION_S if rest.kind == "break_30m" else REST_DURATION_S
        )


def test_negative_drive_time_needs_no_rest() -> None:
    assert plan_rests(-10.0) == []


@pytest.mark.parametrize("bad", [math.inf, math.nan])
def test_non_finite_drive_time_is_rejected(bad: float) -> None:
    with pytest.raises(ValueError):
        plan_rests(bad)


def test_wall_clock_offset_adds_rests_that_started_before() -> None:
    rests = plan_rests(25 * H)  # breaks at 8 h / 19 h, rests at 11 h / 22 h
    assert wall_clock_offset(0.0, rests) == 0.0
    assert wall_clock_offset(5 * H, rests) == 5 * H
    assert wall_clock_offset(9 * H, rests) == 9 * H + 0.5 * H
    assert wall_clock_offset(12 * H, rests) == 12 * H + 0.5 * H + 10 * H
    assert wall_clock_offset(25 * H, rests) == 25 * H + 2 * 0.5 * H + 2 * 10 * H


def test_rest_starting_exactly_now_is_not_counted() -> None:
    rests = [PlannedRest("break_30m", 8 * H, BREAK_DURATION_S)]
    assert wall_clock_offset(8 * H, rests) == 8 * H
    assert wall_clock_offset(8 * H + 1, rests) == 8 * H + 1 + BREAK_DURATION_S


def test_wall_clock_offset_without_rests_is_driving_time() -> None:
    assert wall_clock_offset(1234.5, []) == 1234.5
