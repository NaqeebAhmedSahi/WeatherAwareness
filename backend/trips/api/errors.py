"""One JSON error shape for every failure (README.md "API reference").

``{"error": {"code": str, "message": str, "fields": {field: [messages]} | null}}``

* DRF validation errors → 400 ``validation_error`` with ``fields`` (nested keys dotted,
  e.g. ``origin.label``); malformed JSON → 400 ``validation_error`` without fields.
* ``ServiceError`` subclasses → their own status / code / human message.
* Throttling → 429 ``rate_limited`` (+ ``Retry-After``); other DRF errors keep their status.
* Anything else → logged with traceback, 500 ``internal_error`` (never a stack trace).
"""

from __future__ import annotations

import logging
import math
from typing import Any

from django.core.exceptions import PermissionDenied as DjangoPermissionDenied
from django.http import Http404
from rest_framework import exceptions, status
from rest_framework.response import Response

from trips.services.errors import ServiceError

logger = logging.getLogger("trips.api")

FIELD_LABELS = {
    "origin": "Origin",
    "origin.label": "Origin",
    "origin.lat": "Origin latitude",
    "origin.lng": "Origin longitude",
    "destination": "Destination",
    "destination.label": "Destination",
    "destination.lat": "Destination latitude",
    "destination.lng": "Destination longitude",
    "departure_time": "Departure time",
    "load_lb": "Load",
    "sample_interval_mi": "Sample interval",
    "apply_hos": "Hours-of-service option",
    "scenario": "Scenario",
    "storm_count": "Storm count",
    "storm_timed_for": "Storm clock",
    "storms": "Storms",
    "weather_provider": "Weather source",
    "weather_api_key": "Weather API key",
    "routes": "Routes",
    "q": "Search text",
    "limit": "Limit",
}


def error_response(
    http_status: int,
    code: str,
    message: str,
    fields: dict[str, list[str]] | None = None,
    headers: dict[str, str] | None = None,
) -> Response:
    return Response(
        {"error": {"code": code, "message": message, "fields": fields}},
        status=http_status,
        headers=headers,
    )


def api_exception_handler(exc: Exception, context: dict) -> Response:
    if isinstance(exc, ServiceError):
        level = logging.WARNING if exc.http_status >= 500 else logging.INFO
        logger.log(level, "%s (%s): %s", exc.code, exc.http_status, exc.message)
        return error_response(exc.http_status, exc.code, exc.message)

    if isinstance(exc, Http404):
        exc = exceptions.NotFound()
    elif isinstance(exc, DjangoPermissionDenied):
        exc = exceptions.PermissionDenied()

    if isinstance(exc, exceptions.ValidationError):
        fields = flatten_errors(exc.detail)
        return error_response(
            status.HTTP_400_BAD_REQUEST, "validation_error", validation_message(fields), fields
        )
    if isinstance(exc, exceptions.ParseError):
        return error_response(
            status.HTTP_400_BAD_REQUEST, "validation_error", "The request body is not valid JSON."
        )
    if isinstance(exc, exceptions.Throttled):
        wait = math.ceil(exc.wait) if exc.wait is not None else None
        message = "Too many requests. Please wait a moment and retry."
        if wait:
            message = f"Too many requests. Please retry in {wait} s."
        return error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "rate_limited",
            message,
            headers={"Retry-After": str(wait)} if wait else None,
        )
    if isinstance(exc, exceptions.APIException):
        return error_response(exc.status_code, exc.default_code, str(exc.detail))

    view = context.get("view")
    logger.exception("Unhandled error in %s", type(view).__name__ if view else "API", exc_info=exc)
    return error_response(
        status.HTTP_500_INTERNAL_SERVER_ERROR, "internal_error", ServiceError.default_message
    )


def flatten_errors(detail: Any, prefix: str = "") -> dict[str, list[str]]:
    """DRF's nested error detail → ``{"origin.label": ["This field is required."], ...}``."""
    out: dict[str, list[str]] = {}
    if isinstance(detail, dict):
        for key, value in detail.items():
            name = str(key) if not prefix else f"{prefix}.{key}"
            if key == "non_field_errors" and prefix:
                name = prefix
            for k, v in flatten_errors(value, name).items():
                out.setdefault(k, []).extend(v)
    elif isinstance(detail, list):
        if all(not isinstance(item, (dict, list)) for item in detail):
            out[prefix or "non_field_errors"] = [str(item) for item in detail]
        else:
            for i, item in enumerate(detail):
                for k, v in flatten_errors(item, f"{prefix}.{i}" if prefix else str(i)).items():
                    out.setdefault(k, []).extend(v)
    else:
        out[prefix or "non_field_errors"] = [str(detail)]
    return out


def validation_message(fields: dict[str, list[str]]) -> str:
    """A single readable sentence for the first problem, e.g.
    "Departure time: Departure must be within the next 7 days." (+ how many more)."""
    if not fields:
        return "The request is invalid."
    name, messages = next(iter(fields.items()))
    label = FIELD_LABELS.get(name, name.replace("_", " ").capitalize())
    text = f"{label}: {messages[0]}" if name != "non_field_errors" else messages[0]
    others = len(fields) - 1
    if others:
        text += f" (and {others} more field{'s' if others > 1 else ''})"
    return text
