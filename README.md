# Weather-Aware Truck Routing

A web app that picks the **safest** of three truck routes. For each route it checks the weather at every checkpoint **for the hour the truck will actually be there**, applies load-aware wind rules, and weighs the risk against travel time.

> **Live app:** https://weather-aware-truck-routing-production-bb3df6ab.up.railway.app/ · **Walkthrough video:** _TODO: Loom URL_

![Denver to Salt Lake City with the simulated storm: Route B is recommended over the faster I-80 route](screenshots/desktop.png)

| Day mode | Phone: map with the panel at half | Phone: panel pulled up to full screen |
|---|---|---|
| ![Day theme with the light map style](screenshots/desktop-day.png) | <img src="screenshots/mobile-half.png" alt="Phone layout with the bottom sheet at half height" width="260"> | <img src="screenshots/mobile-full.png" alt="Phone layout with the bottom sheet at full height" width="260"> |

## Contents

- [What the project is about](#what-the-project-is-about)
- [Features](#features)
- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Risk rules](#risk-rules)
- [Route recommendation](#route-recommendation)
- [API reference](#api-reference)
- [Assumptions and design decisions](#assumptions-and-design-decisions)
- [Run locally](#run-locally)
- [Tests](#tests)
- [Deploy](#deploy)
- [Limitations](#limitations)

## What the project is about

Dispatchers usually pick the fastest route and check the weather at the origin. A truck on a 500-mile trip meets the weather of the next 8 to 10 hours, spread across several states, and a heavy load changes how dangerous crosswinds are.

This app answers one question: **which route should this truck take, leaving at this time, with this load?**

1. You enter an origin, a destination, a departure date and time, and the load weight.
2. The backend gets three alternative routes from a routing engine.
3. Along each route it places a checkpoint every 10, 25 or 50 miles and works out when the truck reaches each one, including driver rest breaks.
4. It fetches the hourly forecast for each checkpoint **at that ETA** and classifies the risk with a fixed table plus load rules.
5. It ranks the routes (fewest Severe miles, then fewest High miles, then lowest average risk, then shortest time) and explains the choice in plain language.
6. The map shows the routes coloured by risk, every checkpoint with its ETA and weather, and a weather heatmap of the whole corridor that you can scrub through the next 48 hours.

## Features

| Area | What you get |
|---|---|
| Trip form | Place autocomplete, departure date and time in your time zone, load weight, checkpoint interval (10 / 25 / 50 mi), driver hours of service on or off, one-click example trips |
| Routes | Up to 3 distinct real road routes. If the road network only offers fewer, the app shows what exists and says so |
| Checkpoints | ETA, forecast hour, wind, gusts, rain, snow, temperature, risk level and the reasons for it |
| Recommendation | Ranked routes with a headline such as "Route B avoids 100.0 mi of No Travel conditions for +45 min" and the reasons behind it |
| Route cards | Distance, total time, rest stops and a risk ribbon showing where along the route the risk is |
| Map | Routes coloured by risk, route labels, checkpoint popups, origin and destination conditions, rest stop markers, the truck's position at any hour |
| Heatmap | Corridor grid with 49 hourly frames (0 to 48 h), a slider and play button, and risk, wind, rain or snow views |
| Display | Night and day themes, four map styles (Dark, Light, Streets, Satellite). The choice is remembered in the browser |
| Mobile | The map fills the screen and the trip panel is a bottom sheet with a grab handle. Drag or tap it to switch between a peek, half screen and full screen |
| Demo mode | A clearly labelled "Simulate storm" switch adds a synthetic storm to the live forecast, so the rules can be seen working on a calm day |

## How it works

What happens when you press **Find safest route**:

```
Browser                         Django API                          Providers
───────                         ──────────                          ─────────
Trip form ── POST /api/analyze/ ──▶ validate request
                                   geocode typed places ───────────▶ Photon, then Nominatim
                                   get alternatives ───────────────▶ OSRM
                                   keep up to 3 distinct routes
                                   place checkpoints every N miles
                                   compute ETAs (65 mph cap, rest breaks)
                                   fetch hourly weather ───────────▶ Open-Meteo
                                   read each checkpoint at its ETA hour
                                   classify risk (table + load rules)
                                   miles per level, average risk
                                   rank routes, write the explanation
Routes and panel render ◀───────── JSON
Map draws routes ── POST /api/heatmap/ ──▶ corridor grid around the routes
                                   49 hourly values per cell ──────▶ Open-Meteo
Heatmap and slider ◀────────────── JSON
```

Key details:

- **ETAs.** OSRM gives a duration for every road segment. Each segment is capped at 65 mph for a truck. With hours of service on, a 30-minute break is added after 8 hours of driving and a 10-hour rest after 11 hours, so a long trip reads the forecast for the right hours.
- **Weather at the ETA.** Wind, gusts and temperature come from the forecast hour nearest the ETA. Rain and snow come from the hourly total that covers the ETA. Everything runs in UTC and is shown in your local time.
- **Fewer calls.** Checkpoint coordinates are snapped to a 0.05° grid (about 3.5 miles), so nearby checkpoints share one forecast. Many locations go in one Open-Meteo request, and results are cached.
- **Heatmap.** A grid is laid over the routes' corridor (6% of the longest route each side, 20 to 60 miles). Each cell gets 49 hourly risk scores on the same scale as the checkpoints, so a red patch means the same thing as a red checkpoint. The browser pre-renders the frames so the slider moves instantly.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["React (Vite + TypeScript)"]
    Form[Trip form] --> Store[(Zustand store)]
    Store --> Panel[Recommendation, route cards, checkpoint list]
    Store --> Map[MapLibre map: routes, checkpoints, labels]
    Store --> Heat[Corridor heatmap + 0-48 h slider]
  end
  subgraph API["Django + Django REST Framework"]
    Analyze["POST /api/analyze/"] --> Orchestrator[analyze.py]
    Orchestrator --> Routing[routing.py] --> OSRM[(OSRM)]
    Orchestrator --> Geo[geocoding.py] --> Photon[(Photon / Nominatim)]
    Orchestrator --> Weather[weather.py] --> OM[(Open-Meteo)]
    Orchestrator --> Core["Pure logic: checkpoints, hos, risk, scoring, recommend"]
    HeatAPI["POST /api/heatmap/"] --> HeatSvc[heatmap.py] --> Weather
  end
  Store -- JSON --> Analyze
  Store -- JSON --> HeatAPI
```

| Layer | Choice | Why |
|---|---|---|
| Frontend | React 19, Vite, TypeScript (strict), Tailwind CSS v4, Zustand | Fast and typed. Narrow store selectors keep the map from re-rendering |
| Map | MapLibre GL with CARTO Dark Matter, Positron and Voyager styles, and Esri World Imagery | WebGL rendering and smooth pan and zoom, with no API key |
| Backend | Django 5.2 + Django REST Framework | Stateless JSON API. No database needed |
| Routing | OSRM (`router.project-osrm.org`) | Free and keyless. Returns alternatives and per-segment timings |
| Weather | Open-Meteo hourly forecast | Free and keyless. Hourly wind, gusts, rain and snow, many locations per request |
| Geocoding | Photon for autocomplete, Nominatim as a fallback on submit | Free and keyless. Nominatim's policy forbids autocomplete, so suggestions never use it |

**No API keys are needed.** Every provider is free and keyless. Their URLs can be changed with environment variables.

## Project structure

```
.
├── backend/                         Django project
│   ├── config/                      settings, URLs, WSGI, middleware
│   ├── trips/
│   │   ├── api/
│   │   │   ├── serializers.py       request validation and response shape
│   │   │   ├── views.py             analyze, heatmap, geocode, health
│   │   │   ├── errors.py            one JSON error format for every failure
│   │   │   └── urls.py
│   │   ├── services/                all business logic, no Django views here
│   │   │   ├── analyze.py           runs one trip analysis end to end
│   │   │   ├── risk.py              risk table and load rules (pure)
│   │   │   ├── recommend.py         ranking and the plain-language explanation (pure)
│   │   │   ├── checkpoints.py       checkpoint placement and truck ETAs (pure)
│   │   │   ├── hos.py               hours-of-service rest model (pure)
│   │   │   ├── scoring.py           miles per risk level, average risk (pure)
│   │   │   ├── scenario.py          the simulated storm for demos (pure)
│   │   │   ├── geo.py               polyline and distance helpers (pure)
│   │   │   ├── domain.py            dataclasses shared by every module
│   │   │   ├── routing.py           OSRM client and 3-route selection
│   │   │   ├── weather.py           Open-Meteo client: batching, caching, ETA to hour
│   │   │   ├── geocoding.py         Photon and Nominatim client
│   │   │   ├── heatmap.py           corridor grid × 49 forecast hours
│   │   │   └── http.py              shared HTTP session, retries, error mapping
│   │   ├── management/commands/
│   │   │   └── analyze_trip.py      run an analysis from the command line
│   │   └── tests/                   pytest suite with recorded provider responses
│   ├── requirements.txt
│   └── requirements-dev.txt
├── frontend/                        React app
│   ├── index.html
│   ├── vite.config.ts               dev server, /api proxy, test setup
│   └── src/
│       ├── App.tsx                  page layout: panel + map
│       ├── layout/                  AppShell (desktop split) and TripSheet (mobile bottom sheet)
│       ├── features/
│       │   ├── planner/             trip form, place autocomplete, load field, errors
│       │   ├── results/             recommendation, route cards, risk ribbon, checkpoint list, rules dialog
│       │   ├── map/                 MapLibre stage, route layers, labels, popups, markers, legend, map styles
│       │   └── forecast/            heatmap rasteriser, colour ramps, 0-48 h timeline
│       ├── store/                   Zustand stores: trip state, display preferences, sheet position
│       ├── lib/                     API client, formatting, risk palette and ranking key
│       ├── components/ui/           buttons, fields, dialog, badges, switches
│       ├── types/api.ts             request and response types, field for field with the API
│       └── mocks/                   recorded sample responses for running the UI without a backend
├── Dockerfile                       one image: builds the React app, serves it with the API
├── render.yaml                      Render blueprint
├── Makefile                         install, run, test, lint, build shortcuts
└── .env.example                     every setting, all optional for local use
```

## Risk rules

Each checkpoint gets a level for wind, rain and snow:

| Level | Wind (sustained) | Rain | Snow |
|---|---|---|---|
| Low | under 25 mph | under 0.10 in/hr | under 0.5 in/hr |
| Moderate | 25-34 mph | 0.10-0.25 | 0.5-1.0 |
| High | 35-44 mph | 0.25-0.50 | 1.0-2.0 |
| Severe | 45-54 mph | 0.50-1.00 | 2.0-3.0 |
| No Travel | 55 mph or more | over 1.00 | over 3.0 |

Load rules raise the **wind** level:

- 55 mph or more: **No Travel** for any load
- 45-54 mph **and** load over 30,000 lb: **No Travel**
- 35-44 mph **and** load over 40,000 lb: **Severe**

The checkpoint's risk is the **worst** of wind (after the load rules), rain and snow.

Band edges: the lower bound is inclusive, so 25.0 mph is Moderate and 0.25 in/hr is High. Rain of exactly 1.00 in/hr is Severe because No Travel starts above 1.00. Loads of exactly 30,000 or 40,000 lb don't trigger the load rules, which say "over".

## Route recommendation

Routes are sorted on this key, smallest first:

| # | Criterion | Note |
|---|---|---|
| 0 | No Travel miles | No Travel is worse than Severe, so it is compared first |
| 1 | Severe miles | Assignment rule 1 |
| 2 | High miles | Assignment rule 2 |
| 3 | Average risk (0 to 4, weighted by distance) | Assignment rule 3 |
| 4 | Travel time, including rest | Assignment rule 4 |
| 5 | Provider order | Fixed tie-break |

Miles are rounded to 0.1 mi and averages to 0.01 before comparing, so floating-point noise can't flip a ranking. Each mile of road belongs to its nearest checkpoint (halfway to each neighbour), so the miles across all levels add up to the route distance.

## API reference

All endpoints are under `/api/` and return JSON.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health/` | Health check for the host platform |
| GET | `/api/geocode/?q=<text>&limit=5` | Place suggestions for autocomplete |
| POST | `/api/analyze/` | Routes, checkpoints, risk and the recommendation |
| POST | `/api/heatmap/` | Corridor weather grid for the 0-48 h slider |

### POST /api/analyze/

```json
{
  "origin":      { "label": "Denver, CO", "lat": 39.7392, "lng": -104.9903 },
  "destination": { "label": "Salt Lake City, UT" },
  "departure_time": "2026-12-09T15:00:00-07:00",
  "load_lb": 38000,
  "sample_interval_mi": 25,
  "apply_hos": true,
  "scenario": "live"
}
```

| Field | Rules |
|---|---|
| `origin`, `destination` | `label` is required. With both `lat` and `lng` the label is not geocoded again |
| `departure_time` | ISO 8601 with an offset or `Z`. From 2 hours ago up to 7 days ahead |
| `load_lb` | 1 to 200,000 |
| `sample_interval_mi` | 10, 25 or 50 |
| `apply_hos` | Optional, default `true` |
| `scenario` | Optional. `"live"` (default) or `"storm_demo"` for the simulated storm |

The response holds `trip` (resolved places and settings), `routes` (each with `geometry`, `distance_mi`, `drive_duration_min`, `total_duration_min`, `departure_time`, `arrival_time`, `rest_stops`, `checkpoints` and `risk_summary`), `recommendation` (`route_id`, `ranking`, `headline`, `reasons`) and `warnings`. Each checkpoint has `mile`, `lat`, `lng`, `eta`, `forecast_time`, `weather` (wind, gusts, rain, snow, temperature) and `risk` (level per factor, the load rule that fired, and the reasons).

### POST /api/heatmap/

Takes the displayed route polylines, the departure time, the load and the scenario. Returns `hour_count` (49), hourly `times`, the `grid` definition, the corridor `cells`, and per cell and hour: `score` (0 to 4, its whole number equals the risk level), `wind_mph`, `rain_in_hr` and `snow_in_hr`.

### Errors

Every error has the same shape:

```json
{ "error": { "code": "geocode_not_found", "message": "Couldn't find “Atlantis”. Try a city and state.", "fields": null } }
```

| HTTP | `code` | When |
|---|---|---|
| 400 | `validation_error` | Bad request. `fields` maps each field to its messages |
| 422 | `geocode_not_found` | A place can't be found |
| 422 | `same_location` | Origin and destination are less than a mile apart |
| 422 | `no_route` | No drivable route exists |
| 429 | `rate_limited` | Per-client limit hit. `Retry-After` is set |
| 502 | `routing_unavailable`, `weather_unavailable`, `geocoding_unavailable` | A provider failed, timed out or ran out of quota |
| 404, 405, 500 | `not_found`, `method_not_allowed`, `internal_error` | Unknown path, wrong method, unexpected error (never a stack trace) |

## Assumptions and design decisions

- **Wind** is the sustained 10 m wind speed. Gusts are shown but not classified, because the table's thresholds read as sustained speeds. **Rain** is Open-Meteo `rain + showers`. **Snow** is `snowfall` in inches per hour.
- **Risk is classified on the values shown** (wind to 1 decimal, rain and snow to 2), so the level always matches the numbers on screen.
- **Hours of service** follow the FMCSA property-carrier rules for the 30-minute break and the 10-hour rest. The 14-hour window and the 70-hour cycle are not modelled. You can switch rest breaks off in the form.
- **Three routes.** OSRM often returns only 1 or 2 alternatives. The API then asks for routes through via points offset from the direct line, and falls back to combining legs of existing routes. A candidate is kept only if it is a real road route, at most 35% slower than the fastest, less than 80% shared with any other route, and free of U-turn spurs. The app never invents geometry.
- **Simulated storm.** On a calm day every route is Low and the answer is simply the fastest route. The storm switch places a labelled synthetic storm on the fastest route at the moment the truck would reach it, so you can watch the rules, the ranking and the heatmap react. It is off by default and marked in the UI and in the API response.

## Run locally

Requirements: Python 3.10+ and Node 20+ (22 recommended).

```bash
# 1. Backend on http://localhost:8000
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
python manage.py runserver 8000

# 2. Frontend on http://localhost:5173 (second terminal)
cd frontend
npm ci
npm run dev
```

The Vite dev server proxies `/api` to Django, so no CORS or env setup is needed. If Django runs on another port, start Vite with `API_PROXY_TARGET=http://127.0.0.1:<port> npm run dev`. Copy `.env.example` to `.env` only to override something. `make install`, `make backend` and `make frontend` do the same.

**No backend?** Open `http://localhost:5173/?mock=1` to run the UI on recorded sample data (Denver to Salt Lake City with the simulated storm).

Try the API:

```bash
curl -s localhost:8000/api/health/
curl -s -X POST localhost:8000/api/analyze/ -H 'Content-Type: application/json' -d '{
  "origin": {"label": "Denver, CO"},
  "destination": {"label": "Salt Lake City, UT"},
  "departure_time": "'"$(date -u +%Y-%m-%dT%H:00:00Z)"'",
  "load_lb": 38000, "sample_interval_mi": 25, "apply_hos": true, "scenario": "live"
}' | python3 -m json.tool | head -60

# The same analysis from the command line:
cd backend && python manage.py analyze_trip "Denver, CO" "Salt Lake City, UT" --interval 25 --load 38000
```

## Tests

```bash
cd backend && pytest                            # backend suite
cd frontend && npm run typecheck && npm test    # frontend suite
make lint                                       # ruff (check + format) and oxlint
```

- **Backend:** every risk-table edge (just below, at and just above) and every load-rule boundary, rest scheduling, checkpoint placement and ETAs, mileage attribution, each step of the ranking, the provider clients against recorded responses, every validation rule and error code, and the exact shape of the analyze and heatmap responses.
- **Frontend:** form validation and the exact request it sends, autocomplete keyboard behaviour, the risk ribbon, colour ramps at each threshold, heatmap interpolation, the bottom sheet, themes and map styles.
- **Live-network tests** are opt-in: `RUN_LIVE=1 pytest -m live`.

## Deploy

One Docker image serves both the API (`/api/`) and the built React app (`/`).

```bash
docker build -t weather-aware-truck-routing .
docker run --rm -p 8000:8000 -e DJANGO_SECRET_KEY=change-me weather-aware-truck-routing
```

- **Render:** the repo includes `render.yaml`. In Render choose New, then Blueprint, and select this repo. The free plan sleeps when idle, so the first request takes about a minute.
- **Railway or Fly.io:** deploy the Dockerfile as it is and set `DJANGO_SECRET_KEY` and `DJANGO_ALLOWED_HOSTS`.
- **Separate frontend** (Vercel or Netlify): build the frontend with `VITE_API_URL=https://<api-host>` and add the frontend's origin to `CORS_ALLOWED_ORIGINS` on the API.

## Limitations

- The public OSRM server uses a car profile. Truck restrictions (low bridges, hazmat, weight limits) aren't modelled. Truck speed is approximated with the 65 mph cap.
- Forecast accuracy drops after about 48 hours. The app warns when departure is that far out.
- Open-Meteo's free tier allows 600 calls a minute, 5,000 an hour and 10,000 a day per IP, and each location counts as one call. A heatmap uses a few hundred. Results are cached (weather 30 minutes, routes 6 hours, geocoding 24 hours) and each client is rate limited. When the quota runs out the app says which limit was hit and when it resets.
- Caches are kept in memory per process, so the server runs one worker with 8 threads. A multi-instance deploy would use Redis.
