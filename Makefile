# Convenience targets. Everything also works with the plain commands in README.md.
.PHONY: install backend frontend test test-backend test-frontend lint build docker fixtures

install:
	cd backend && python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
	cd frontend && npm ci

backend:
	cd backend && . .venv/bin/activate && python manage.py runserver 8000

frontend:
	cd frontend && npm run dev

test: test-backend test-frontend

test-backend:
	cd backend && . .venv/bin/activate && pytest

test-frontend:
	cd frontend && npm run typecheck && npm test

lint:
	cd backend && . .venv/bin/activate && ruff check . && ruff format --check .
	cd frontend && npm run lint

build:
	cd frontend && npm run build

docker:
	docker build -t weather-aware-truck-routing . && docker run --rm -p 8000:8000 -e DJANGO_SECRET_KEY=local-docker weather-aware-truck-routing

# Regenerate the frontend mock fixtures from the real API (live network).
fixtures:
	cd backend && . .venv/bin/activate && python manage.py analyze_trip "Denver, CO" "Salt Lake City, UT" \
		--interval 25 --load 38000 --scenario storm_demo \
		--out ../frontend/src/mocks/analyze.sample.json --heatmap-out ../frontend/src/mocks/heatmap.sample.json
