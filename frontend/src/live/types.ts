import type { FindingVerification, OverallVerification } from '../components/Verification'
import { originHeaders } from '../api'
// Pipeline B (live investigation) API types. Mirrors backend/app/live_pipeline.py.

export type LiveStatus =
  | 'ENHANCEMENT_DETECTED'
  | 'MODEL_ANOMALY_NO_ENHANCEMENT'
  | 'NO_ENHANCEMENT_DETECTED'
  | 'INSUFFICIENT_EVIDENCE'
  | 'LIVE_DATA_UNAVAILABLE'

export type Freshness = 'LIVE' | 'RECENT' | 'DELAYED' | 'STALE' | 'HISTORICAL' | 'UNAVAILABLE'

export type GeoPolygon = { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown }

export interface LiveLocationRequest {
  kind: 'state' | 'ga' | 'point' | 'bbox' | 'polygon'
  state?: string
  ga_id?: string
  lat?: number
  lon?: number
  radius_km?: number
  bbox?: [number, number, number, number]
  geojson?: GeoPolygon
  label?: string
}

/** OpenStreetMap place name at a coordinate (reverse geocoding). Levels OSM does not return stay null. */
export interface Place {
  found: boolean
  lat: number
  lon: number
  area?: string | null
  district?: string | null
  state?: string | null
  country?: string | null
  name?: string | null
  display_name?: string | null
  basis?: string
  reason?: string
  retrieved_at?: string
}

export interface LiveLocation {
  kind: string
  label: string
  state: string | null
  note: string | null
  geojson: GeoPolygon
  centroid: { lat: number; lon: number }
  bounds: [number, number, number, number]
  area_km2: number
  place?: Place
}

export interface LiveCell {
  lat: number
  lon: number
  grid_cell: string
  value_ppb: number | null
  score: number | null
  percentile: number | null
  band: string
  flagged: boolean
  seasonal_baseline_ppb: number | null
  n_overpass: number | null
  latest_overpass_utc: string | null
  footprint: number[][]
}

export interface CarbonMapperPlume {
  plume_id: string | null
  lat: number
  lon: number
  observed_at: string | null
  emission_kg_h: number | null
  emission_uncertainty_kg_h: number | null
  sector: string | null
  platform: string | null
  gsd_m: number | null
  distance_km?: number
}

export interface InfraFeature {
  osm_id: string
  kind: string
  name: string | null
  substance: string | null
  lat: number
  lon: number
  distance_km: number
}

/** Measured signal of a finding (backend verification.signal_for), separate from the model flag. */
export type SignalCode = 'ENHANCED' | 'WITHIN_UNCERTAINTY' | 'NOT_ELEVATED' | 'NO_BASELINE'
export interface FindingSignal {
  code: SignalCode
  label: string
  enhanced: boolean
  deviation: number | null
  uncertainty: number | null
  rule: string
}

