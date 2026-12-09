"""Run a full trip analysis from the command line and write exactly the API's JSON.

    python manage.py analyze_trip "Denver, CO" "Salt Lake City, UT" --interval 25 --load 38000 \\
        [--departure 2026-12-09T15:00:00-07:00] [--no-hos] [--scenario storm_demo [--storms 2]] \\
        [--out analyze.json] [--heatmap-out heatmap.json]

Input goes through the same request serializers as ``POST /api/analyze/`` and
``POST /api/heatmap/`` (same validation), and output through the same response functions,
so the files are byte-for-byte what the frontend would receive (used to refresh fixtures).
"""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError, CommandParser

from trips.api.errors import flatten_errors
from trips.api.serializers import (
    AnalyzeRequestSerializer,
    HeatmapRequestSerializer,
    analyze_json,
    heatmap_json,
    iso_utc,
)
from trips.services.analyze import analyze_trip
from trips.services.errors import ServiceError
from trips.services.heatmap import build_heatmap


class Command(BaseCommand):
    help = (
        "Analyze a truck trip (routes, weather, risk, recommendation) and print/write the API JSON."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("origin", help='Origin, e.g. "Denver, CO"')
        parser.add_argument("destination", help='Destination, e.g. "Salt Lake City, UT"')
        parser.add_argument(
            "--interval",
            type=int,
            default=25,
            choices=(10, 25, 50),
            help="Checkpoint spacing in miles",
        )
        parser.add_argument("--load", type=float, default=38000, help="Load weight in lb")
        parser.add_argument("--departure", help="ISO-8601 departure with offset (default: now)")
        parser.add_argument("--no-hos", action="store_true", help="Ignore hours-of-service rests")
        parser.add_argument("--scenario", choices=("live", "storm_demo"), default="live")
        parser.add_argument(
            "--storms", type=int, default=1, choices=(1, 2, 3), help="Simulated storms (storm_demo)"
        )
        parser.add_argument("--out", type=Path, help="Write the /api/analyze/ JSON here")
        parser.add_argument(
            "--heatmap-out", type=Path, help="Also build /api/heatmap/ JSON and write it here"
        )

    def handle(self, *args, **opts) -> None:
        payload = {
            "origin": {"label": opts["origin"], "lat": None, "lng": None},
            "destination": {"label": opts["destination"], "lat": None, "lng": None},
            "departure_time": opts["departure"] or iso_utc(datetime.now(timezone.utc)),
            "load_lb": opts["load"],
            "sample_interval_mi": opts["interval"],
            "apply_hos": not opts["no_hos"],
            "scenario": opts["scenario"],
            "storm_count": opts["storms"],
        }
        request = AnalyzeRequestSerializer(data=payload)
        if not request.is_valid():
            raise CommandError(f"Invalid input: {json.dumps(flatten_errors(request.errors))}")

        started = time.perf_counter()
        try:
            result = analyze_trip(request.to_trip_request())
        except ServiceError as exc:
            raise CommandError(f"{exc.code}: {exc.message}") from exc
        body = analyze_json(result)
        analyze_s = time.perf_counter() - started
        self._print_summary(body, analyze_s)
        self._write(opts["out"], body)

        if opts["heatmap_out"]:
            heatmap_request = HeatmapRequestSerializer(
                data={
                    "routes": [r["geometry"]["coordinates"] for r in body["routes"]],
                    "departure_time": body["trip"]["departure_time"],
                    "load_lb": body["trip"]["load_lb"],
                    "storms": body["storms"],
                }
            )
            if not heatmap_request.is_valid():
                errors = json.dumps(flatten_errors(heatmap_request.errors))
                raise CommandError(f"Invalid heatmap input: {errors}")
            data = heatmap_request.validated_data
            started = time.perf_counter()
            try:
                heatmap = build_heatmap(
                    data["routes"],
                    data["departure_time"],
                    float(data["load_lb"]),
                    heatmap_request.storm_objects(),
                )
            except ServiceError as exc:
                raise CommandError(f"{exc.code}: {exc.message}") from exc
            heatmap_body = heatmap_json(heatmap)
            self.stdout.write(
                f"Heatmap: {len(heatmap_body['cells'])} cells × {heatmap_body['hour_count']} h "
                f"({heatmap_body['grid']['cell_lat_deg']}° cells) in {time.perf_counter() - started:.1f} s"
            )
            self._write(opts["heatmap_out"], heatmap_body)

        if not opts["out"] and not opts["heatmap_out"]:
            self.stdout.write(json.dumps(body, indent=2, ensure_ascii=False))

    def _print_summary(self, body: dict, seconds: float) -> None:
        trip = body["trip"]
        self.stdout.write(
            f"{trip['origin']['label']} → {trip['destination']['label']}  "
            f"(departs {trip['departure_time']}, {trip['load_lb']} lb, "
            f"every {trip['sample_interval_mi']} mi, scenario {trip['scenario']}) — {seconds:.1f} s"
        )
        for route in body["routes"]:
            miles = route["risk_summary"]["miles_by_level"]
            self.stdout.write(
                f"  {'★' if route['is_recommended'] else ' '} {route['name']} #{route['rank']} "
                f"via {route['via'] or '—'}: {route['distance_mi']} mi, "
                f"{route['total_duration_min'] / 60:.1f} h ({route['source']}), "
                f"{len(route['checkpoints'])} checkpoints, no-travel {miles['no_travel']} / "
                f"severe {miles['severe']} / high {miles['high']} mi, "
                f"avg risk {route['risk_summary']['average_risk']}"
            )
        self.stdout.write(f"  Recommendation: {body['recommendation']['headline']}")
        for warning in body["warnings"]:
            self.stdout.write(self.style.WARNING(f"  ! {warning}"))

    def _write(self, path: Path | None, body: dict) -> None:
        if path is None:
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.stdout.write(self.style.SUCCESS(f"Wrote {path}"))
