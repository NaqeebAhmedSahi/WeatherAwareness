/**
 * Wire types for the Django API. Mirrors the API reference in README.md field-for-field —
 * change the API first, then this file and backend/trips/api/serializers.py.
 * All timestamps are ISO-8601 UTC strings ("…Z"); coordinates arrays are [lng, lat].
 */

export type RiskLevel = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel';
export type RiskScore = 0 | 1 | 2 | 3 | 4;
export type LoadRule =
  | 'wind_55_plus_any_load'
  | 'wind_45_54_over_30k_no_travel'
  | 'wind_35_44_over_40k_severe';
export type ScenarioName = 'live' | 'storm_demo';
export type RouteSource = 'osrm_alternative' | 'osrm_via' | 'osrm_combined';
export type RestKind = 'break_30m' | 'rest_10h';
export type SampleInterval = 10 | 25 | 50;
export type LngLat = [number, number];
/** Id from GET /api/weather/providers/, e.g. "auto", "open-meteo", "weatherapi". */
export type WeatherProviderId = string;

export interface Place {
  label: string;
  lat: number;
  lng: number;
}

/** Place as sent in a request — coordinates optional (backend geocodes the label). */
export interface PlaceQuery {
  label: string;
  lat: number | null;
  lng: number | null;
}

export interface AnalyzeRequest {
  origin: PlaceQuery;
  destination: PlaceQuery;
  departure_time: string;
  load_lb: number;
  sample_interval_mi: SampleInterval;
  apply_hos: boolean;
  scenario: ScenarioName;
  /** Simulated storms (1 to 3, default 1) when `scenario` is "storm_demo": one per route, fastest first. */
  storm_count?: number;
  /** The clock the simulated storms are timed for, as echoed in `trip.storm_timed_for`. Sent back
   * on a re-run so the storms stay where they were. Omit for a new trip (storms timed for now). */
  storm_timed_for?: string | null;
  /** Weather source to use (default "auto"). A user's API key goes in the X-Weather-Api-Key header. */
  weather_provider?: WeatherProviderId;
}

export interface Weather {
  wind_mph: number;
  gust_mph: number | null;
  rain_in_hr: number;
  snow_in_hr: number;
  temperature_f: number | null;
  weather_code: number | null;
  summary: string;
}

export interface RiskAssessment {
  level: RiskLevel;
  score: RiskScore;
  wind_level: RiskLevel;
  rain_level: RiskLevel;
  snow_level: RiskLevel;
  wind_level_with_load: RiskLevel;
  load_rule: LoadRule | null;
  drivers: string[];
}

export interface Checkpoint {
  index: number;
  mile: number;
  lat: number;
  lng: number;
  eta: string;
  forecast_time: string;
  segment_start_mi: number;
  segment_end_mi: number;
  weather: Weather;
  risk: RiskAssessment;
}

export interface RiskSummary {
  miles_by_level: Record<RiskLevel, number>;
  average_risk: number;
  max_level: RiskLevel;
  checkpoint_count: number;
  has_no_travel: boolean;
}

export interface RestStop {
  kind: RestKind;
  mile: number;
  lat: number;
  lng: number;
  start_time: string;
  end_time: string;
}

export interface LineStringGeometry {
  type: 'LineString';
  coordinates: LngLat[];
}

export interface Route {
  id: string;
  name: string;
  via: string;
  is_recommended: boolean;
  rank: number;
  distance_mi: number;
  drive_duration_min: number;
  total_duration_min: number;
  departure_time: string;
  arrival_time: string;
  geometry: LineStringGeometry;
  checkpoints: Checkpoint[];
  risk_summary: RiskSummary;
  rest_stops: RestStop[];
  source: RouteSource;
}

export interface Recommendation {
  route_id: string;
  ranking: string[];
  headline: string;
  reasons: string[];
  all_routes_no_travel: boolean;
  criteria: string[];
}

