"""Shared HTTP client for every upstream provider (OSRM, Open-Meteo and the backup weather
services, Photon, Nominatim).

One ``requests.Session`` (connection pooling, identifying User-Agent) with a polite urllib3
retry policy: GET only, at most 2 retries on 429/502/503/504 with exponential backoff, and
``Retry-After`` honoured but capped so a single slow provider cannot stall a request.

``get_json`` turns every transport/HTTP/JSON failure into the caller's ``ServiceError``
subclass with a human message; the technical details only go to the server log.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Collection, Mapping, Sequence
from datetime import datetime, timedelta, timezone
from typing import Any

import requests
from django.conf import settings
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from .errors import ServiceError

logger = logging.getLogger(__name__)

RETRY_STATUSES = (429, 502, 503, 504)
MAX_RETRY_AFTER_S = 5.0
# How long to stop calling a provider after it timed out, refused the connection or failed.
OUTAGE_COOLDOWN_S = 60.0
MINUTE_LIMIT_COOLDOWN_S = 60.0
# Statuses a keyed provider answers with when the key is wrong, expired or not on the plan.
KEY_REJECTED_STATUSES = (401, 402, 403)


class _CappedRetry(Retry):
    """urllib3 ``Retry`` that never sleeps longer than ``MAX_RETRY_AFTER_S`` for Retry-After."""

    def get_retry_after(self, response):  # type: ignore[override]
        value = super().get_retry_after(response)
        return None if value is None else min(value, MAX_RETRY_AFTER_S)


_session: requests.Session | None = None
_session_lock = threading.Lock()


def _build_session() -> requests.Session:
    retry = _CappedRetry(
        total=2,
        connect=2,
        read=1,  # a read timeout already cost a full timeout; retry it only once
        status=2,
        backoff_factor=0.5,
        status_forcelist=RETRY_STATUSES,
        allowed_methods=frozenset({"GET"}),
        respect_retry_after_header=True,
        raise_on_status=False,  # hand the final response back so we can map it
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=8, pool_maxsize=16)
    session = requests.Session()
    session.headers.update({"User-Agent": settings.HTTP_USER_AGENT, "Accept": "application/json"})
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def get_session() -> requests.Session:
    """The process-wide session (thread-safe lazy init; ``requests.Session`` is safe for
    concurrent GETs through a pooled adapter)."""
    global _session
    if _session is None:
        with _session_lock:
            if _session is None:
                _session = _build_session()
    return _session


def reset_session() -> None:
    """Drop the shared session (tests / settings changes)."""
    global _session
    with _session_lock:
        if _session is not None:
            _session.close()
        _session = None


def get_json(
    url: str,
    params: Mapping[str, Any] | None = None,
    *,
    error_cls: type[ServiceError],
    service: str,
    passthrough_statuses: Collection[int] = (),
    timeout: float | None = None,
    secrets: Sequence[str] = (),
) -> Any:
    """GET ``url`` and return the decoded JSON body.

    ``passthrough_statuses``: non-2xx statuses whose JSON body is returned to the caller
    instead of raising (e.g. OSRM's 400 ``{"code": "NoRoute"}`` or Open-Meteo's 400
    ``{"error": true, "reason": ...}``) so provider-specific errors can be mapped precisely.

    ``secrets``: API keys that appear in the URL. They are replaced by ``***`` in every log line.

    Raises ``error_cls`` (a ``ServiceError``) with a user-facing message on timeouts,
    connection errors, other non-2xx responses and undecodable bodies. Its ``cooldown_s`` says
    how long the provider should be left alone (rate limits and outages), else ``None``.
    """

    def safe(text: object) -> str:
        out = str(text)
        for secret in secrets:
            if secret:
                out = out.replace(secret, "***")
        return out

    timeout = settings.HTTP_TIMEOUT_SECONDS if timeout is None else timeout
    started = time.perf_counter()
    try:
        response = get_session().get(url, params=params, timeout=timeout)
    except requests.Timeout as exc:
        logger.warning("%s timeout after %.1fs: %s (%s)", service, timeout, safe(url), safe(exc))
        raise error_cls(
            f"{service} did not respond in time. Please retry in a moment.",
            cooldown_s=OUTAGE_COOLDOWN_S,
        ) from exc
    except requests.RequestException as exc:  # connection refused, DNS, too many retries, ...
        logger.warning("%s request failed: %s (%s)", service, safe(url), safe(exc))
        raise error_cls(cooldown_s=OUTAGE_COOLDOWN_S) from exc

    elapsed_ms = (time.perf_counter() - started) * 1000
    status = response.status_code
    logger.debug("%s %s -> %s in %.0f ms", service, safe(response.url), status, elapsed_ms)

    if status == 429:
        reason = _rate_limit_reason(response)
        logger.warning("%s rate-limited the request (%s): %s", service, reason, safe(response.url))
        raise error_cls(
            _rate_limit_message(service, reason), cooldown_s=_rate_limit_cooldown_s(reason)
        )
    if not (200 <= status < 300) and status not in passthrough_statuses:
        logger.warning(
            "%s returned HTTP %s for %s: %s",
            service,
            status,
            safe(response.url),
            safe(response.text[:300]),
        )
        # 401/403 (bad or expired key) and 5xx are provider-wide, other 4xx are about this call.
        provider_wide = status >= 500 or status in KEY_REJECTED_STATUSES
        message = None
        if status in KEY_REJECTED_STATUSES and any(secrets):
            message = (
                f"{service} rejected the API key. Check the key and that your plan "
                "includes this API."
            )
        raise error_cls(message, cooldown_s=OUTAGE_COOLDOWN_S if provider_wide else None)

    try:
        return response.json()
    except ValueError as exc:
        logger.warning(
            "%s returned a non-JSON body (HTTP %s) for %s: %r",
            service,
            status,
            safe(response.url),
            safe(response.text[:200]),
        )
        raise error_cls(cooldown_s=OUTAGE_COOLDOWN_S) from exc


def _rate_limit_reason(response: requests.Response) -> str:
    """The provider's own reason for a 429, e.g. Open-Meteo's ``{"reason": "Daily API request
    limit exceeded..."}``. Empty when the body has none."""
    try:
        body = response.json()
    except ValueError:
        return ""
    reason = body.get("reason") if isinstance(body, dict) else None
    return reason if isinstance(reason, str) else ""


def _rate_limit_message(service: str, reason: str) -> str:
    """Tell the user how long to wait: free tiers cap requests per minute, hour and day."""
    lowered = reason.lower()
    if "daily" in lowered:
        return (
            f"{service} has reached its free daily request limit for this server. "
            "New trips will work again after midnight UTC."
        )
    if "hourly" in lowered:
        return (
            f"{service} has reached its free hourly request limit for this server. "
            "Please retry later this hour."
        )
    return f"{service} is rate-limiting requests right now. Please wait a minute and retry."


def _rate_limit_cooldown_s(reason: str, now: datetime | None = None) -> float:
    """Seconds until the exhausted quota resets: midnight UTC for a daily limit, the next hour
    for an hourly one, a minute otherwise."""
    now = now or datetime.now(timezone.utc)
    lowered = reason.lower()
    if "daily" in lowered:
        reset = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    elif "hourly" in lowered:
        reset = (now + timedelta(hours=1)).replace(minute=0, second=0, microsecond=0)
    else:
        return MINUTE_LIMIT_COOLDOWN_S
    return max((reset - now).total_seconds(), MINUTE_LIMIT_COOLDOWN_S)