export interface LiveFinding {
  place?: Place
  signal?: FindingSignal
  finding_type?: 'ENHANCEMENT' | 'MODEL_ANOMALY'
  verification?: FindingVerification
  /** Four-state methane screening outcome (backend verification.screening_outcome, screening-v1) */
  screening?: {
    code: 'INDEPENDENTLY_CORROBORATED_PLUME' | 'POTENTIAL_PLUME' | 'ATMOSPHERIC_ANOMALY' | 'INSUFFICIENT_EVIDENCE'
    label: string
    meaning: string
    why: string[]
    outside_validated_conditions: string[]
    never: string
    rules_version: string
  }
  baseline_years?: number | null
  ref: string
  grid_cell: string
  lat: number
  lon: number
  footprint: number[][]
  severity: 'critical' | 'high' | 'moderate' | 'low'
  evidence_quality: 'Strong' | 'Moderate' | 'Limited'
  evidence_notes: string[]
  observation: {
    classification: Freshness
    provider: string
    dataset: string
    window_start: string
    window_end: string
    first_overpass_utc: string | null
    latest_overpass_utc: string | null
    n_overpass: number | null
    retrieval_at: string
    cache_hit: boolean
    processing_utc?: string | null
    product_id?: string | null
  }
  pollutant?: string
  measured: {
    value?: number | null
    unit?: string
    xch4_30d_median_ppb: number | null
    xch4_latest_overpass_ppb: number | null
    uncertainty_ppb: number | null
    aerosol_optical_depth: number | null
    aerosol_height_m: number | null
  }
  baselines: {
    seasonal_ppb: number | null
    seasonal_kind: string | null
    seasonal_periods: string[]
    seasonal_deviation_ppb: number | null
    recent_prior_windows_mean_ppb: number | null
    india_window_median_ppb: number | null
    spatial_deviation_ppb: number | null
    temporal_z: number | null
  }
  model: {
    name: string
    version: string
    score: number
    percentile: number | null
    band: string
    inputs: Record<string, number | null>
    kind?: 'supervised' | 'unsupervised' | 'baseline'
    algorithm?: string
    status?: string
    predicted_class?: 'METHANE PLUME DETECTED' | 'NO VERIFIED PLUME DETECTED' | 'INSUFFICIENT EVIDENCE'
    /** guard-v1 input validation (backend inference_guard): never positive when inputs are inadequate */
    input_validation?: {
      input_status: 'VALID' | 'INSUFFICIENT EVIDENCE'
      insufficient_reasons: string[]
      physically_invalid: string[]
      outside_validated_conditions: string[]
      validated_conditions: string
    }
    operating_modes?: Record<string, string>
    plume_probability?: number
    threshold?: number
    probability_meaning?: string
    contributions?: { feature: string; value: number | null; contribution_log_odds: number; direction: string }[]
    missing_features?: string[]
    test_metrics?: SupervisedTestMetrics
    supplementary?: { name: string; version: string; score: number; percentile: number; band: string }
  }
  source: {
    kind: 'independent_detection' | 'inferred_region'
    lat: number
    lon: number
    label: string
    basis: string
    plume?: CarbonMapperPlume
  }
  nearby_plumes: CarbonMapperPlume[]
  wind: {
    available: boolean
    kind?: 'modelled'
    source?: string
    valid_time_utc?: string
    speed_ms?: number
    direction_from_deg?: number
    gust_ms?: number | null
    temperature_c?: number | null
    relative_humidity_pct?: number | null
    surface_pressure_hpa?: number | null
    cloud_cover_pct?: number | null
    retrieved_at?: string
  }
  metar: {
    station: string
    station_name: string | null
    distance_km: number
    observed_at_utc: string | null
    wind_direction_deg: number | null
    wind_variable: boolean
    wind_speed_ms: number | null
    temperature_c: number | null
    raw: string | null
    retrieved_at: string
  } | null
  infrastructure: { queried: boolean; available?: boolean; features?: InfraFeature[]; count?: number; error?: string; retrieved_at?: string }
  cams: { record: { period: string; value: number; unit: string } | null; classification: 'HISTORICAL'; note: string }
  visual: { plume: 'ILLUSTRATIVE' | 'NONE'; intensity: number; drift: string; note: string }
  explanation: {
    what_was_observed?: string
    why_flagged: string
    where_observed?: string
    possible_source: string
    environmental_conditions?: string
    evidence_quality?: string
    limitations?: string
    technical?: Record<string, unknown>
    what_it_means?: string
    environmental_context?: string
    scientific_limitation?: string
  }
}

export interface LiveStep {
  step: string
  status: 'ok' | 'failed' | 'no_data'
  detail: string
  duration_ms: number
}

/** Plumes photographed by high-resolution satellites inside the investigated area (backend plume_catalogue.py). */
export interface DetectedPlumeSite {
  lat: number
  lon: number
  place: string
  source_type: string
  times_seen: number
  first_seen: string
  last_seen: string
  largest_emission_kg_h: number | null
  sentence: string
  instruments: string[]
  plumes: { id: string; date: string; lat: number; lon: number; instrument: string | null; emission_kg_h: number | null; emission_text: string; source_type: string }[]
}

export interface DetectedPlumes {
  rules_version?: string
  area?: string
  period?: { start: string; end: string; days: number }
  headline?: string
  points?: string[]
  absence_note?: string
  how_to_read?: string
  counts?: { plumes: number; sites: number; sites_seen_more_than_once: number }
  sites?: DetectedPlumeSite[]
  coverage?: { emit: { known: boolean; fraction?: number; scenes?: number; reason?: string } }
  catalogue_latest?: string | null
  sources?: string[]
  computed_on_read?: boolean
  error?: string
}

