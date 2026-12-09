"""Django settings for the Weather-Aware Truck Routing API.

Every deploy-specific value comes from the environment (see ``.env.example``
at the repository root). Defaults are safe for local development.
"""

from __future__ import annotations

import os
from pathlib import Path

from corsheaders.defaults import default_headers
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BASE_DIR.parent

# Load the repo-root .env (if any) for local development; real env vars win.
load_dotenv(REPO_ROOT / ".env", override=False)


def env_bool(name: str, default: bool = False) -> bool:
    return os.environ.get(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


def env_list(name: str, default: str = "") -> list[str]:
    return [item.strip() for item in os.environ.get(name, default).split(",") if item.strip()]


DEBUG = env_bool("DJANGO_DEBUG", True)
SECRET_KEY = os.environ.get(
    "DJANGO_SECRET_KEY",
    "dev-only-insecure-key-change-me" if DEBUG else "",
)
if not SECRET_KEY:
    raise RuntimeError("DJANGO_SECRET_KEY must be set when DJANGO_DEBUG is false")

ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,0.0.0.0")
# Render injects the service's public host name; trust it automatically.
if os.environ.get("RENDER_EXTERNAL_HOSTNAME"):
    ALLOWED_HOSTS.append(os.environ["RENDER_EXTERNAL_HOSTNAME"])
CSRF_TRUSTED_ORIGINS = env_list("DJANGO_CSRF_TRUSTED_ORIGINS")

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "trips",
]

MIDDLEWARE = [
    "config.middleware.HealthCheckMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {"context_processors": ["django.template.context_processors.request"]},
    }
]

WSGI_APPLICATION = "config.wsgi.application"

# The API is stateless; SQLite only exists so Django's machinery is happy.
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": BASE_DIR / "db.sqlite3",
    }
}

# In-process cache: gunicorn runs one worker with threads (see Dockerfile) so every request
# shares it. Several workers or instances would need Redis instead.
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "truck-routing",
        "TIMEOUT": 30 * 60,
        "OPTIONS": {"MAX_ENTRIES": 20000},
    }
}

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

# Production single-container deploy: the built React app is copied here and
# served by WhiteNoise at "/" (see config/urls.py and the Dockerfile).
FRONTEND_DIST_DIR = Path(os.environ.get("FRONTEND_DIST_DIR", BASE_DIR / "frontend_dist"))
if FRONTEND_DIST_DIR.is_dir():
    WHITENOISE_ROOT = FRONTEND_DIST_DIR


def _is_vite_hashed_asset(path: str, url: str) -> bool:
    """Vite fingerprints everything under /assets/ — cache those forever."""
    return url.startswith("/assets/")


WHITENOISE_IMMUTABLE_FILE_TEST = _is_vite_hashed_asset

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "trips.api.errors.api_exception_handler",
    # Per-client-IP limits (counted in the default cache): analyze/heatmap fan out to
    # rate-limited public providers (OSRM, Open-Meteo).
    "DEFAULT_THROTTLE_RATES": {
        "analyze": os.environ.get("THROTTLE_ANALYZE", "30/min"),
        "heatmap": os.environ.get("THROTTLE_HEATMAP", "30/min"),
        "geocode": os.environ.get("THROTTLE_GEOCODE", "120/min"),
        "weather_test": os.environ.get("THROTTLE_WEATHER_TEST", "10/min"),
    },
}

CORS_ALLOWED_ORIGINS = env_list(
    "CORS_ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
)
# The app sends a user's own weather API key in this header (see trips.api.serializers).
CORS_ALLOW_HEADERS = (*default_headers, "x-weather-api-key")

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

# --- External providers (all keyless by default) -------------------------
HTTP_USER_AGENT = os.environ.get(
    "HTTP_USER_AGENT", "weather-aware-truck-routing/1.0 (assessment demo)"
)
HTTP_TIMEOUT_SECONDS = float(os.environ.get("HTTP_TIMEOUT_SECONDS", "20"))
OSRM_BASE_URL = os.environ.get("OSRM_BASE_URL", "https://router.project-osrm.org")
OPEN_METEO_BASE_URL = os.environ.get("OPEN_METEO_BASE_URL", "https://api.open-meteo.com")
PHOTON_BASE_URL = os.environ.get("PHOTON_BASE_URL", "https://photon.komoot.io")
NOMINATIM_BASE_URL = os.environ.get("NOMINATIM_BASE_URL", "https://nominatim.openstreetmap.org")

# --- Weather provider failover ---------------------------------------------
# Tried in this order. Each provider only gets the locations the previous ones couldn't serve,
# and one that hits a quota is skipped until it resets. Providers that need a key are skipped
# while their key is empty, so out of the box it is Open-Meteo, then keyless MET Norway.
WEATHER_PROVIDERS = env_list(
    "WEATHER_PROVIDERS",
    "open-meteo,weatherapi,pirate-weather,visual-crossing,openweathermap,met-norway",
)
OPEN_METEO_API_KEY = os.environ.get("OPEN_METEO_API_KEY", "")  # paid plan, optional
OPEN_METEO_CUSTOMER_URL = os.environ.get(
    "OPEN_METEO_CUSTOMER_URL", "https://customer-api.open-meteo.com"
)
WEATHERAPI_KEY = os.environ.get("WEATHERAPI_KEY", "")
PIRATE_WEATHER_API_KEY = os.environ.get("PIRATE_WEATHER_API_KEY", "")
VISUAL_CROSSING_API_KEY = os.environ.get("VISUAL_CROSSING_API_KEY", "")
OPENWEATHERMAP_API_KEY = os.environ.get("OPENWEATHERMAP_API_KEY", "")
MET_NORWAY_BASE_URL = os.environ.get("MET_NORWAY_BASE_URL", "https://api.met.no")
WEATHERAPI_BASE_URL = os.environ.get("WEATHERAPI_BASE_URL", "https://api.weatherapi.com")
PIRATE_WEATHER_BASE_URL = os.environ.get("PIRATE_WEATHER_BASE_URL", "https://api.pirateweather.net")
VISUAL_CROSSING_BASE_URL = os.environ.get(
    "VISUAL_CROSSING_BASE_URL", "https://weather.visualcrossing.com"
)
OPENWEATHERMAP_BASE_URL = os.environ.get(
    "OPENWEATHERMAP_BASE_URL", "https://api.openweathermap.org"
)

# --- Trip modelling assumptions (documented in README) -------------------
TRUCK_MAX_SPEED_MPH = float(os.environ.get("TRUCK_MAX_SPEED_MPH", "65"))

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "root": {"handlers": ["console"], "level": os.environ.get("LOG_LEVEL", "INFO")},
}
