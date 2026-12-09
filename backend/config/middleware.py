"""Project-level middleware."""

from __future__ import annotations

from django.http import HttpRequest, HttpResponse, JsonResponse

HEALTH_PATH = "/api/health/"


class HealthCheckMiddleware:
    """Answer ``GET /api/health/`` before ``ALLOWED_HOSTS`` validation.

    Container and platform probes (Docker ``HEALTHCHECK``, Render, load balancers) call the
    app by IP or an internal host name that isn't in ``ALLOWED_HOSTS``; Django would answer
    400 and the instance would be marked unhealthy. Only this read-only, data-free endpoint
    bypasses the host check — every other request is validated as usual. Must be first in
    ``MIDDLEWARE``.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        if request.method in ("GET", "HEAD") and request.path == HEALTH_PATH:
            from trips.api.views import health_payload  # local import: app registry is ready

            return JsonResponse(health_payload())
        return self.get_response(request)
