"""Root URL configuration.

``/api/`` is the JSON API. In the single-container deploy the built React app
lives in ``FRONTEND_DIST_DIR``: WhiteNoise serves its assets and every other
non-API path falls back to ``index.html`` so client-side routing works.
"""

from django.conf import settings
from django.http import FileResponse, Http404
from django.urls import include, path, re_path


def spa_index(request):
    index = settings.FRONTEND_DIST_DIR / "index.html"
    if not index.is_file():
        raise Http404("Frontend build not found. Run the Vite dev server instead.")
    return FileResponse(index.open("rb"), content_type="text/html")


urlpatterns = [
    path("api/", include("trips.api.urls")),
    re_path(r"^(?!api/|static/).*$", spa_index),
]
