"""Service-layer exceptions. The API layer maps each to an HTTP status + error code
(see README.md "API reference")."""

from __future__ import annotations


class ServiceError(Exception):
    code = "internal_error"
    http_status = 500
    default_message = "Something went wrong while planning the trip."

    def __init__(self, message: str | None = None, *, cooldown_s: float | None = None):
        self.message = message or self.default_message
        # Set for provider-wide failures (rate limit, outage): how long to stop asking that
        # provider. ``None`` means the failure was specific to this request.
        self.cooldown_s = cooldown_s
        super().__init__(self.message)


class GeocodeNotFound(ServiceError):
    code = "geocode_not_found"
    http_status = 422
    default_message = "Couldn't find that place. Try a city and state."


class SameLocation(ServiceError):
    code = "same_location"
    http_status = 422
    default_message = "Origin and destination are the same place."


class NoRoute(ServiceError):
    code = "no_route"
    http_status = 422
    default_message = "No drivable route was found between these places."


class RoutingUnavailable(ServiceError):
    code = "routing_unavailable"
    http_status = 502
    default_message = "The routing service is unavailable right now. Please retry in a moment."


class WeatherUnavailable(ServiceError):
    code = "weather_unavailable"
    http_status = 502
    default_message = "The weather service is unavailable right now. Please retry in a moment."


class GeocodingUnavailable(ServiceError):
    code = "geocoding_unavailable"
    http_status = 502
    default_message = "The place search service is unavailable right now. Please retry."
