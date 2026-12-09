"""Simplified FMCSA hours-of-service model used for ETAs (pure).

Rules modelled (property-carrying driver, driving time only):
  * 30-minute break once 8 h of cumulative driving have passed since the last break/rest.
  * 10-hour off-duty rest once 11 h of driving have accumulated since the last rest
    (the rest also resets the 8-hour break clock).
  * No rest is scheduled at (or after) the moment the trip ends.
Not modelled: 14-hour on-duty window, 60/70-hour cycle, sleeper-berth splits.
The driver is assumed to start the trip fully rested.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .domain import RestKind

BREAK_AFTER_DRIVING_S = 8 * 3600
BREAK_DURATION_S = 30 * 60
MAX_DRIVING_S = 11 * 3600
REST_DURATION_S = 10 * 3600


@dataclass(frozen=True)
class PlannedRest:
    kind: RestKind
    at_drive_seconds: float  # cumulative driving seconds when the rest starts
    duration_s: float


def plan_rests(total_drive_seconds: float) -> list[PlannedRest]:
    """Rests in driving order for a trip of ``total_drive_seconds`` of driving.

    When the break and the 10-hour rest fall due at the same moment, only the rest is taken
    (it satisfies the break requirement too).
    """
    if not math.isfinite(total_drive_seconds):
        raise ValueError("total_drive_seconds must be a finite number.")
    rests: list[PlannedRest] = []
    last_break = last_rest = 0.0  # driving clock at the most recent break / 10-h rest
    while True:
        break_due = last_break + BREAK_AFTER_DRIVING_S
        rest_due = last_rest + MAX_DRIVING_S
        if rest_due <= break_due:
            rest = PlannedRest("rest_10h", rest_due, REST_DURATION_S)
        else:
            rest = PlannedRest("break_30m", break_due, BREAK_DURATION_S)
        if rest.at_drive_seconds >= total_drive_seconds:
            return rests
        rests.append(rest)
        last_break = rest.at_drive_seconds
        if rest.kind == "rest_10h":
            last_rest = rest.at_drive_seconds


def wall_clock_offset(drive_seconds: float, rests: list[PlannedRest]) -> float:
    """Elapsed seconds since departure when the truck has driven ``drive_seconds``.

    Rests that *start* exactly at ``drive_seconds`` are not included (the truck has
    just arrived there).
    """
    return drive_seconds + sum(r.duration_s for r in rests if r.at_drive_seconds < drive_seconds)
