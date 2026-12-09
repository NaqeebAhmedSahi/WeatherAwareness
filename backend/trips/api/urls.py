from django.urls import path, re_path

from . import views

urlpatterns = [
    path("health/", views.HealthView.as_view(), name="health"),
    path("geocode/", views.GeocodeView.as_view(), name="geocode"),
    path("analyze/", views.AnalyzeView.as_view(), name="analyze"),
    path("heatmap/", views.HeatmapView.as_view(), name="heatmap"),
    re_path(r"^.*$", views.ApiNotFoundView.as_view(), name="api-not-found"),
]