export interface StormScenario {
  type: 'storm_demo';
  center: LngLat;
  peak_time: string;
  radius_mi: number;
  speed_mph: number;
  bearing_deg: number;
  time_sigma_h: number;
  description: string;
  /** Route the storm was placed on, and how far along it its centre sits (older servers: absent). */
  route_id?: string | null;
  route_mile?: number | null;
}

export interface TripEcho {
  origin: Place;
  destination: Place;
  departure_time: string;
  load_lb: number;
  sample_interval_mi: SampleInterval;
  apply_hos: boolean;
  scenario: ScenarioName;
  storm_count?: number;
  /** The weather source that was asked for (`sources.weather` names the one(s) that answered). */
  weather_provider: WeatherProviderId;
  /** The clock the simulated storms are timed for (null without the storm demo, older servers: absent). */
  storm_timed_for?: string | null;
}

/** A later departure at which one route avoids Severe and No Travel weather. Only sent when every
 * route crosses Severe or No Travel weather at the chosen departure. */
export interface DepartureSuggestion {
  /** null: no departure within `searched_hours` clears any route. */
  departure_time: string | null;
  /** Minutes after the chosen departure. */
  wait_min: number | null;
  route_id: string | null;
  /** High-risk miles left on that route. */
  high_miles: number | null;
  searched_hours: number;
}

export interface AnalyzeResponse {
  trip: TripEcho;
  routes: Route[];
  recommendation: Recommendation;
  /** null when a route is clear of Severe weather (older servers: absent). */
  departure_suggestion?: DepartureSuggestion | null;
  warnings: string[];
  /** [minLng, minLat, maxLng, maxLat] */
  bounds: [number, number, number, number];
  /** The first simulated storm (on the fastest route), or null. */
  scenario: StormScenario | null;
  /** Every simulated storm, first = `scenario` (older servers: absent, use `stormsOf`). */
  storms?: StormScenario[];
  sources: { routing: string; geocoding: string; weather: string };
  generated_at: string;
}

export interface GeocodeResponse {
  results: Place[];
}

export interface HeatmapRequest {
  routes: LngLat[][];
  departure_time: string;
  load_lb: number;
  /** Every simulated storm to overlay (empty: live forecast only). */
  storms: StormScenario[];
  weather_provider?: WeatherProviderId;
}

export interface HeatmapGrid {
  min_lng: number;
  min_lat: number;
  cell_lat_deg: number;
  cell_lng_deg: number;
  rows: number;
  cols: number;
}

export interface HeatmapResponse {
  start_time: string;
  hour_count: number;
  times: string[];
  grid: HeatmapGrid;
  /** [row, col] of each corridor cell */
  cells: [number, number][];
  /** [cell][hour] */
  score: number[][];
  wind_mph: number[][];
  rain_in_hr: number[][];
  snow_in_hr: number[][];
}

export interface WeatherProvider {
  id: WeatherProviderId;
  label: string;
  needs_key: boolean;
  /** The server has its own key for this provider, so the user doesn't need one. */
  server_key: boolean;
  /** Where to sign up for a key (keyless providers may send an empty value). */
  key_url: string | null;
  note: string;
}

export interface WeatherProvidersResponse {
  default: WeatherProviderId;
  providers: WeatherProvider[];
}

/** Body of POST /api/weather/test/ (the key travels in the X-Weather-Api-Key header). */
export interface WeatherTestRequest {
  weather_provider: WeatherProviderId;
}

export interface WeatherTestResponse {
  ok: true;
  /** Label of the provider that answered. */
  provider: string;
  sample: {
    time: string;
    wind_mph: number;
    temperature_f: number | null;
    summary: string;
  };
}

export type ApiErrorCode =
  | 'validation_error'
  | 'geocode_not_found'
  | 'same_location'
  | 'no_route'
  | 'routing_unavailable'
  | 'weather_unavailable'
  | 'geocoding_unavailable'
  | 'internal_error'
  | 'rate_limited'
  | 'not_found'
  | 'method_not_allowed'
  | 'network_error'
  | 'aborted';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    fields: Record<string, string[]> | null;
  };
}
