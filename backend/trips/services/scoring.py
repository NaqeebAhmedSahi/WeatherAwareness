"""Route risk aggregation (pure).

Mileage attribution follows the contract's midpoint rule: every mile of road belongs to its
nearest checkpoint, so the per-level miles of a route always add up to its distance. Values
keep full float precision; rounding is the serializer's job.
"""

from __future__ import annotations

from collections.abc import Sequence
from itertools import pairwise

from .domain import ALL_LEVELS, Checkpoint, RiskLevel, RiskSummary


def attribute_segments(
    checkpoint_miles: Sequence[float], total_mi: float
) -> list[tuple[float, float]]:
    """Nearest-checkpoint (midpoint) rule: returns (start_mi, end_mi) per checkpoint.
    Segments are contiguous, start at 0 and end at ``total_mi``.

    ``checkpoint_miles`` must be ascending; boundaries are clamped into ``[0, total_mi]``.
    """
    if not checkpoint_miles:
        return []
    boundaries = [0.0]
    for before, after in pairwise(checkpoint_miles):
        boundaries.append(min(max((before + after) / 2.0, 0.0), total_mi))
    boundaries.append(total_mi)
    return list(pairwise(boundaries))


def summarize_route(checkpoints: Sequence[Checkpoint]) -> RiskSummary:
    """Miles per level (from each checkpoint's segment), distance-weighted average score,
    max level and checkpoint count."""
    miles_by_level: dict[RiskLevel, float] = {level: 0.0 for level in ALL_LEVELS}
    total_mi = weighted_score = 0.0
    max_level = RiskLevel.LOW
    for checkpoint in checkpoints:
        location, level = checkpoint.location, checkpoint.risk.level
        length = max(0.0, location.segment_end_mi - location.segment_start_mi)
        miles_by_level[level] += length
        total_mi += length
        weighted_score += length * level.score
        max_level = max(max_level, level)
    return RiskSummary(
        miles_by_level=miles_by_level,
        average_risk=weighted_score / total_mi if total_mi > 0 else 0.0,
        max_level=max_level,
        checkpoint_count=len(checkpoints),
    )