export interface LiveResult {
  detected_plumes?: DetectedPlumes
  id: string
  created_at: string
  parent_id: string | null
  pipeline: 'B_LIVE'
  verification?: OverallVerification
  freshness_now?: { state: string; age_days: number | null; rule: { product: string; live_days: number; recent_days: number; delayed_days: number } }
  processor_version?: string | null
  pollutant?: string
  unit?: string
  status: LiveStatus
  status_as_stored?: LiveStatus
  classification?: { status: LiveStatus; label: string; enhanced_findings: number; model_only_findings: number; rule: string; rules_version: string; assessed_on_read?: boolean }
  freshness: Freshness
  headline: string
  location: LiveLocation
  provider: string
  provider_code: string
  dataset: string
  observation_time: string | null
  acquisition_time?: string | null
  processing_time?: string | null
  ee_ingestion_time?: string | null
  product_id?: string | null
  gas?: string
  observation_window_start?: string
  observation_window_end?: string
  retrieval_at: string | null
  cache_hit: boolean
  force_refresh: boolean
  images_in_window?: number
  india_window_median_ppb?: number | null
  spatial_resolution?: string
  coverage?: {
    cells_sampled: number
    cells_with_valid_retrieval: number
    coverage_fraction: number
    latest_overpass_utc: string | null
    observation_age_days: number | null
    live_threshold_days: number
  }
  model?: {
    id: number
    name: string
    version: string
    algorithm: string
    training_period: [string, string]
    applied_without_refit: boolean
    ks_live_vs_training_scores?: number | null
    labels: string
    kind?: 'supervised' | 'unsupervised' | 'baseline'
    role?: string
    status?: string
    threshold?: number
    test_metrics?: SupervisedTestMetrics
    meets_promotion_criteria?: boolean
    top_features?: string[]
  }
  supplementary_model?: { id: number; name: string; version: string; algorithm: string }
  summary: {
    methane_ppb?: number | null
    baseline_ppb?: number | null
    baseline_kind?: string | null
    deviation_ppb?: number | null
    model_score?: number | null
    model_percentile?: number | null
    plume_probability?: number | null
    predicted_class?: string | null
    model_kind?: 'supervised' | 'unsupervised' | 'baseline'
    value?: number | null
    unit?: string
    baseline_value?: number | null
    seasonal_z?: number | null
    evidence_quality?: string
    cells_scored?: number
    cells_flagged?: number
  }
  cells: LiveCell[]
  findings: LiveFinding[]
  evidence: {
    carbon_mapper?: { available: boolean; error: string | null; retrieved_at: string | null; plumes_in_search: number; latest_plume_in_search: string | null; classification: string }
    nasa_emit?: { available: boolean; error: string | null; retrieved_at: string | null; granules_last_2_years: number | null; latest_granule: string | null; classification: string; in_observation_window: boolean }
  }
  missing: string[]
  steps: LiveStep[]
  explanation: Record<string, string>
  unavailable_reason?: string
  insufficient_reason?: string
  latest_known?: { latest_live_observation_on_record: string | null; latest_historical_archive_observation: string | null; note: string }
  duration_ms: number
  provider_requests?: { provider_code: string; requested_at: string; status: string; duration_ms: number; original_retrieval_at: string | null; message: string | null }[]
  stored_observations?: number
}

export interface LiveListItem {
  id: string
  created_at: string
  parent_id: string | null
  status: LiveStatus
  freshness: Freshness
  aoi_label: string
  observation_time: string | null
  retrieval_at: string | null
  cache_hit: number
  methane_ppb: number | null
  deviation_ppb: number | null
  evidence_quality: string | null
  pollutant?: string
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch('/api' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...originHeaders() },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const data = await res.json()
      if (data?.detail) message = String(data.detail)
    } catch {
      /* ignore */
    }
    throw new Error(message)
  }
  return res.json() as Promise<T>
}

export function fmtUtc(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

export function ageText(value: string | null | undefined): string {
  if (!value) return ''
  const ms = Date.now() - new Date(value).getTime()
  if (!Number.isFinite(ms)) return ''
  const h = ms / 3_600_000
  if (h < 1) return `${Math.max(1, Math.round(ms / 60000))} min ago`
  if (h < 48) return `${h.toFixed(1)} h ago`
  return `${(h / 24).toFixed(1)} days ago`
}

export function compass(deg: number | null | undefined): string {
  if (deg == null) return '?'
  const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
  return names[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]
}

// Concentration ramp (ppb) — dark blue → cyan → green → yellow → red, like the reference legends.
export const RAMP = ['#0b1d8f', '#1f6bff', '#18c8e8', '#28d27a', '#c8e83a', '#ffb020', '#ff4d1f', '#c2002a']

export function rampColor(t: number): string {
  const x = Math.min(1, Math.max(0, t)) * (RAMP.length - 1)
  const i = Math.floor(x)
  const f = x - i
  const a = hex(RAMP[i])
  const b = hex(RAMP[Math.min(RAMP.length - 1, i + 1)])
  const mix = a.map((v, k) => Math.round(v + (b[k] - v) * f))
  return `rgb(${mix[0]},${mix[1]},${mix[2]})`
}

function hex(h: string): number[] {
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
}

export interface SupervisedTestMetrics {
  accuracy?: number
  precision?: number
  recall?: number
  f1?: number
  roc_auc?: number
  average_precision?: number
  prevalence?: number
}
