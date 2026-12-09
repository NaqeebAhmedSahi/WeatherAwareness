"""HTTP endpoints. Views stay thin: validate → call one service → serialize.

Errors are raised as exceptions and rendered by ``trips.api.errors.api_exception_handler``.
"""

from __future__ import annotations

from django.utils import timezone
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from trips.services import geocoding
from trips.services.analyze import analyze_trip
from trips.services.heatmap import build_heatmap

from .errors import error_response
from .serializers import (
    AnalyzeRequestSerializer,
    GeocodeQuerySerializer,
    HeatmapRequestSerializer,
    analyze_json,
    heatmap_json,
    iso_utc,
    place_json,
)

API_VERSION = "1.0.0"


class AnalyzeThrottle(AnonRateThrottle):
    """Per-client-IP limit (rates in ``REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]``), counted
    in the default cache; analyze and heatmap fan out to rate-limited public providers."""

    scope = "analyze"


class HeatmapThrottle(AnonRateThrottle):
    scope = "heatmap"


class GeocodeThrottle(AnonRateThrottle):
    scope = "geocode"


def health_payload() -> dict[str, str]:
    return {"status": "ok", "time": iso_utc(timezone.now()), "version": API_VERSION}


class HealthView(APIView):
    def get(self, request: Request) -> Response:
        return Response(health_payload())


class GeocodeView(APIView):
    throttle_classes = [GeocodeThrottle]

    def get(self, request: Request) -> Response:
        params = GeocodeQuerySerializer(data=request.query_params)
        params.is_valid(raise_exception=True)
        places = geocoding.suggest(params.validated_data["q"], params.validated_data["limit"])
        return Response({"results": [place_json(p) for p in places]})


class AnalyzeView(APIView):
    throttle_classes = [AnalyzeThrottle]

    def post(self, request: Request) -> Response:
        payload = AnalyzeRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        result = analyze_trip(payload.to_trip_request())
        return Response(analyze_json(result))


class HeatmapView(APIView):
    throttle_classes = [HeatmapThrottle]

    def post(self, request: Request) -> Response:
        payload = HeatmapRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        result = build_heatmap(
            data["routes"],
            data["departure_time"],
            float(data["load_lb"]),
            payload.scenario_object(),
        )
        return Response(heatmap_json(result))


class ApiNotFoundView(APIView):
    """JSON 404 for unknown ``/api/...`` paths (instead of Django's HTML page)."""

    def get(self, request: Request, *args, **kwargs) -> Response:
        return error_response(404, "not_found", "Unknown API endpoint.")

    post = put = patch = delete = get
