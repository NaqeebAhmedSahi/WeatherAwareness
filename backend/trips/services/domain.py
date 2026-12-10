"""Domain types shared by every service module.

These mirror the API reference in README.md. Service code passes these dataclasses
around; only ``trips/api/serializers.py`` turns them into JSON. Keep this file
free of I/O and Django imports so the pure-logic modules stay trivially testable.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Literal

LngLat = tuple[float, float]  # (lng, lat) — GeoJSON order


class RiskLevel(str, Enum):
    """Ordered risk levels. ``.score`` gives the 0–4 numeric value."""

    LOW = "low"
    MODERATE = "moderate"
    HIGH = "high"
    SEVERE = "severe"
    NO_TRAVEL = "no_travel"

    @property
    def score(self) -> int:
        return _LEVEL_ORDER.index(self)

    @property
    def label(self) -> str:
        return _LEVEL_LABELS[self]

    @classmethod
    def from_score(cls, score: int) -> RiskLevel:
        return _LEVEL_ORDER[max(0, min(4, int(score)))]

    def __lt__(self, other: RiskLevel) -> bool:  # type: ignore[override]
        return self.score < other.score

    def __le__(self, other: RiskLevel) -> bool:  # type: ignore[override]
        return self.score <= other.score

    def __gt__(self, other: RiskLevel) -> bool:  # type: ignore[override]
        return self.score > other.score

    def __ge__(self, other: RiskLevel) -> bool:  # type: ignore[override]
        return self.score >= other.score


_LEVEL_ORDER = [
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
]
_LEVEL_LABELS = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No Travel",
}
ALL_LEVELS: tuple[RiskLevel, ...] = tuple(_LEVEL_ORDER)

LoadRule = Literal[
    "wind_55_plus_any_load",
    "wind_45_54_over_30k_no_travel",
    "wind_35_44_over_40k_severe",
]
RouteSource = Literal["osrm_alternative", "osrm_via", "osrm_combined"]
RestKind = Literal["break_30m", "rest_10h"]
ScenarioName = Literal["live", "storm_demo"]


# --------------------------------------------------------------------------- places


@dataclass(frozen=True)
class Place:
    label: str
    lat: float
    lng: float


# --------------------------------------------------------------------------- weather & risk


@dataclass(frozen=True)
class WeatherSample:
    """Weather at one place and hour, already in the units the risk table uses."""

    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float
    gust_mph: float | None = None
    temperature_f: float | None = None
    weather_code: int | None = None


@dataclass(frozen=True)
class RiskAssessment:
    level: RiskLevel
    wind_level: RiskLevel
    rain_level: RiskLevel
    snow_level: RiskLevel
    wind_level_with_load: RiskLevel
    load_rule: LoadRule | None
    drivers: list[str]

    @property
    def score(self) -> int:
        return self.level.score


# --------------------------------------------------------------------------- routing


@dataclass
class RouteGeometry:
    """A drivable route as returned by the routing layer (full resolution).

    ``coordinates`` has N points; ``segment_distance_m`` / ``segment_duration_s`` have
    N-1 entries (one per segment between consecutive points). Durations are the
    provider's (car) values — truck adjustment happens in ``checkpoints.truck_timeline``.
    """

    coordinates: list[LngLat]
    segment_distance_m: list[float]
    segment_duration_s: list[float]
    distance_m: float
    duration_s: float
    via: str = ""
    source: RouteSource = "osrm_alternative"


@dataclass(frozen=True)
class TimelinePoint:
    """Cumulative position along a route: miles from origin and truck driving seconds."""

    mile: float
    drive_seconds: float


@dataclass(frozen=True)
class CheckpointLocation:
    """A sampling point along a route before weather is attached."""

    index: int
    mile: float
    lat: float
    lng: float
    drive_seconds: float  # truck driving time from origin to here (no rest)
    eta: datetime  # wall-clock arrival (UTC), includes HOS rest if enabled
    segment_start_mi: float
    segment_end_mi: float


@dataclass(frozen=True)
class RestStop:
    kind: RestKind
    mile: float
    lat: float
    lng: float
    start_time: datetime
    end_time: datetime


@dataclass
class Checkpoint:
    location: CheckpointLocation
    forecast_time: datetime
    weather: WeatherSample
    risk: RiskAssessment


@dataclass(frozen=True)
class RiskSummary:
    miles_by_level: dict[RiskLevel, float]
    average_risk: float
    max_level: RiskLevel
    checkpoint_count: int

    @property
    def has_no_travel(self) -> bool:
        return self.miles_by_level.get(RiskLevel.NO_TRAVEL, 0.0) > 0.0

    def miles(self, level: RiskLevel) -> float:
        return self.miles_by_level.get(level, 0.0)


@dataclass
class AnalyzedRoute:
    id: str  # "A" | "B" | "C"
    name: str  # "Route A"
    via: str
    source: RouteSource
    distance_mi: float
    drive_duration_min: float
    total_duration_min: float
    departure_time: datetime
    arrival_time: datetime
    display_coordinates: list[LngLat]
    checkpoints: list[Checkpoint]
    risk_summary: RiskSummary
    rest_stops: list[RestStop]
    rank: int = 0
    is_recommended: bool = False


@dataclass(frozen=True)
class Recommendation:
    route_id: str
    ranking: list[str]
    headline: str
    reasons: list[str]
    all_routes_no_travel: bool
    criteria: tuple[str, ...] = (
        "no_travel_miles",
        "severe_miles",
        "high_miles",
        "average_risk",
        "total_duration_min",
    )


# --------------------------------------------------------------------------- scenario


@dataclass(frozen=True)
class StormScenario:
    center: LngLat
    peak_time: datetime
    radius_mi: float
    speed_mph: float = 22.0
    bearing_deg: float = 70.0
    time_sigma_h: float = 5.0
    description: str = (
        "Simulated blizzard centred on the fastest route's midpoint, peaking when a truck "
        "leaving now would reach it. It drifts and fades over a few hours, so a later "
        "departure meets less of it."
    )
    type: Literal["storm_demo"] = "storm_demo"
    route_id: str | None = None  # the route the storm was placed on (analyze); None when unknown
    route_mile: float | None = None  # how far along that route its centre sits


# --------------------------------------------------------------------------- request / response


@dataclass(frozen=True)
class PlaceQuery:
    label: str
    lat: float | None = None
    lng: float | None = None


@dataclass(frozen=True)
class WeatherChoice:
    """The weather source picked in the app: ``"auto"`` or a provider id.

    ``api_key`` is the user's own key for that provider, sent per request from their browser.
    It is used for that provider's calls only and never stored, logged or echoed (it is
    excluded from ``repr``; caches and cooldowns use a hash of it).
    """

    provider: str = "auto"
    api_key: str = field(default="", repr=False)


@dataclass(frozen=True)
class TripRequest:
    origin: PlaceQuery
    destination: PlaceQuery
    departure_time: datetime  # timezone-aware
    load_lb: float
    sample_interval_mi: int  # 10 | 25 | 50
    apply_hos: bool = True
    scenario: ScenarioName = "live"
    weather: WeatherChoice = WeatherChoice()
    storm_count: int = 1  # simulated storms when scenario is "storm_demo" (1 to MAX_STORMS)
    # The clock the simulated storms are timed for. None: now, rounded up to the quarter hour.
    # A re-run sends back the one it was given, so its storms stay exactly where they were.
    storm_timed_for: datetime | None = None


@dataclass(frozen=True)
class DepartureSuggestion:
    """A later departure at which one route avoids Severe and No Travel weather.

    Only made when every route crosses Severe or No Travel weather at the chosen departure.
    ``departure_time`` is None when no departure within ``searched_hours`` clears any route.
    """

    searched_hours: int
    departure_time: datetime | None = None
    route_id: str | None = None
    wait_min: float | None = None  # after the chosen departure
    high_miles: float | None = None  # High-risk miles left on that route


@dataclass
class AnalyzeResult:
    origin: Place
    destination: Place
    request: TripRequest
    departure_time_utc: datetime
    routes: list[AnalyzedRoute]
    recommendation: Recommendation
    warnings: list[str] = field(default_factory=list)
    storms: list[StormScenario] = field(default_factory=list)  # simulated, first on the fastest
    generated_at: datetime | None = None
    weather_sources: list[str] = field(default_factory=list)  # provider labels, primary first
    departure_suggestion: DepartureSuggestion | None = None
    storm_timed_for: datetime | None = None  # None unless the storm demo is on

    @property
    def scenario(self) -> StormScenario | None:
        """The first simulated storm (the response's single-storm ``scenario`` field)."""
        return self.storms[0] if self.storms else None


@dataclass(frozen=True)
class HeatmapGrid:
    min_lng: float
    min_lat: float
    cell_lat_deg: float
    cell_lng_deg: float
    rows: int
    cols: int

    def cell_center(self, row: int, col: int) -> tuple[float, float]:
        """Return ``(lat, lng)`` of the centre of cell ``(row, col)``."""
        return (
            self.min_lat + (row + 0.5) * self.cell_lat_deg,
            self.min_lng + (col + 0.5) * self.cell_lng_deg,
        )


@dataclass
class HeatmapResult:
    start_time: datetime
    times: list[datetime]
    grid: HeatmapGrid
    cells: list[tuple[int, int]]
    score: list[list[float]]
    wind_mph: list[list[float]]
    rain_in_hr: list[list[float]]
    snow_in_hr: list[list[float]]
