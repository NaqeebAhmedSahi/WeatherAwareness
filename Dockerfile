# Single-container deploy: Vite builds the React app, Django (gunicorn + WhiteNoise)
# serves both the API at /api/ and the static frontend at /.

# ---- 1. Frontend build ------------------------------------------------------
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# Same-origin API in production.
ENV VITE_API_URL=""
RUN npm run build

# ---- 2. Django runtime ------------------------------------------------------
FROM python:3.12-slim AS app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DJANGO_DEBUG=false \
    PORT=8000
WORKDIR /app

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./
COPY --from=web /web/dist ./frontend_dist
# Pre-compress the frontend so WhiteNoise serves .gz variants (GZipMiddleware doesn't see them).
RUN python -m whitenoise.compress frontend_dist \
 && DJANGO_SECRET_KEY=collectstatic-only python manage.py collectstatic --noinput

RUN useradd --create-home appuser && chown -R appuser /app
USER appuser

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python -c "import urllib.request,os;urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/api/health/',timeout=4)"
# One process, many threads: the work is I/O-bound (provider calls), and a single process
# shares one in-memory cache, so repeat trips don't spend the Open-Meteo quota twice.
CMD ["sh", "-c", "gunicorn config.wsgi:application --bind 0.0.0.0:${PORT} --workers 1 --threads 8 --timeout 120 --access-logfile -"]
