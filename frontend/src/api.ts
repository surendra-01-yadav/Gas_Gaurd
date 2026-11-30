import { useEffect, useState } from 'react'

const BASE = '/api'

/** Automated QA runs set localStorage.gasguard_origin = 'qa' so the records they create can be filtered out. */
export function originHeaders(): Record<string, string> {
  try {
    return localStorage.getItem('gasguard_origin') === 'qa' ? { 'X-GasGuard-Origin': 'qa' } : {}
  } catch {
    return {}
  }
}

export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(BASE + path, { signal, headers: originHeaders() })
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const body = await res.json()
      if (body?.detail) message = String(body.detail)
    } catch {
      /* ignore */
    }
    throw new Error(message)
  }
  return res.json() as Promise<T>
}

export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(Boolean(path))
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (!path) {
      setData(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    api<T>(path, controller.signal)
      .then((d) => setData(d))
      .catch((e: unknown) => {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [path, nonce])

  return { data, loading, error, reload: () => setNonce((n) => n + 1) }
}

export function debounce<T extends (...args: never[]) => void>(fn: T, wait = 250) {
  let t: ReturnType<typeof setTimeout> | undefined
  return (...args: Parameters<T>) => {
    if (t) clearTimeout(t)
    t = setTimeout(() => fn(...args), wait)
  }
}

export interface Meta {
  latest_period: string
  latest_label: string
  previous_period: string
  periods: { period: string; label: string }[]
  counts: {
    cgd_records: number
    gas: number
    pipelines: number
    documents: number
    states_with_cgd: number
  }
  freshness: {
    reporting_period_end: string
    days_since_period_end: number
    documents_retrieved: string[]
    state: string
    note: string
  }
  documents: {
    id: number
    doc_type: string
    title: string
    publisher: string
    url: string
    period: string | null
    as_on: string | null
    retrieved_at: string
    extraction_status: string
    validation_status: string
  }[]
  disclaimers: string[]
}

export interface OverviewCard {
  metric: string
  label: string
  unit: string
  format: string
  value: number
  mom: number | null
  yoy: number | null
  prorata_target: number | null
}

export interface Overview {
  latest_period: string
  latest_label: string
  cards: OverviewCard[]
  ngpl: {
    authorised_km: number
    operational_km: number
    register_authorised_km: number
    register_operating_km: number
    tiein_km: number
    dedicated_km: number
    uc_total_km: number
    network_total_km: number
    as_on: string
    gap_km: number
  }
  series: { period: string; png: number; cng: number; inch_km: number }[]
  top_states: { state: string; png: number; cng: number; inch_km: number; ga_count: number }[]
  entities: {
    entity: string
    ga_count: number
    png: number
    cng: number
    inch_km: number
    share_pct: number
  }[]
  validation: {
    counts: { status: string; n: number }[]
    discrepancies: {
      check_id: string
      label: string
      value_a: number | null
      value_b: number | null
      difference: number | null
      unit: string | null
      status: string
      detail: string
    }[]
  }
}

export interface StateRow {
  state: string
  cgd: { ga_count: number; ga_count_touching: number; png: number; cng: number; inch_km: number }
  ngpl: {
    pipeline_count: number
    authorised_km_touching: number
    operating_km_touching: number
    note: string
  }
  has_cgd: boolean
  has_ngpl: boolean
}

export interface StatesResponse {
  period: string
  period_label: string
  states: StateRow[]
}

export interface StateDetail {
  state: string
  period: string
  period_label: string
  totals: { ga_count: number; png: number; cng: number; inch_km: number; primary_ga_count: number }
  gas: {
    ga_id: string
    name: string
    entity: string
    status?: string
    states: string[]
    primary: boolean
    png_achieved: number
    cng_achieved: number
    inchkm_achieved: number
    png_prorata: number | null
    cng_prorata: number | null
    inchkm_prorata: number | null
  }[]
  pipelines: {
    section: string
    sno: number
    name: string
    entity: string | null
    authorised_length_km: number | null
    operating_length_km: number | null
    under_construction_length_km: number | null
    capacity_utilisation_pct: number | null
    states: string[]
  }[]
  series: { period: string; png: number; cng: number; inch_km: number }[]
  note: string
}

export interface CgdRow {
  ga_id: string
  name: string
  entity: string
  states: string[]
  primary_state: string | null
  authorised_on: string | null
  png_achieved: number | null
  png_prorata: number | null
  cng_achieved: number | null
  cng_prorata: number | null
  inchkm_achieved: number | null
  inchkm_prorata: number | null
  page: number
  png_pct: number | null
  cng_pct: number | null
  inchkm_pct: number | null
}

export interface CgdResponse {
  period: string
  period_label: string
  total: number
  rows: CgdRow[]
  facets: { states: string[]; entities: string[]; periods: string[] }
  attribution_note: string
}

export interface GaHistoryRow {
  period: string
  period_label: string
  png_target: number | null
  png_prorata: number | null
  png_achieved: number | null
  cng_target: number | null
  cng_prorata: number | null
  cng_achieved: number | null
  inchkm_target: number | null
  inchkm_prorata: number | null
  inchkm_achieved: number | null
  page: number
  source_document_id: number
}

export interface GaDetail {
  ga: {
    ga_id: string
    name: string
    entity: string
    states: string[]
    primary_state: string | null
    authorised_on: string | null
    new_start_date: string | null
    first_period: string
    last_period: string
    page: number
  }
  history: GaHistoryRow[]
  sources: { id: number; title: string; url: string; period: string; retrieved_at: string }[]
}

export interface PipelineRow {
  period: string
  section: string
  sno: number
  name: string
  entity: string | null
  authorisation_date: string | null
  authorised_length_km: number | null
  authorised_capacity_mmscmd: number | null
  design_capacity_mmscmd: number | null
  monthly_gas_supplied_mmscmd: number | null
  capacity_utilisation_pct: number | null
  operating_length_km: number | null
  under_construction_length_km: number | null
  lowered_length_km: number | null
  welded_length_km: number | null
  hydrotested_length_km: number | null
  target_completion: string | null
  states_raw: string
  states: string[]
  merge_note: string | null
  source_document_id: number
  page: number
}

export interface PipelineResponse {
  rows: PipelineRow[]
  totals: {
    records: number
    authorised_length_km: number
    operating_length_km: number
    under_construction_length_km: number
  }
  facets: { entities: string[]; sections: string[] }
}

export interface Analytics {
  period: string
  period_label: string
  series: {
    period: string
    period_label: string
    png: number
    cng: number
    inch_km: number
    ga_count: number
    png_added: number | null
    cng_added: number | null
    inch_added: number | null
  }[]
  top_states_png: { state: string; png: number; cng: number; inch_km: number; ga_count: number }[]
  state_growth: { state: string; png: number; png_prior: number; yoy_pct: number; cng: number }[]
  entities: {
    entity: string
    ga_count: number
    png: number
    cng: number
    inch_km: number
    png_pct: number | null
    cng_pct: number | null
    inchkm_pct: number | null
  }[]
  ga_target_scatter: {
    ga_id: string
    name: string
    entity: string
    state: string
    target: number
    achieved: number
    pct: number
  }[]
  ngpl_utilisation: {
    section: string
    sno: number
    name: string
    entity: string | null
    capacity: number
    supplied: number
    utilisation: number
    authorised_length_km: number | null
    operating_length_km: number | null
    states: string[]
  }[]
  ngpl_sections: {
    section: string
    pipelines: number
    authorised_km: number
    operating_km: number
    under_construction_km: number
    authorised_capacity: number
    monthly_supplied: number
  }[]
}

export interface DocumentsResponse {
  documents: {
    id: number
    doc_type: string
    title: string
    publisher: string
    url: string
    period: string | null
    as_on: string | null
    retrieved_at: string
    local_path: string
    page_count: number | null
    extraction_status: string
    validation_status: string
    notes: string | null
    runs: number
  }[]
  runs: { id: number; source_document_id: number; script: string; run_at: string; records: number; status: string; notes: string }[]
  validation: {
    id: number
    check_id: string
    label: string
    value_a: number | null
    value_b: number | null
    difference: number | null
    unit: string | null
    status: string
    detail: string
    source_a: string | null
    source_b: string | null
  }[]
  parse_summary: {
    file: string
    period: string
    records: number
    published: Record<string, number | null>
    sums: Record<string, number>
    errors: string[]
  }[]
  gaps: Record<string, number>
  methodology: string[]
}

export interface MlTrend {
  available: boolean
  reason?: string
  experimental: boolean
  target: string
  unit: string
  disclaimer: string
  training_series: { period: string; label: string; added: number }[]
  forecast: {
    period: string
    label: string
    predicted_added: number
    lower_80: number
    upper_80: number
  }[]
  backtest: {
    slope_connections_per_month: number
    intercept: number
    train_points: number
    holdout_points: number
    holdout_periods: string[]
    mae: number
    rmse: number
    mape_pct: number
    naive_mae: number
    beats_naive: boolean
    residual_sigma: number
  }
  limitations: string[]
}

export interface SearchResponse {
  gas: { ga_id: string; name: string; entity: string; state: string }[]
  pipelines: { section: string; sno: number; name: string; entity: string | null }[]
  states: string[]
  period: string
}

export async function postApi<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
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

// ---------------------------------------------------------------------------
// Investigation layer
// ---------------------------------------------------------------------------

export interface InfrastructureType {
  code: string
  name: string
  short: string
  description: string
  gases: string[]
  primary_gas: string
  modules: string[]
  icon: string
}

export interface GasMeta {
  code?: string
  name: string
  formula: string
  unit: string
  note: string
}

export interface InfrastructureTypesResponse {
  types: InfrastructureType[]
  gases: Record<string, GasMeta>
  note: string
}

export interface LocationState {
  name: string
  ga_count: number
  pipeline_count: number
  lat: number | null
  lon: number | null
}

export interface GaOption {
  ga_id: string
  name: string
  entity: string
  primary_state: string | null
  states: string[]
}

export interface LocationsResponse {
  states: LocationState[]
  gas: GaOption[]
  selection_modes: { kind: string; label: string; description: string }[]
  note: string
}

export type SourceStatus = 'available' | 'limited' | 'unavailable' | 'planned' | 'demonstration'

export interface EvidenceSource {
  code: string
  name: string
  category: string
  provider: string
  coverage: string
  time_coverage: string
  update_frequency: string
  availability: string
  quality: string
  limitations: string
  url: string | null
  status?: SourceStatus
  note?: string
  is_hazard_evidence?: boolean
  record_count?: number
}

export interface ModelBrief {
  name: string
  version: string
  algorithm: string
}

export interface AvailabilityResponse {
  infrastructure: InfrastructureType
  mode: 'real' | 'demo'
  gas_code?: string
  state: string | null
  ga_id: string | null
  period?: [string, string]
  sources: EvidenceSource[]
  summary: {
    available: number
    limited: number
    unavailable: number
    planned: number
    demonstration: number
  }
  hazard_available: boolean
  warning: string | null
  can_start: boolean
  can_run_demo: boolean
  demo_note: string
  model?: ModelBrief | null
  real_counts?: Record<string, number>
}

export interface SeriesPoint {
  date: string
  value: number
}

export interface EvidenceObservation {
  id: number
  investigation_id: string
  source_code: string
  source_name: string
  gas_code: string | null
  gas_name: string | null
  label: string
  observed_at: string
  value: number
  baseline: number | null
  threshold: number | null
  unit: string | null
  data_quality: string
  is_demo: boolean
  series: SeriesPoint[]
  lat: number | null
  lon: number | null
  score?: number | null
  percentile?: number | null
  band?: string | null
}

export interface FindingEvidence {
  observed_value?: number
  baseline_value?: number
  threshold_value?: number | null
  unit?: string
  source_code?: string
  source_name?: string
  series?: SeriesPoint[]
  data_quality?: string
  observation_note?: string
  model_name?: string
  model_version?: string
  model_algorithm?: string
  training_period?: string | string[]
  anomaly_score?: number
  anomaly_percentile?: number
  classification?: string
  temporal_z?: number | null
  spatial_deviation_ppb?: number
  uncertainty_ppb?: number | null
  aerosol_optical_depth?: number | null
  aerosol_height_m?: number | null
  quality_flag?: string
  spatial_resolution?: string
  dataset?: string
  provider?: string
  carbon_mapper_corroboration?: {
    external_id?: string | null
    observation_date?: string
    lat?: number
    lon?: number
    value?: number
    unit?: string
  }[]
  leak_probability?: number | null
  interpretation?: string
}

export interface Finding {
  id: number
  investigation_id: string
  finding_ref: string
  infrastructure_code: string
  infrastructure_name: string
  gas_code: string | null
  gas_name: string | null
  state: string | null
  ga_id: string | null
  location_label: string | null
  lat: number | null
  lon: number | null
  observed_at: string | null
  detection_method: string
  source_code: string
  source_name: string
  observed_value: number | null
  baseline_value: number | null
  threshold_value: number | null
  unit: string | null
  data_quality: string
  confidence_level: string
  confidence_basis: string
  risk_level: string
  risk_basis: string
  limitations: string
  evidence: FindingEvidence
  is_demo: boolean
}

export interface InvestigationSummary {
  finding_count: number
  flagged_observations_total?: number
  finding_cap?: number
  observation_count: number
  risk_counts: Record<string, number>
  max_risk: string | null
  headline: string
  mode_note: string
  model?: {
    name: string
    version: string
    algorithm: string
    training_period: string | string[]
    test_period: string | string[]
    n_train: number
    n_test: number
    features: string[]
    labels: string
  }
  coverage?: {
    cells_in_area: number
    months_in_period: number
    scored_observations: number
    returned_observations: number
    period: [string, string]
    area_note: string
  }
  thresholds?: { elevated_percentile: number; potential_percentile: number }
}

export interface InferenceMeta {
  available: boolean
  reason?: string
  model?: {
    name: string
    version: string
    algorithm: string
    features: string[]
    training_period: string | string[]
    test_period: string | string[]
    n_train: number
    n_test: number
    metrics?: Record<string, unknown>
    parameters?: Record<string, unknown>
    score_distribution?: Record<string, unknown>
    limitations?: string
    registry?: { id: number; name: string; version: string }
  }
  area_note?: string
  period?: [string, string]
  in_sample?: boolean
  note?: string
  release_note?: string
}

export interface Investigation {
  id: string
  created_at: string
  updated_at: string
  status: string
  infrastructure_code: string
  infrastructure_name: string
  gas_code: string | null
  gas_name: string | null
  state: string | null
  ga_id: string | null
  ga_name: string | null
  location_label: string
  location_kind: string
  lat: number | null
  lon: number | null
  evidence_mode: 'real' | 'demo'
  note: string | null
  period_start?: string | null
  period_end?: string | null
  model_id?: number | null
  inference?: InferenceMeta | null
  aoi?: GeoJsonGeometry | null
  summary: InvestigationSummary
  availability?: AvailabilityResponse
  context?: {
    state: string | null
    ga: Record<string, unknown> | null
    state_cgd: Record<string, number> | null
    state_ngpl: Record<string, unknown> | null
    period: string | null
    note: string
  }
}

export interface ReportMeta {
  id: number
  investigation_id: string
  report_ref: string
  generated_at: string
  filename: string
  size_bytes: number
  is_demo: boolean
  download_url: string
}

export interface InvestigationDetail {
  investigation: Investigation
  findings: Finding[]
  observations: EvidenceObservation[]
  report: ReportMeta | null
}

export interface InvestigationListResponse {
  investigations: Investigation[]
  counts: { total: number; demo: number; real: number }
}

export interface ReportsResponse {
  reports: (ReportMeta & {
    infrastructure_name: string
    gas_name: string | null
    location_label: string
    evidence_mode: 'real' | 'demo'
    status: string
  })[]
}

export interface SourceRow {
  code: string
  name: string
  provider: string
  category: string
  coverage: string
  time_coverage: string
  update_frequency?: string
  last_update: string
  availability: string
  quality: string
  limitations: string
  url: string | null
  records: number
  documents?: number
}

export interface SourcesResponse {
  real: SourceRow[]
  demonstration: SourceRow[]
  planned: SourceRow[]
  providers?: ProviderRow[]
  models?: ModelMeta[]
  note: string
}

export interface ProviderRow {
  code: string
  name: string
  role: string
  dataset: string | null
  dataset_url: string | null
  auth_kind: string
  coverage: string | null
  access_state: string
  status_note: string | null
  limitations: string | null
  last_verified_at: string | null
  last_sync_at: string | null
  observation_count: number
  period_count: number
  source_codes_csv?: string
}

export interface ModelMeta {
  id: number
  name: string
  version: string
  pipeline: string
  algorithm: string
  training_dataset: string
  training_start: string
  training_end: string
  test_start: string
  test_end: string
  n_train: number
  n_test: number
  features: string[]
  parameters: Record<string, unknown> | null
  metrics: Record<string, unknown> | null
  score_distribution: Record<string, unknown> | null
  limitations: string | null
  created_at: string
  artifact: string
}

export interface IngestionRun {
  id: number
  provider_code: string
  started_at: string
  finished_at: string | null
  status: string
  dataset: string
  period_start: string | null
  period_end: string | null
  records_fetched: number | null
  records_stored: number | null
  message: string | null
  raw_path: string | null
}

export interface ObservationBounds {
  n: number
  first_period: string | null
  last_period: string | null
  cells: number
}

export interface JobState {
  status: 'running' | 'completed' | 'failed'
  started_at?: string
  finished_at?: string
  result?: unknown
  error?: string
}

export interface ProvidersResponse {
  providers: ProviderRow[]
  models: ModelMeta[]
  bounds: {
    sentinel5p: ObservationBounds
    carbon_mapper: ObservationBounds
    cams: ObservationBounds
    nasa_emit: ObservationBounds
  }
  secrets: Record<string, { configured: boolean }>
  recent_runs: IngestionRun[]
  jobs: Record<string, JobState>
  note: string
}

export interface MlStatusResponse {
  active_model: ModelMeta | null
  models: ModelMeta[]
  bounds: ObservationBounds
  job: JobState | null
  labels: string
  note: string
}

export interface ObservationRow {
  id: number
  provider_code: string
  source_code: string
  dataset: string
  period: string
  observation_date: string
  lat: number
  lon: number
  value: number
  unit: string
  uncertainty: number | null
  quality_flag: string | null
  state: string | null
  external_id: string | null
}

export interface ObservationsResponse {
  observations: ObservationRow[]
  returned: number
  limit: number
  note: string
}

export interface CreateInvestigationPayload {
  infrastructure_code: string
  gas_code: string
  evidence_mode: 'real' | 'demo'
  state?: string | null
  ga_id?: string | null
  lat?: number | null
  lon?: number | null
  label?: string | null
  period_start?: string
  period_end?: string
}

// ---------------------------------------------------------------------------
// Explore workspace: evidence layers, timeline and AOI comparison
// ---------------------------------------------------------------------------

export type GeoJsonGeometry = { type: string; coordinates: unknown }

export interface LayerDefinition {
  code: string
  ramp?: string
  name: string
  short: string
  category: string
  source_code: string
  provider: string
  dataset: string
  geometry_type: string
  unit: string
  renderable: boolean
  /** Server-side state. LOADING and NO_DATA_IN_AOI are derived in the client once a layer is switched on. */
  status: 'available' | 'partially_available' | 'unavailable' | 'provider_error' | 'stale' | 'limited'
  available: boolean
  data_kind?: string
  render_kind?: 'points' | 'choropleth' | 'imagery' | 'vectors'
  on_demand?: boolean
  last_success?: string | null
  last_error?: string | null
  stale_note?: string
  geographic_coverage?: string
  description?: string
  resolution?: string
  observation_count: number
  value_count: number
  date_coverage: {
    first_date: string | null
    last_date: string | null
    first_period: string | null
    last_period: string | null
  } | null
  access_state: string | null
  source: {
    provider: string
    dataset: string
    records: number
    grid_cells?: number
    gas?: number
    pipelines?: number
  } | null
  note: string
  limitations: string
  query_url: string | null
}

export interface LayerCatalog {
  layers: LayerDefinition[]
  months: string[]
  domain: { bbox: number[]; note: string }
  model: { name: string; version: string; algorithm: string } | null
  generated_at: string
  note: string
}

export interface LayerFeatureProperties {
  [key: string]: unknown
  id: number
  layer: string
  source_code: string
  dataset: string
  period: string
  observation_date: string
  value: number | null
  unit: string
  uncertainty: number | null
  quality: string | null
  quality_flag: string | null
  spatial_resolution_km: number | null
  state: string | null
  external_id: string | null
  grid_cell: string | null
  is_demo: false
  model_score?: number | null
  model_percentile?: number | null
  model_band?: string | null
}

export interface LayerFeature {
  type: 'Feature'
  id: string | number
  geometry: GeoJsonGeometry
  properties: LayerFeatureProperties | Record<string, unknown>
}

export interface LayerFeatureCollection {
  type: 'FeatureCollection'
  features: LayerFeature[]
  metadata: {
    layer: { code: string; name: string; source_code: string; geometry_type: string; unit: string; limitations: string }
    matched: number
    returned: number
    scored: number
    limit: number
    truncated: boolean
    period: [string | null, string | null]
    aoi_bounds: number[] | null
    note: string
  }
}

export interface TimelineSeries {
  code: string
  name: string
  short: string
  category: string
  unit: string
  months: Record<string, number>
  total: number
}

export interface LayerTimeline {
  months: string[]
  series: TimelineSeries[]
  aoi_bounds: number[] | null
  note: string
}

export interface CompareLayer {
  code: string
  name: string
  source_code: string
  unit: string
  count: number
  value_count: number
  cell_count: number
  periods: string[]
  min: number | null
  max: number | null
  mean: number | null
  limitations: string
  role: string
}

export interface CompareResponse {
  aoi_bounds: number[] | null
  period: [string | null, string | null]
  layers: CompareLayer[]
  note: string
}
