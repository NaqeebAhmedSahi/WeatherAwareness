"""HTTP endpoints. Views stay thin: validate → call one service → serialize.

Errors are raised as exceptions and rendered by ``trips.api.errors.api_exception_handler``.
"""

from __future__ import annotations

from django.utils import timezone
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from trips.services import geocoding, weather
from trips.services.analyze import analyze_trip
from trips.services.heatmap import build_heatmap

from .errors import error_response
from .serializers import (
    AnalyzeRequestSerializer,
    GeocodeQuerySerializer,
    HeatmapRequestSerializer,
    WeatherTestSerializer,
    analyze_json,
    heatmap_json,
    iso_utc,
    place_json,
    weather_api_key,
    weather_test_json,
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


class WeatherTestThrottle(AnonRateThrottle):
    scope = "weather_test"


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
        payload = AnalyzeRequestSerializer(data=request.data, context=weather_api_key(request))
        payload.is_valid(raise_exception=True)
        result = analyze_trip(payload.to_trip_request())
        return Response(analyze_json(result))


class HeatmapView(APIView):
    throttle_classes = [HeatmapThrottle]

    def post(self, request: Request) -> Response:
        payload = HeatmapRequestSerializer(data=request.data, context=weather_api_key(request))
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        result = build_heatmap(
            data["routes"],
            data["departure_time"],
            float(data["load_lb"]),
            payload.scenario_object(),
            payload.weather_choice(),
        )
        return Response(heatmap_json(result))


class WeatherProvidersView(APIView):
    """The weather sources the app can pick from, and which ones need the user's key."""

    def get(self, request: Request) -> Response:
        return Response({"default": weather.AUTO, "providers": weather.provider_catalog()})


class WeatherTestView(APIView):
    """One small forecast from the picked source, to check a key before saving it."""

    throttle_classes = [WeatherTestThrottle]

    def post(self, request: Request) -> Response:
        payload = WeatherTestSerializer(data=request.data, context=weather_api_key(request))
        payload.is_valid(raise_exception=True)
        return Response(weather_test_json(weather.probe_provider(payload.weather_choice())))


class ApiNotFoundView(APIView):
    """JSON 404 for unknown ``/api/...`` paths (instead of Django's HTML page)."""

    def get(self, request: Request, *args, **kwargs) -> Response:
        return error_response(404, "not_found", "Unknown API endpoint.")

    post = put = patch = delete = get
