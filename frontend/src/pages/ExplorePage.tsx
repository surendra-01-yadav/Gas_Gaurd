import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowUpRight, Loader2, X as XIcon, ChevronLeft, ChevronRight, Info, Layers as LayersIcon, MapPin, PanelLeftClose, PanelRightClose, Pause, Play, Radar, History as HistoryIcon } from 'lucide-react'
import { api, postApi, useApi } from '../api'
import type {
  GeoJsonGeometry,
  InvestigationDetail,
  LayerCatalog,
  LayerDefinition,
  LayerFeatureCollection,
  LayerTimeline,
  LocationsResponse,
} from '../api'
import type { DrawMode, GlobeFinding, PlumeOverlay, RasterSpec } from '../components/CesiumGlobe'
import type { GeoData } from '../components/InvestigationMap'
import type { AnomalyRecord } from '../components/AnomalyAnalysis'
import { useNavigate } from 'react-router-dom'
import VisualResults from '../components/VisualResults'
import ErrorBoundary from '../components/ErrorBoundary'
import { rampCss } from '../live/pollutantRamps'

const CesiumGlobe = lazy(() => import('../components/CesiumGlobe'))

const LAYER_COLORS: Record<string, string> = {
  s5p_ch4: '#34d399',
  carbon_mapper_plumes: '#fb923c',
  nasa_emit_plumes: '#e879f9',
  cams_ch4_context: '#38bdf8',
  pngrb_context: '#a3e635',
  tropomi_reference_plumes: '#e2e8f0',
  pollutant_NO2: '#6a51a3',
  pollutant_SO2: '#d7301f',
  pollutant_CO: '#cc4c02',
  pollutant_HCHO: '#238b45',
  pollutant_O3: '#9e9ac8',
  pollutant_AER_AI: '#bf812d',
}

type AreaMode = 'state' | 'ga' | 'point' | 'draw'

const REF_SOURCE_LABEL: Record<string, string> = { sron_weekly: 'SRON', cams_hotspot: 'CAMS' }

function referencePeriodParams(choice: string): string | null {
  if (!choice) return null
  if (choice === 'recent') {
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
    return `period_start=${since}`
  }
  return `period_start=${choice}-01-01&period_end=${choice}-12-31`
}

function ReferenceDetectionCard({ properties, onClose }: { properties: Record<string, unknown>; onClose: () => void }) {
  const sources = (properties.sources as string[] | undefined) ?? []
  const provenance = (properties.provenance as { source: string; file: string; retrieved_at: string }[] | undefined) ?? []
  const rate = properties.rate_t_h as number | null | undefined
  const unc = properties.rate_unc_t_h as number | null | undefined
  const when = String(properties.detected_at_utc ?? '').replace('T', ' ').replace('Z', ' UTC')
  const recency = String(properties.recency ?? '')
  const category = properties.benchmark_category ? String(properties.benchmark_category) : null
  return (
    <div
      className="absolute bottom-2.5 right-2.5 z-20 w-[300px] max-w-[calc(100%-20px)] rounded-lg border border-slate-200 bg-white/85 p-2.5 text-[11.5px] leading-snug text-ink shadow-xl backdrop-blur-xl"
      data-testid="reference-card"
    >
      <div className="mb-1 flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-full border border-white bg-slate-200" />
        <span className="flex-1 font-mono text-[10.5px] uppercase tracking-[0.1em] text-slate-700">Reference detection · TROPOMI-derived</span>
        <button type="button" onClick={onClose} className="text-muted/80 hover:text-ink" aria-label="Close reference detection"><XIcon size={14} /></button>
      </div>
      <div className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-0.5">
        <span className="text-muted">Observed</span>
        <span data-testid="reference-date">{when} <span className={`ml-1 rounded px-1 font-mono text-[10px] ${recency === 'RECENT' ? 'bg-forest-50 text-forest-700' : 'bg-mist/70 text-muted'}`}>{recency}</span></span>
        <span className="text-muted">Source</span>
        <span data-testid="reference-sources">{sources.map((s) => REF_SOURCE_LABEL[s] ?? s).join(' + ')}{sources.length > 1 ? ' (same detection, published twice)' : ''}</span>
        <span className="text-muted">Est. emission</span>
        <span>{rate != null ? `${rate} t/h` : '—'}{unc != null ? ` ± ${unc} t/h` : ''} <span className="text-muted/80">(automated estimate)</span></span>
        <span className="text-muted">Source type</span>
        <span>{properties.source_type ? String(properties.source_type) : 'not provided'}</span>
        <span className="text-muted">Location</span>
        <span>{Number(properties.lat).toFixed(2)}, {Number(properties.lon).toFixed(2)} · estimated plume origin, several-km uncertainty</span>
        {category && (
          <>
            <span className="text-muted">vs GasGuard</span>
            <span data-testid="reference-benchmark">{category.replace(/_/g, ' ')}</span>
          </>
        )}
        <span className="text-muted">Provenance</span>
        <span className="break-all text-muted">{provenance.map((p) => p.file).join(', ')}</span>
      </div>
      <p className="mt-1.5 text-[11px] text-amber-700">
        Derived from the same Sentinel-5P data GasGuard uses — agreement is not independent validation. Not a confirmed leak; the
        location is not a facility.
      </p>
    </div>
  )
}


// State-capital reference points (widely published coordinates); camera zoom only.
const STATE_CITIES: Record<string, { name: string; lat: number; lon: number }[]> = {
  'Andhra Pradesh': [{ name: 'Amaravati', lat: 16.574, lon: 80.358 }],
  'Arunachal Pradesh': [{ name: 'Itanagar', lat: 27.084, lon: 93.605 }],
  Assam: [{ name: 'Dispur', lat: 26.143, lon: 91.79 }],
  Bihar: [{ name: 'Patna', lat: 25.594, lon: 85.137 }],
  Chandigarh: [{ name: 'Chandigarh', lat: 30.733, lon: 76.779 }],
  Chhattisgarh: [{ name: 'Raipur', lat: 21.251, lon: 81.63 }],
  'Dadra and Nagar Haveli and Daman and Diu': [{ name: 'Daman', lat: 20.397, lon: 72.832 }],
  Delhi: [{ name: 'New Delhi', lat: 28.6139, lon: 77.209 }],
  Goa: [{ name: 'Panaji', lat: 15.496, lon: 73.828 }],
  Gujarat: [{ name: 'Gandhinagar', lat: 23.223, lon: 72.65 }],
  Haryana: [{ name: 'Chandigarh', lat: 30.733, lon: 76.779 }],
  'Himachal Pradesh': [{ name: 'Shimla', lat: 31.1048, lon: 77.1734 }],
  'Jammu and Kashmir': [{ name: 'Srinagar', lat: 34.0837, lon: 74.7973 }],
  Jharkhand: [{ name: 'Ranchi', lat: 23.344, lon: 85.31 }],
  Karnataka: [{ name: 'Bengaluru', lat: 12.9716, lon: 77.5946 }],
  Kerala: [{ name: 'Thiruvananthapuram', lat: 8.5241, lon: 76.9366 }],
  'Madhya Pradesh': [{ name: 'Bhopal', lat: 23.2599, lon: 77.4126 }],
  Maharashtra: [{ name: 'Mumbai', lat: 19.076, lon: 72.8777 }],
  Manipur: [{ name: 'Imphal', lat: 24.817, lon: 93.936 }],
  Meghalaya: [{ name: 'Shillong', lat: 25.5788, lon: 91.8933 }],
  Mizoram: [{ name: 'Aizawl', lat: 23.7271, lon: 92.7176 }],
  Nagaland: [{ name: 'Kohima', lat: 25.6751, lon: 94.1086 }],
  Odisha: [{ name: 'Bhubaneswar', lat: 20.2961, lon: 85.8245 }],
  Puducherry: [{ name: 'Puducherry', lat: 11.9416, lon: 79.8083 }],
  Punjab: [{ name: 'Chandigarh', lat: 30.733, lon: 76.779 }],
  Rajasthan: [{ name: 'Jaipur', lat: 26.9124, lon: 75.7873 }],
  Sikkim: [{ name: 'Gangtok', lat: 27.3389, lon: 88.6065 }],
  'Tamil Nadu': [{ name: 'Chennai', lat: 13.0827, lon: 80.2707 }],
  Telangana: [{ name: 'Hyderabad', lat: 17.385, lon: 78.4867 }],
  Tripura: [{ name: 'Agartala', lat: 23.8315, lon: 91.2868 }],
  'Uttar Pradesh': [{ name: 'Lucknow', lat: 26.8467, lon: 80.9462 }],
  Uttarakhand: [{ name: 'Dehradun', lat: 30.3165, lon: 78.0322 }],
  'West Bengal': [{ name: 'Kolkata', lat: 22.5726, lon: 88.3639 }],
}

const DRAWN_LABELS: Record<DrawMode, string> = {
  polygon: 'Drawn polygon',
  rectangle: 'Drawn rectangle',
  circle: 'Drawn circle',
}

function geometryBounds(geometry: unknown): [number, number, number, number] | null {
  const coords: number[][] = []
  const collect = (value: unknown) => {
    if (!Array.isArray(value)) return
    if (typeof value[0] === 'number' && typeof value[1] === 'number') {
      coords.push(value as number[])
      return
    }
    value.forEach(collect)
  }
  collect((geometry as { coordinates?: unknown })?.coordinates)
  if (!coords.length) return null
  const lons = coords.map((pair) => pair[0])
  const lats = coords.map((pair) => pair[1])
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]
}

function padBounds(bounds: [number, number, number, number], ratio = 0.15): [number, number, number, number] {
  const [west, south, east, north] = bounds
  const padLon = Math.max((east - west) * ratio, 0.25)
  const padLat = Math.max((north - south) * ratio, 0.25)
  return [west - padLon, south - padLat, east + padLon, north + padLat]
}

function monthLabel(month: string): string {
  if (!month) return 'All months'
  const [year, value] = month.split('-')
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${names[Number(value) - 1] ?? value} ${year}`
}

function monthEnd(month: string): string {
  const [year, value] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, value, 0))
  return date.toISOString().slice(0, 10)
}

function circlePolygon(lon: number, lat: number, radiusKm: number): GeoJsonGeometry {
  const points: number[][] = []
  const earthRadius = 6371.0088
  const angular = radiusKm / earthRadius
  const latRad = (lat * Math.PI) / 180
  const lonRad = (lon * Math.PI) / 180
  for (let i = 0; i <= 96; i += 1) {
    const bearing = (i / 96) * Math.PI * 2
    const pointLat = Math.asin(
      Math.sin(latRad) * Math.cos(angular) + Math.cos(latRad) * Math.sin(angular) * Math.cos(bearing),
    )
    const pointLon =
      lonRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angular) * Math.cos(latRad),
        Math.cos(angular) - Math.sin(latRad) * Math.sin(pointLat),
      )
    points.push([(((pointLon * 180) / Math.PI + 540) % 360) - 180, (pointLat * 180) / Math.PI])
  }
  return { type: 'Polygon', coordinates: [points] }
}

function display(value: unknown, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(2)
  return String(value)
}


export type LayerUiState = 'AVAILABLE' | 'PARTIALLY_AVAILABLE' | 'LOADING' | 'UNAVAILABLE' | 'PROVIDER_ERROR' | 'NO_DATA_IN_AOI' | 'STALE_DATA' | 'SELECT_AREA'

export interface RasterResponse {
  type: 'raster'
  status?: 'PROVIDER_ERROR'
  error?: string
  tile_url?: string
  retrieved_at?: string
  legend?: { kind: 'categorical'; classes: { value: number; label: string; color: string }[] } | { kind: 'continuous'; min: number; max: number; unit: string; colors: string[] }
  metadata?: Record<string, unknown>
}

const UI_STATE: Record<LayerUiState, { label: string; cls: string; dot: string }> = {
  AVAILABLE: { label: 'Available', cls: 'text-emerald-300', dot: 'bg-emerald-400' },
  PARTIALLY_AVAILABLE: { label: 'Partial', cls: 'text-sky-300', dot: 'bg-sky-400' },
  LOADING: { label: 'Loading', cls: 'text-slate-300', dot: 'bg-slate-300 animate-pulse' },
  UNAVAILABLE: { label: 'Unavailable', cls: 'text-slate-400', dot: 'bg-slate-500' },
  PROVIDER_ERROR: { label: 'Provider error', cls: 'text-rose-300', dot: 'bg-rose-400' },
  NO_DATA_IN_AOI: { label: 'No data in AOI', cls: 'text-amber-300', dot: 'bg-amber-400' },
  STALE_DATA: { label: 'Stale', cls: 'text-amber-300', dot: 'bg-amber-400' },
  SELECT_AREA: { label: 'Select an area', cls: 'text-slate-300', dot: 'bg-slate-400' },
}

const KIND_SHORT = (k?: string) =>
  !k ? '' : k.startsWith('satellite measurement') ? 'Measurement' : k.startsWith('independent measurement') ? 'Independent measurement'
    : k.startsWith('model estimate') ? 'Model estimate' : k.startsWith('model data') ? 'Model data' : k.startsWith('reference') ? 'Reference catalogue'
      : k.startsWith('classification') ? 'Classification' : k.startsWith('infrastructure') ? 'Infrastructure records' : k

function LayerRow({
  layer,
  active,
  expanded,
  matched,
  state,
  raster,
  error,
  onToggle,
  onExpand,
}: {
  layer: LayerDefinition
  active: boolean
  expanded: boolean
  matched: number | null
  state: LayerUiState
  raster: RasterResponse | null
  error: string | null
  onToggle: () => void
  onExpand: () => void
}) {
  const disabled = !layer.renderable && !layer.available
  const st = UI_STATE[state]
  const cov = layer.date_coverage
  const meta = (raster?.metadata ?? {}) as Record<string, string>
  return (
    <div className={`border-b border-white/[0.06] last:border-b-0 ${disabled ? 'opacity-50' : ''}`} data-layer-row={layer.code} data-layer-state={state}>
      <div className="flex items-center gap-2.5 px-4 py-2">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-medium text-white/90" title={layer.name}>{layer.name}</div>
          <div className="flex items-center gap-1.5 text-[10.5px]">
            <span className={st.cls} data-testid={`layer-state-${layer.code}`}>{st.label}</span>
            <span className="text-white/30">·</span>
            <span className="truncate text-white/45">{KIND_SHORT(layer.data_kind)}</span>
            {active && matched != null && matched > 0 && <span className="text-white/45">· {matched.toLocaleString('en-IN')}</span>}
          </div>
        </div>
        <button
          type="button"
          onClick={onExpand}
          aria-label={`About ${layer.name}`}
          aria-expanded={expanded}
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition ${expanded ? 'bg-white/10 text-white' : 'text-white/40 hover:bg-white/10 hover:text-white/80'}`}
        >
          <Info size={14} aria-hidden />
        </button>
        {disabled ? (
          <span className="h-5 w-9 shrink-0" />
        ) : (
          <button
            type="button"
            role="switch"
            aria-checked={active}
            aria-label={`Toggle ${layer.name}`}
            onClick={onToggle}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 ${active ? 'bg-sky-500' : 'bg-white/15 hover:bg-white/25'}`}
          >
            <span className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full bg-white shadow-sm transition-all duration-200 ${active ? 'left-[18px]' : 'left-[2px]'}`} />
          </button>
        )}
      </div>
      {active && raster?.legend?.kind === 'categorical' && (
        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 px-4 pb-2 text-[10.5px] text-white/60">
          {raster.legend.classes.map((c) => (
            <span key={c.value} className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: c.color }} />{c.label}</span>
          ))}
        </div>
      )}
      {active && raster?.legend?.kind === 'continuous' && (
        <div className="px-4 pb-2">
          <div className="h-1.5 rounded-full" style={{ background: `linear-gradient(90deg, ${raster.legend.colors.join(',')})` }} />
          <div className="mt-0.5 flex justify-between text-[10px] text-white/50"><span>{raster.legend.min} {raster.legend.unit}</span><span>land-surface temperature</span><span>{raster.legend.max} {raster.legend.unit}</span></div>
        </div>
      )}
      {active && layer.code === 'wind_fields' && state === 'AVAILABLE' && (
        <div className="px-4 pb-2">
          <div className="h-1.5 rounded-full" style={{ background: 'linear-gradient(90deg,#bae6fd,#38bdf8,#2563eb,#7c3aed,#c026d3)' }} />
          <div className="mt-0.5 flex justify-between text-[10px] text-white/50"><span>0 m/s</span><span>arrows point downwind · model data</span><span>12+ m/s</span></div>
        </div>
      )}
      {expanded && (
        <div className="mx-3 mb-2.5 space-y-1.5 rounded-lg bg-white/[0.05] p-2.5 text-[11.5px] leading-relaxed text-white/70">
          <p className="text-white/85">{layer.description}</p>
          <dl className="grid grid-cols-[92px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
            <dt className="text-white/40">Provider</dt><dd>{layer.provider}</dd>
            <dt className="text-white/40">Dataset</dt><dd>{layer.dataset}</dd>
            <dt className="text-white/40">Data type</dt><dd>{layer.data_kind ?? '—'}</dd>
            <dt className="text-white/40">Temporal</dt><dd>{cov?.first_period ? `${cov.first_period} → ${cov.last_period}` : (meta.composite ?? meta.valid_for ?? (layer.on_demand ? 'retrieved when switched on' : '—'))}</dd>
            <dt className="text-white/40">Geographic</dt><dd>{layer.geographic_coverage ?? '—'}</dd>
            <dt className="text-white/40">Resolution</dt><dd>{layer.resolution ?? '—'}</dd>
            <dt className="text-white/40">Last retrieval</dt><dd>{(raster?.retrieved_at ?? layer.last_success)?.replace('T', ' ').slice(0, 16) ?? '—'}</dd>
            {layer.observation_count > 0 && (<><dt className="text-white/40">Records</dt><dd>{layer.observation_count.toLocaleString('en-IN')}{active && matched != null ? ` · ${matched.toLocaleString('en-IN')} in AOI` : ''}</dd></>)}
          </dl>
          {layer.stale_note && <p className="text-amber-300/90">{layer.stale_note}</p>}
          {(error || layer.last_error) && <p className="text-rose-300/90">Provider error: {error ?? layer.last_error}</p>}
          <p className="text-white/50">{layer.limitations}</p>
        </div>
      )}
    </div>
  )
}

function Timeline({
  data,
  selected,
  playing,
  onSelect,
  onTogglePlay,
  onStep,
  flagged,
  pending = false,
}: {
  pending?: boolean
  data: LayerTimeline | null
  selected: string
  playing: boolean
  onSelect: (month: string) => void
  onTogglePlay: () => void
  onStep: (delta: number) => void
  flagged: number
}) {
  const months = data?.months ?? []
  const totals = months.map((month) =>
    (data?.series ?? []).reduce((sum, series) => sum + (series.months[month] ?? 0), 0),
  )
  const max = Math.max(1, ...totals)
  return (
    <div className="flex h-full items-stretch gap-4 px-4 py-2.5">
      <div className="flex w-[150px] shrink-0 flex-col justify-center gap-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onStep(-1)}
            disabled={!months.length}
            aria-label="Previous month"
            className="icon-btn h-6 w-6"
          >
            <ChevronLeft size={15} />
          </button>
          <span className="min-w-0 flex-1 truncate text-center text-[12.5px] font-semibold text-ink">{monthLabel(selected)}</span>
          <button
            type="button"
            onClick={() => onStep(1)}
            disabled={!months.length}
            aria-label="Next month"
            className="icon-btn h-6 w-6"
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!months.length}
            aria-label={playing ? 'Pause timeline' : 'Play timeline'}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-forest-600 text-white shadow-sm transition hover:bg-forest-700 disabled:opacity-30"
          >
            {playing ? <Pause size={13} /> : <Play size={13} className="translate-x-px" />}
          </button>
          <button
            type="button"
            onClick={() => onSelect('')}
            className={`rounded-md px-1.5 py-0.5 text-[11.5px] font-medium transition ${
              selected ? 'text-muted hover:bg-mist hover:text-ink' : 'bg-forest-50 text-forest-700'
            }`}
          >
            All months
          </button>
        </div>
        <div className="text-[11px] font-medium text-muted">
          {data ? `${months.length} months` : pending ? 'Loading…' : 'No area selected'}
          {flagged > 0 && <span className="text-amber-700"> · {flagged.toLocaleString('en-IN')} flagged</span>}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex h-[52px] items-end gap-[2px]">
          {months.map((month, index) => {
            const total = totals[index]
            const isSelected = month === selected
            return (
              <button
                key={month}
                type="button"
                onClick={() => onSelect(month)}
                title={`${monthLabel(month)} · ${total.toLocaleString('en-IN')} records`}
                className={`group relative flex h-full min-w-0 flex-1 flex-col justify-end rounded-[3px] px-0.5 transition-colors ${
                  isSelected ? 'bg-forest-50 ring-1 ring-forest-300' : 'hover:bg-mist'
                }`}
              >
                <div className="flex h-full w-full flex-col-reverse gap-[1px]">
                  {(data?.series ?? []).map((series) => {
                    const value = series.months[month] ?? 0
                    if (!value) return null
                    return (
                      <div
                        key={series.code}
                        style={{
                          height: `${Math.max(2, (value / max) * 50)}px`,
                          background: LAYER_COLORS[series.code] ?? '#a5f3fc',
                          opacity: isSelected ? 1 : 0.78,
                        }}
                      />
                    )
                  })}
                </div>
              </button>
            )
          })}
          {!months.length && (
            <div className="flex h-full w-full items-center justify-center text-[11px] text-muted/80">
              {data ? 'No monthly records for this AOI.' : 'Choose an area to see its monthly record counts.'}
            </div>
          )}
        </div>
        <div className="mt-0.5 flex justify-between text-[11px] font-medium text-muted">
          <span>{months.length ? months[0] : ''}</span>
          <span>{months.length ? months[months.length - 1] : ''}</span>
        </div>
      </div>
    </div>
  )
}

export default function ExplorePage() {
  const catalog = useApi<LayerCatalog>('/layers')
  const locations = useApi<LocationsResponse>('/infrastructure/locations')
  const geo = useApi<GeoData>('/geo')

  const navigate = useNavigate()
  const [mode, setMode] = useState<AreaMode>('state')
  const [stateName, setStateName] = useState('')
  const [cityName, setCityName] = useState('')
  const [indiaFocus, setIndiaFocus] = useState(false)
  const [gaId, setGaId] = useState('')
  const [pointInput, setPointInput] = useState({ lat: '23.0225', lon: '72.5714', radius: '60' })
  const [point, setPoint] = useState<{ lat: number; lon: number; radius: number } | null>(null)
  const [drawn, setDrawn] = useState<{ geojson: GeoJsonGeometry; kind: DrawMode; label: string } | null>(null)
  const [drawMode, setDrawMode] = useState<DrawMode | null>(null)
  const [month, setMonth] = useState('')
  const [playing, setPlaying] = useState(false)
  const [periodStart, setPeriodStart] = useState('2024-01-01')
  const [periodEnd, setPeriodEnd] = useState('2025-12-31')
  const [activeLayers, setActiveLayers] = useState<string[]>([])
  const [expandedLayer, setExpandedLayer] = useState<string | null>(null)
  const [featuresByLayer, setFeaturesByLayer] = useState<Record<string, LayerFeatureCollection>>({})
  const [featureErrors, setFeatureErrors] = useState<Record<string, string>>({})
  const [rasterByLayer, setRasterByLayer] = useState<Record<string, RasterResponse>>({})
  const [loadingLayers, setLoadingLayers] = useState<string[]>([])
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null)
  const [running, setRunning] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [flyNonce, setFlyNonce] = useState(0)
  const [search, setSearch] = useState('')
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [visualResult, setVisualResult] = useState<InvestigationDetail | null>(null)
  const [resultsOpen, setResultsOpen] = useState(false)
  const [analysisOverride, setAnalysisOverride] = useState<AnomalyRecord | null>(null)
  const [plumeGlobe, setPlumeGlobe] = useState<PlumeOverlay | null>(null)
  const [refSource, setRefSource] = useState<'' | 'sron_weekly' | 'cams_hotspot'>('')
  const [refPeriod, setRefPeriod] = useState<string>('')
  const [refFocus, setRefFocus] = useState<[number, number, number, number] | null>(null)
  const requestId = useRef(0)

  const months = catalog.data?.months ?? []
  const states = useMemo(
    () => [...(locations.data?.states ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [locations.data],
  )
  const gas = useMemo(
    () => [...(locations.data?.gas ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [locations.data],
  )
  const selectedGa = useMemo(() => gas.find((item) => item.ga_id === gaId) ?? null, [gas, gaId])
  const gaState = selectedGa?.primary_state ?? selectedGa?.states?.[0] ?? ''
  // Every GeoNames populated place (>= 1000 people) inside the selected state's boundary; the hand-typed capital
  // list is only a fallback when the city API is unreachable.
  const cityApi = useApi<{ count: number; cities: { id: number; name: string; ascii: string; lat: number; lon: number; population: number; district: string | null }[] }>(
    stateName ? `/geo/cities?state=${encodeURIComponent(stateName)}` : null,
  )
  const districtApi = useApi<{ districts: { name: string; towns: number }[] }>(stateName ? `/geo/districts?state=${encodeURIComponent(stateName)}` : null)
  const [district, setDistrict] = useState('')
  const [cityFilter, setCityFilter] = useState('')
  // Map-first layout: floating, collapsible panels (open by default on wide screens only).
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches)
  const [areaOpen, setAreaOpen] = useState(wide)
  const [layersOpen, setLayersOpen] = useState(wide)
  const [source, setSource] = useState<'live' | 'archive'>('live')
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const citiesForState = useMemo(() => {
    const api = cityApi.data?.cities ?? []
    if (api.length)
      return api.map((c) => ({ key: String(c.id), name: c.name, ascii: c.ascii, lat: c.lat, lon: c.lon, population: c.population, district: c.district }))
    return (STATE_CITIES[stateName] ?? []).map((c) => ({ key: c.name, name: c.name, ascii: c.name, lat: c.lat, lon: c.lon, population: 0, district: null as string | null }))
  }, [cityApi.data, stateName])
  const selectedCity = useMemo(
    () => citiesForState.find((item) => item.key === cityName) ?? null,
    [citiesForState, cityName],
  )
  const visibleCities = useMemo(() => {
    const t = cityFilter.trim().toLowerCase()
    const inDistrict = district ? citiesForState.filter((c) => c.district === district) : citiesForState
    const list = t ? inDistrict.filter((c) => c.name.toLowerCase().includes(t) || c.ascii.toLowerCase().includes(t)) : inDistrict
    return selectedCity && !list.includes(selectedCity) ? [selectedCity, ...list] : list
  }, [citiesForState, cityFilter, selectedCity, district])
  useEffect(() => {
    setCityFilter('')
    setDistrict('')
  }, [stateName])
  const [cityHits, setCityHits] = useState<{ id: number; name: string; state: string | null; district?: string | null; lat: number; lon: number; population: number }[]>([])
  useEffect(() => {
    const term = search.trim()
    if (term.length < 3 || /^[-\d.,\s]+$/.test(term)) {
      setCityHits([])
      return
    }
    const ctl = new AbortController()
    const t = window.setTimeout(() => {
      api<{ cities: typeof cityHits }>(`/geo/cities/search?q=${encodeURIComponent(term)}&limit=6`, ctl.signal)
        .then((r) => setCityHits(r.cities))
        .catch(() => undefined)
    }, 250)
    return () => {
      window.clearTimeout(t)
      ctl.abort()
    }
  }, [search])

  const searchHits = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term.length < 2) return []
    type Hit = {
      kind: 'country' | 'state' | 'ga' | 'coord' | 'city'
      cityKey?: string
      key: string
      label: string
      detail: string
      state?: string
      gaId?: string
      lat?: number
      lon?: number
    }
    const hits: Hit[] = []
    if ('india'.startsWith(term)) {
      hits.push({ kind: 'country', key: 'country-india', label: 'India', detail: 'Country · extent of official state boundaries' })
    }
    const parts = term.split(/[\s,]+/).filter(Boolean)
    if (parts.length === 2) {
      const lat = Number(parts[0])
      const lon = Number(parts[1])
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        hits.push({
          kind: 'coord',
          key: `coord-${lat}-${lon}`,
          label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
          detail: 'Coordinate · user-selected point',
          lat,
          lon,
        })
      }
    }
    states
      .filter((item) => item.name.toLowerCase().includes(term))
      .slice(0, 3)
      .forEach((item) =>
        hits.push({
          kind: 'state',
          key: `state-${item.name}`,
          label: item.name,
          detail: `State boundary · ${item.ga_count} GAs`,
          state: item.name,
        }),
      )
    gas
      .filter((item) => item.name.toLowerCase().includes(term) || item.ga_id.toLowerCase().includes(term))
      .slice(0, 4)
      .forEach((item) =>
        hits.push({
          kind: 'ga',
          key: `ga-${item.ga_id}`,
          label: item.name,
          detail: `GA ${item.ga_id} · ${item.primary_state ?? item.states[0] ?? 'state not recorded'}`,
          gaId: item.ga_id,
        }),
      )
    cityHits
      .filter((c) => c.state)
      .slice(0, 5)
      .forEach((c) =>
        hits.push({
          kind: 'city',
          key: `city-${c.id}`,
          label: c.name,
          detail: `City / town · ${c.district ? `${c.district}, ` : ''}${c.state}${c.population ? ` · pop. ${c.population.toLocaleString('en-IN')}` : ''}`,
          state: c.state ?? undefined,
          cityKey: String(c.id),
          lat: c.lat,
          lon: c.lon,
        }),
      )
    return hits.slice(0, 10)
  }, [search, states, gas, cityHits])

  function chooseSearchHit(hit: (typeof searchHits)[number]) {
    setSelected(null)
    setAnalysisOpen(false)
    setSearch('')
    if (hit.kind === 'country') {
      setIndiaFocus(true)
      setNotice('Country view · India (camera only, no AOI change)')
      return
    }
    if (hit.kind === 'city' && hit.state && hit.cityKey) {
      setMode('state')
      setStateName(hit.state)
      setCityName(hit.cityKey)
      setNotice(`${hit.label} · ${hit.state} (GeoNames town centre; the AOI is the state boundary)`)
      return
    }
    if (hit.kind === 'state' && hit.state) {
      setMode('state')
      setStateName(hit.state)
      setNotice(`State AOI · ${hit.state} (official boundary)`)
      return
    }
    if (hit.kind === 'ga' && hit.gaId) {
      setMode('ga')
      setGaId(hit.gaId)
      setNotice('GA scope · primary state used as documented proxy')
      return
    }
    if (hit.kind === 'coord' && hit.lat !== undefined && hit.lon !== undefined) {
      if (hit.lat < 6 || hit.lat > 38 || hit.lon < 68 || hit.lon > 98) {
        setNotice('Coordinate outside India domain (6–38°N, 68–98°E).')
        return
      }
      setPointInput({ lat: String(hit.lat), lon: String(hit.lon), radius: pointInput.radius })
      setPoint({ lat: hit.lat, lon: hit.lon, radius: Number(pointInput.radius) || 60 })
      setMode('point')
      setNotice('Point AOI · user-selected, not a verified asset location')
    }
  }

  const areaParams = useMemo(() => {
    const params = new URLSearchParams()
    if (mode === 'draw' && drawn) params.set('aoi', JSON.stringify(drawn.geojson))
    else if (mode === 'ga' && gaId && gaState) params.set('state', gaState)
    else if (mode === 'point' && point) {
      params.set('lat', String(point.lat))
      params.set('lon', String(point.lon))
      params.set('radius_km', String(point.radius))
    } else if (mode === 'state' && stateName) params.set('state', stateName)
    return params
  }, [mode, drawn, gaId, gaState, point, stateName])

  const hasArea = useMemo(
    () =>
      mode === 'state' ? Boolean(stateName) : mode === 'ga' ? Boolean(gaId) : mode === 'point' ? Boolean(point) : Boolean(drawn),
    [mode, stateName, gaId, point, drawn],
  )

  const periodParams = useMemo(() => {
    if (!month) return ''
    return `period_start=${month}&period_end=${month}`
  }, [month])

  const areaQuery = areaParams.toString()

  const timeline = useApi<LayerTimeline>(
    areaQuery ? `/evidence/timeline?${areaQuery}` : null,
  )

  const featureQuery = useMemo(() => {
    const parts = [areaQuery, periodParams].filter(Boolean)
    return parts.length ? `?${parts.join('&')}` : ''
  }, [areaQuery, periodParams])

  useEffect(() => {
    const defs = catalog.data?.layers ?? []
    const kindOf = (code: string) => defs.find((d) => d.code === code)?.render_kind ?? 'points'
    // raster datasets (land cover, land-surface temperature) and model wind need no AOI; stored point layers do
    const loadable = activeLayers.filter((code) => kindOf(code) === 'imagery' || kindOf(code) === 'vectors' || areaQuery)
    if (!loadable.length) {
      setFeaturesByLayer({})
      setRasterByLayer({})
      setFeatureErrors({})
      setLoadingLayers([])
      return
    }
    const controller = new AbortController()
    const id = requestId.current + 1
    requestId.current = id
    setFeatureErrors({})
    setLoadingLayers(loadable)
    void Promise.all(
      loadable.map(async (code) => {
        try {
          const kind = kindOf(code)
          const url =
            kind === 'imagery'
              ? `/layers/${code}`
              : kind === 'vectors'
                ? `/layers/${code}${areaQuery ? `?${areaQuery}` : ''}`
                : code === 'tropomi_reference_plumes'
                  ? `/layers/${code}?${[areaQuery, referencePeriodParams(refPeriod) ?? periodParams, refSource ? `source=${refSource}` : '', 'limit=5000'].filter(Boolean).join('&')}`
                  : `/layers/${code}${featureQuery}${featureQuery ? '&' : '?'}limit=20000`
          const data = await api<LayerFeatureCollection | RasterResponse>(url, controller.signal)
          return [code, data, null] as const
        } catch (error) {
          return [code, null, (error as Error).message] as const
        } finally {
          if (!controller.signal.aborted) setLoadingLayers((cur) => cur.filter((c) => c !== code))
        }
      }),
    ).then((results) => {
      if (controller.signal.aborted || requestId.current !== id) return
      const next: Record<string, LayerFeatureCollection> = {}
      const rasters: Record<string, RasterResponse> = {}
      const errors: Record<string, string> = {}
      for (const [code, data, error] of results) {
        if (data && (data as RasterResponse).type === 'raster') {
          const r = data as RasterResponse
          if (r.status === 'PROVIDER_ERROR') errors[code] = r.error ?? 'provider error'
          else rasters[code] = r
        } else if (data) {
          const fc = data as LayerFeatureCollection & { status?: string }
          if (fc.status === 'PROVIDER_ERROR') errors[code] = (fc.metadata as unknown as { error?: string })?.error ?? 'provider error'
          else next[code] = fc
        }
        if (error) errors[code] = error
      }
      setFeaturesByLayer(next)
      setRasterByLayer(rasters)
      setFeatureErrors(errors)
      setLoadingLayers([])
    })
    return () => controller.abort()
  }, [activeLayers, featureQuery, refSource, refPeriod, areaQuery, periodParams, catalog.data])

  useEffect(() => {
    if (!playing) return
    const list = timeline.data?.months?.length ? timeline.data.months : months
    if (!list.length) return
    const timer = window.setInterval(() => {
      setMonth((current) => {
        const index = list.indexOf(current)
        return list[(index + 1) % list.length]
      })
    }, 1500)
    return () => window.clearInterval(timer)
  }, [playing, timeline.data, months])

  const activeDefs = useMemo(
    () => (catalog.data?.layers ?? []).filter((layer) => activeLayers.includes(layer.code)),
    [catalog.data, activeLayers],
  )

  const layerSpecs = useMemo(
    () =>
      activeDefs
        .map((layer) => ({
          code: layer.code,
          color: LAYER_COLORS[layer.code] ?? '#a5f3fc',
          features: featuresByLayer[layer.code],
        }))
        .filter((spec): spec is { code: string; color: string; features: LayerFeatureCollection } => Boolean(spec.features)),
    [activeDefs, featuresByLayer],
  )

  const aoiLabel = useMemo(() => {
    if (mode === 'draw' && drawn) return `${drawn.label} · ${drawn.geojson.type === 'Polygon' ? 'custom area' : drawn.geojson.type}`
    if (mode === 'ga' && selectedGa) return `${selectedGa.name} · ${gaState || 'state'} scope`
    if (mode === 'point' && point) return `Point ${point.lat.toFixed(4)}, ${point.lon.toFixed(4)} · ${point.radius} km`
    if (mode === 'state' && stateName) return selectedCity ? `${selectedCity.name} · ${stateName}` : stateName
    return 'No AOI selected'
  }, [mode, drawn, selectedGa, gaState, point, stateName, selectedCity])

  // The India view is a camera-only request; any new AOI choice supersedes it.
  useEffect(() => {
    setIndiaFocus(false)
  }, [mode, stateName, cityName, gaId, point, drawn])

  const focusBounds = useMemo<[number, number, number, number] | null>(() => {
    if (refFocus) return refFocus
    // Verified findings take over the camera so severity markers are visible
    // as soon as an investigation resolves.
    const verified = (visualResult?.findings ?? [])
      .map((finding) => ({ lat: finding.lat, lon: finding.lon }))
      .filter(
        (coord): coord is { lat: number; lon: number } =>
          Number.isFinite(coord.lat) && Number.isFinite(coord.lon),
      )
    if (verified.length) {
      const lats = verified.map((coord) => coord.lat)
      const lons = verified.map((coord) => coord.lon)
      return padBounds(
        [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
        0.2,
      )
    }
    if (mode === 'state' && selectedCity) {
      // About 20 km across: close enough for 3D building content to stream.
      return [
        selectedCity.lon - 0.1,
        selectedCity.lat - 0.08,
        selectedCity.lon + 0.1,
        selectedCity.lat + 0.08,
      ]
    }
    if (indiaFocus && geo.data?.features.length) {
      // Country extent from the stored official state boundaries, not a hand-typed box.
      const boxes = geo.data.features
        .map((item) => geometryBounds(item.geometry))
        .filter((box): box is [number, number, number, number] => Boolean(box))
      if (boxes.length) {
        return padBounds(
          [
            Math.min(...boxes.map((box) => box[0])),
            Math.min(...boxes.map((box) => box[1])),
            Math.max(...boxes.map((box) => box[2])),
            Math.max(...boxes.map((box) => box[3])),
          ],
          0.06,
        )
      }
    }
    if (mode === 'draw' && drawn) {
      const bounds = geometryBounds(drawn.geojson)
      return bounds ? padBounds(bounds, 0.25) : null
    }
    if (mode === 'point' && point) {
      const padLon = point.radius / 85
      const padLat = point.radius / 110
      return [point.lon - padLon, point.lat - padLat, point.lon + padLon, point.lat + padLat]
    }
    const targetState = mode === 'ga' ? gaState : stateName
    const feature = geo.data?.features.find((item) => (item.properties as { state?: string })?.state === targetState)
    const bounds = feature ? geometryBounds(feature.geometry) : null
    return bounds ? padBounds(bounds, 0.12) : null
  }, [mode, drawn, point, gaState, stateName, geo.data, selectedCity, visualResult, indiaFocus, refFocus])

  const aoiOverlay = useMemo(() => {
    if (mode === 'draw' && drawn) return { geojson: drawn.geojson, label: drawn.label }
    if (mode === 'point' && point) {
      return {
        geojson: circlePolygon(point.lon, point.lat, point.radius),
        label: `User-selected ${point.radius} km radius`,
      }
    }
    return null
  }, [mode, drawn, point])

  function toggleLayer(code: string) {
    setActiveLayers((current) =>
      current.includes(code) ? current.filter((item) => item !== code) : [...current, code],
    )
    setSelected(null)
    setAnalysisOpen(false)
  }

  function applyPoint() {
    const lat = Number(pointInput.lat)
    const lon = Number(pointInput.lon)
    const radius = Number(pointInput.radius)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radius)) {
      setNotice('Enter numeric coordinates and radius.')
      return
    }
    if (lat < 6 || lat > 38 || lon < 68 || lon > 98) {
      setNotice('Point must fall inside India (6–38°N, 68–98°E).')
      return
    }
    if (radius <= 0 || radius > 1000) {
      setNotice('Radius must be 1–1000 km.')
      return
    }
    setPoint({ lat, lon, radius })
    setMode('point')
    setDrawn(null)
    setSelected(null)
    setNotice(null)
  }

  async function runInvestigation() {
    if (!hasArea) {
      setNotice('Select an AOI first.')
      return
    }
    if (!periodStart || !periodEnd || periodStart > periodEnd) {
      setNotice('Start date must be on or before the end date.')
      return
    }
    setRunning(true)
    setNotice(null)
    try {
      const label = mode === 'draw' && drawn ? drawn.label : aoiLabel
      const payload: Record<string, unknown> = {
        infrastructure_code: 'natural_gas',
        gas_code: 'methane',
        evidence_mode: 'real',
        label,
        period_start: month ? `${month}-01` : periodStart,
        period_end: month ? monthEnd(month) : periodEnd,
      }
      if (mode === 'draw' && drawn) {
        payload.aoi = drawn.geojson
        payload.aoi_type = drawn.kind
      } else if (mode === 'point' && point) {
        payload.lat = point.lat
        payload.lon = point.lon
        payload.radius_km = point.radius
      } else if (mode === 'ga' && gaId) {
        payload.ga_id = gaId
        payload.state = gaState
      } else if (stateName) {
        payload.state = stateName
      }
      const result = await postApi<InvestigationDetail>('/investigations', payload)
      setSelected(null)
      setAnalysisOpen(false)
      setAnalysisOverride(null)
      setVisualResult(result)
      setResultsOpen(false)
      setFlyNonce((value) => value + 1)
      setNotice(
        result.findings.length
          ? `${result.investigation.id} ready · ${result.findings.length} verified finding${result.findings.length === 1 ? '' : 's'} on the globe`
          : `${result.investigation.id} · no verified anomalies found for this investigation`,
      )
    } catch (error) {
      setNotice((error as Error).message)
    } finally {
      setRunning(false)
    }
  }

  const availableCount = (catalog.data?.layers ?? []).filter((layer) => layer.available).length
  const layerState = (layer: LayerDefinition): LayerUiState => {
    if (!activeLayers.includes(layer.code)) {
      return ({ available: 'AVAILABLE', partially_available: 'PARTIALLY_AVAILABLE', unavailable: 'UNAVAILABLE', provider_error: 'PROVIDER_ERROR',
                stale: 'STALE_DATA', limited: 'PARTIALLY_AVAILABLE' } as const)[layer.status] ?? 'UNAVAILABLE'
    }
    if (loadingLayers.includes(layer.code)) return 'LOADING'
    if (featureErrors[layer.code]) return 'PROVIDER_ERROR'
    if (layer.render_kind === 'imagery') return rasterByLayer[layer.code] ? 'AVAILABLE' : 'LOADING'
    if (layer.render_kind !== 'vectors' && !areaQuery) return 'SELECT_AREA'
    const fc = featuresByLayer[layer.code]
    if (!fc) return 'LOADING'
    if (!fc.metadata.matched) return 'NO_DATA_IN_AOI'
    return layer.status === 'stale' ? 'STALE_DATA' : layer.status === 'partially_available' ? 'PARTIALLY_AVAILABLE' : 'AVAILABLE'
  }
  const rasterSpecs = useMemo<RasterSpec[]>(
    () => activeLayers.filter((c) => rasterByLayer[c]).map((c) => ({ code: c, url: rasterByLayer[c].tile_url!, alpha: c === 'land_cover' ? 0.62 : 0.72 })),
    [activeLayers, rasterByLayer],
  )
  const activeCount = activeLayers.length
  const selectedLayer = selected
    ? catalog.data?.layers.find((layer) => layer.code === selected.layer)
    : null

  // Nothing is coloured by severity before a completed investigation.
  const flaggedCount = visualResult?.findings.length ?? 0

  const globeFindings = useMemo<GlobeFinding[]>(() => {
    if (!visualResult) return []
    return visualResult.findings
      .filter(
        (finding): finding is typeof finding & { lat: number; lon: number } =>
          Number.isFinite(finding.lat) && Number.isFinite(finding.lon),
      )
      .map((finding) => ({
        id: `${finding.investigation_id}:${finding.finding_ref}`,
        findingRef: finding.finding_ref,
        investigationId: finding.investigation_id,
        lat: finding.lat,
        lon: finding.lon,
        severity: finding.risk_level,
        value: finding.observed_value,
        baseline: finding.baseline_value,
        unit: finding.unit ?? 'ppb',
        observedAt: finding.observed_at,
        score: finding.evidence?.anomaly_score ?? null,
        gasName: finding.gas_name ?? 'Methane',
        label: finding.location_label ?? finding.state ?? finding.investigation_id,
        properties: {},
      }))
  }, [visualResult])

  // A new AOI, period or layer context invalidates previous findings.
  useEffect(() => {
    setVisualResult(null)
    setResultsOpen(false)
    setAnalysisOverride(null)
    setAnalysisOpen(false)
    setSelected(null)
    setPlumeGlobe(null)
    setRefFocus(null)
  }, [stateName, cityName, gaId, point, drawn, month, periodStart, periodEnd])

  const analysisRecord = useMemo<AnomalyRecord | null>(() => {
    if (!selected) return null
    if (selected.kind === 'finding') {
      const finding = visualResult?.findings.find(
        (item) => item.finding_ref === String(selected.finding_ref ?? ''),
      )
      if (!finding || !Number.isFinite(finding.lat) || !Number.isFinite(finding.lon)) return null
      const evidence = finding.evidence ?? {}
      return {
        id: finding.finding_ref,
        layerCode: 's5p_ch4',
        layerName: finding.source_name,
        lat: finding.lat as number,
        lon: finding.lon as number,
        value: finding.observed_value,
        unit: finding.unit ?? 'ppb',
        period: finding.observed_at ? finding.observed_at.slice(0, 7) : null,
        observationDate: finding.observed_at,
        percentile: evidence.anomaly_percentile ?? null,
        band: finding.risk_level.toLowerCase() === 'low' ? 'no significant anomaly' : 'anomaly',
        score: evidence.anomaly_score ?? null,
        uncertainty: evidence.uncertainty_ppb ?? null,
        quality: evidence.quality_flag ?? finding.data_quality ?? null,
        limitations: finding.limitations || null,
        locationLabel: finding.location_label,
        state: finding.state,
        modelName: evidence.model_name ?? catalog.data?.model?.name ?? null,
        modelVersion: evidence.model_version ?? catalog.data?.model?.version ?? null,
        algorithm: evidence.model_algorithm ?? catalog.data?.model?.algorithm ?? null,
        baseline: finding.baseline_value,
        spatialDeviation: evidence.spatial_deviation_ppb ?? null,
        temporalZ: evidence.temporal_z ?? null,
        corroboration: evidence.carbon_mapper_corroboration ?? [],
        investigationId: finding.investigation_id,
        findingRef: finding.finding_ref,
        severity: finding.risk_level,
        gasName: finding.gas_name ?? 'Methane',
      }
    }
    const lat = Number(selected.lat)
    const lon = Number(selected.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    const value = Number(selected.value)
    const layerCode = String(selected.layer ?? '')
    const model = catalog.data?.model
    return {
      id: String(selected.id ?? `${layerCode}-${lat.toFixed(3)}-${lon.toFixed(3)}`),
      layerCode,
      layerName: selectedLayer?.name ?? layerCode,
      lat,
      lon,
      value: Number.isFinite(value) ? value : null,
      unit: String(selected.unit ?? selectedLayer?.unit ?? ''),
      period: selected.period ? String(selected.period) : null,
      observationDate: selected.observation_date ? String(selected.observation_date) : null,
      percentile:
        selected.model_percentile !== null && selected.model_percentile !== undefined
          ? Number(selected.model_percentile)
          : null,
      band: selected.model_band ? String(selected.model_band) : null,
      score:
        selected.model_score !== null && selected.model_score !== undefined
          ? Number(selected.model_score)
          : null,
      uncertainty:
        selected.uncertainty !== null && selected.uncertainty !== undefined
          ? Number(selected.uncertainty)
          : null,
      quality: selected.quality_flag
        ? String(selected.quality_flag)
        : selected.quality
          ? String(selected.quality)
          : null,
      limitations: selectedLayer?.limitations ?? null,
      state: selected.state ? String(selected.state) : null,
      modelName: model?.name ?? null,
      modelVersion: model?.version ?? null,
      algorithm: model?.algorithm ?? null,
    }
  }, [selected, selectedLayer, catalog.data?.model, visualResult])

  const analysisPanel = analysisOverride ?? (analysisOpen ? analysisRecord : null)
  const reopenRecord = analysisOverride ?? analysisRecord

  return (
    <div
      className="gg-explore gg-dark relative h-[100dvh] min-h-[560px] w-full overflow-hidden"
      style={{
        '--map-top': '68px',
        '--map-left': areaOpen && wide ? '324px' : '12px',
        '--map-right': layersOpen && wide ? '324px' : '12px',
        '--map-bottom': '132px',
      } as CSSProperties}
    >
      <aside
        data-testid="area-panel"
        aria-label="Area of interest"
        aria-hidden={!areaOpen}
        className={`glass-strong absolute left-3 top-[68px] z-30 flex max-h-[calc(100dvh-200px)] w-[300px] max-w-[calc(100vw-24px)] flex-col overflow-y-auto rounded-2xl scroll-thin transition-[opacity,transform,visibility] duration-200 ${
          areaOpen ? 'visible opacity-100' : 'invisible -translate-x-3 opacity-0'
        }`}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line/70 bg-white/90 px-4 py-2.5 backdrop-blur-xl">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-ink"><MapPin size={15} className="text-forest-600" aria-hidden />Area of interest</span>
          <button type="button" className="icon-btn h-7 w-7" aria-label="Hide area panel" onClick={() => setAreaOpen(false)}>
            <PanelLeftClose size={15} />
          </button>
        </div>

        <div className="border-b border-line p-2.5">
          <div className="relative">
            <div className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2 focus-within:border-forest-300">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="shrink-0 text-muted/80" aria-hidden>
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.6-3.6" strokeLinecap="round" />
              </svg>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || searchHits.length === 0) return
                  event.preventDefault()
                  chooseSearchHit(searchHits[0])
                }}
                placeholder="Search state, GA or 23.02,72.57"
                className="h-8 min-w-0 flex-1 bg-transparent text-[11px] text-ink outline-none placeholder:text-muted/80"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} className="text-[11px] text-muted/80 hover:text-ink/80" aria-label="Clear search"><XIcon size={14} /></button>
              )}
            </div>
            {searchHits.length > 0 && (
              <div className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-line bg-white/85 shadow-float backdrop-blur-xl">
                {searchHits.map((hit) => (
                  <button
                    key={hit.key}
                    type="button"
                    onClick={() => chooseSearchHit(hit)}
                    className="flex w-full items-center justify-between gap-2 border-b border-line px-2.5 py-1.5 text-left last:border-b-0 hover:bg-mist"
                  >
                    <span className="min-w-0 truncate text-[11px] text-ink">{hit.label}</span>
                    <span className="shrink-0 text-[11px] font-medium text-muted">{hit.detail}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-4 gap-1 border-b border-line p-2">
          {(['state', 'ga', 'point', 'draw'] as AreaMode[]).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                setMode(item)
                if (item === 'point' && !point) {
                  const lat = Number(pointInput.lat)
                  const lon = Number(pointInput.lon)
                  const radius = Number(pointInput.radius)
                  if (
                    Number.isFinite(lat) &&
                    Number.isFinite(lon) &&
                    Number.isFinite(radius) &&
                    lat >= 6 &&
                    lat <= 38 &&
                    lon >= 68 &&
                    lon <= 98 &&
                    radius > 0 &&
                    radius <= 1000
                  ) {
                    setPoint({ lat, lon, radius })
                  }
                }
                if (item !== 'draw') setDrawMode(null)
                setSelected(null)
              }}
              className={`rounded-md px-1 py-1.5 text-[11px] font-medium capitalize transition ${
                mode === item ? 'bg-forest-50 text-forest-700' : 'text-muted hover:bg-mist hover:text-ink/80'
              }`}
            >
              {item === 'ga' ? 'GA' : item}
            </button>
          ))}
        </div>

        <div className="space-y-3.5 px-4 py-4">
          {mode === 'state' && (
            <label className="block">
              <span className="text-[11px] font-medium text-muted">State boundary</span>
              <select
                value={stateName}
                onChange={(event) => {
                  setStateName(event.target.value)
                  setCityName('')
                  setSelected(null)
                }}
                className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 text-[12px] text-ink outline-none focus:border-forest-300"
              >
                <option value="">Select a state…</option>
                {states.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name} · {item.ga_count} GAs
                  </option>
                ))}
              </select>
            </label>
          )}

          {mode === 'state' && citiesForState.length > 0 && (
            <div className="space-y-1.5">
            {(districtApi.data?.districts.length ?? 0) > 1 && (
              <label className="block">
                <span className="text-[11px] font-medium text-muted">District · filters the city list</span>
                <select
                  value={district}
                  onChange={(event) => setDistrict(event.target.value)}
                  className="mt-1 h-7 w-full rounded-md border border-line bg-white px-2 text-[11px] text-ink outline-none focus:border-forest-300"
                  data-testid="district-select"
                  aria-label="District"
                >
                  <option value="">All {districtApi.data!.districts.length} districts</option>
                  {districtApi.data!.districts.map((d) => (
                    <option key={d.name} value={d.name}>{d.name} · {d.towns}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="block">
              <span className="text-[11px] font-medium text-muted">City · zoom only</span>
              <span className="ml-1 font-mono text-[10px] text-muted/80" data-testid="city-count">
                {citiesForState.length.toLocaleString('en-IN')} {cityApi.data?.cities.length ? 'cities & towns (GeoNames)' : 'capital only (city list unavailable)'}
              </span>
              {citiesForState.length > 12 && (
                <input
                  value={cityFilter}
                  onChange={(event) => setCityFilter(event.target.value)}
                  placeholder="Filter cities…"
                  className="mt-1 h-7 w-full rounded-md border border-line bg-white px-2 text-[11px] text-ink outline-none placeholder:text-muted/80 focus:border-forest-300"
                  data-testid="city-filter"
                />
              )}
              <select
                data-testid="city-select"
                value={cityName}
                onChange={(event) => {
                  setCityName(event.target.value)
                  setSelected(null)
                }}
                className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 text-[12px] text-ink outline-none focus:border-forest-300"
              >
                <option value="">Whole state</option>
                {visibleCities.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.name}{item.population ? ` · ${item.population >= 100000 ? `${Math.round(item.population / 1000).toLocaleString('en-IN')}k` : item.population.toLocaleString('en-IN')}` : ''}
                  </option>
                ))}
              </select>
            </label>
            </div>
          )}

          {mode === 'ga' && (
            <label className="block">
              <span className="text-[11px] font-medium text-muted">Geographical area</span>
              <select
                value={gaId}
                onChange={(event) => {
                  setGaId(event.target.value)
                  setSelected(null)
                }}
                className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 text-[12px] text-ink outline-none focus:border-forest-300"
              >
                <option value="">Select a verified GA…</option>
                {gas.map((item) => (
                  <option key={item.ga_id} value={item.ga_id}>
                    {item.name} · {item.primary_state ?? item.states[0] ?? '—'}
                  </option>
                ))}
              </select>
            </label>
          )}

          {mode === 'point' && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[11px] font-medium text-muted">Latitude</span>
                  <input
                    value={pointInput.lat}
                    onChange={(event) => setPointInput((current) => ({ ...current, lat: event.target.value }))}
                    className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 font-mono text-[11px] text-ink outline-none focus:border-forest-300"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] font-medium text-muted">Longitude</span>
                  <input
                    value={pointInput.lon}
                    onChange={(event) => setPointInput((current) => ({ ...current, lon: event.target.value }))}
                    className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 font-mono text-[11px] text-ink outline-none focus:border-forest-300"
                  />
                </label>
              </div>
              <label className="block">
                <span className="text-[11px] font-medium text-muted">Radius (km)</span>
                <input
                  value={pointInput.radius}
                  onChange={(event) => setPointInput((current) => ({ ...current, radius: event.target.value }))}
                  className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 font-mono text-[11px] text-ink outline-none focus:border-forest-300"
                />
              </label>
              <button type="button" className="btn h-8 w-full border-forest-200 bg-forest-50 text-[11px] text-forest-700 hover:bg-forest-50" onClick={applyPoint}>
                Set point
              </button>
            </div>
          )}

          {mode === 'draw' && (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-muted">Draw on the globe</div>
              {(Object.keys(DRAWN_LABELS) as DrawMode[]).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => {
                    setDrawMode(item)
                    setNotice(
                      item === 'polygon'
                        ? 'Click vertices · right-click to finish'
                        : item === 'rectangle'
                          ? 'Click two corners · right-click to cancel'
                          : 'Click centre, then rim',
                    )
                  }}
                  className={`flex h-8 w-full items-center justify-between rounded-md border px-2.5 text-[11px] transition ${
                    drawMode === item
                      ? 'border-amber-300 bg-amber-50 text-amber-700'
                      : 'border-line text-ink/80 hover:border-slate-300 hover:text-ink'
                  }`}
                >
                  <span>{DRAWN_LABELS[item]}</span>
                  <span className="font-mono text-[10.5px] uppercase tracking-[0.06em]">{drawMode === item ? 'drawing…' : 'draw'}</span>
                </button>
              ))}
              {drawn && (
                <button
                  type="button"
                  className="btn h-8 w-full border-line bg-mist/70 text-[11px] text-ink/80 hover:bg-mist"
                  onClick={() => {
                    setDrawn(null)
                    setSelected(null)
                    setNotice('Custom AOI cleared.')
                  }}
                >
                  Clear drawn AOI
                </button>
              )}
              {drawMode && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-center font-mono text-[10.5px] uppercase tracking-[0.06em] text-amber-700">
                  {drawMode === 'polygon' ? 'Click vertices · right-click to finish' : 'Click two points · Esc to cancel'}
                </div>
              )}
            </div>
          )}

          <div className="border-t border-line pt-3">
            <label className="block">
              <span className="text-[11px] font-medium text-muted">Layer month</span>
              <select
                value={month}
                onChange={(event) => {
                  setMonth(event.target.value)
                  setPlaying(false)
                  setSelected(null)
                }}
                className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 text-[12px] text-ink outline-none focus:border-forest-300"
              >
                <option value="">All integrated months</option>
                {[...months].reverse().map((item) => (
                  <option key={item} value={item}>
                    {monthLabel(item)}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="text-[11px] font-medium text-muted">Start date</span>
                <input
                  type="date"
                  value={periodStart}
                  max={periodEnd}
                  onChange={(event) => setPeriodStart(event.target.value)}
                  className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 font-mono text-[11.5px] text-ink outline-none focus:border-forest-300"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-medium text-muted">End date</span>
                <input
                  type="date"
                  value={periodEnd}
                  min={periodStart}
                  onChange={(event) => setPeriodEnd(event.target.value)}
                  className="mt-1 h-8 w-full rounded-md border border-line bg-white px-2 font-mono text-[11.5px] text-ink outline-none focus:border-forest-300"
                />
              </label>
            </div>
          </div>

          

          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1 rounded-md border border-line bg-mist/60 px-2 py-1.5">
              <div className="text-[11px] font-medium text-muted">Selected area</div>
              <div className="truncate text-[11.5px] font-medium text-ink" title={aoiLabel}>
                {aoiLabel}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFlyNonce((value) => value + 1)}
              disabled={!focusBounds}
              aria-label="Zoom to selected area"
              title="Zoom to selected area"
              className="btn h-9 w-9 border-line bg-mist/70 p-0 text-[12px] text-ink/80 hover:bg-mist disabled:opacity-35"
            >
              ⤢
            </button>
          </div>

          <div className="sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-line/70 bg-white/90 p-3 backdrop-blur-xl" data-testid="investigate-dock">
            <div className="seg mb-2 flex w-full" role="group" aria-label="Investigation data">
              <button type="button" aria-pressed={source === 'live'} onClick={() => setSource('live')} className={`seg-item flex-1 ${source === 'live' ? 'seg-item-active' : ''}`} title="Fetch the newest Sentinel-5P observations and run the trained model">
                Latest data
              </button>
              <button type="button" aria-pressed={source === 'archive'} onClick={() => setSource('archive')} className={`seg-item flex-1 ${source === 'archive' ? 'seg-item-active' : ''}`} title="Score the stored 2024–2025 archive (HISTORICAL)">
                Archive 2024–25
              </button>
            </div>
            <button
              type="button"
              data-testid={source === 'live' ? 'explore-live' : 'explore-investigate'}
              onClick={() => {
                if (source === 'archive') {
                  runInvestigation()
                  return
                }
                const q = new URLSearchParams()
                if (mode === 'draw' && drawn) {
                  try { sessionStorage.setItem('gasguard.liveAoi', JSON.stringify({ geojson: drawn.geojson, label: drawn.label })) } catch { /* ignore */ }
                  q.set('aoi', 'session')
                } else if (mode === 'point' && point) {
                  q.set('lat', String(point.lat)); q.set('lon', String(point.lon)); q.set('r', String(Math.min(300, point.radius)))
                } else if (mode === 'ga' && gaId) q.set('ga', gaId)
                else if (selectedCity) { q.set('lat', String(selectedCity.lat)); q.set('lon', String(selectedCity.lon)); q.set('r', '30') }
                else if (stateName) q.set('state', stateName)
                navigate(`/live?${q.toString()}`)
            }}
              disabled={!hasArea || (source === 'archive' && running)}
              title={source === 'live' ? 'Fetch the newest Sentinel-5P observations for this area and run the trained model (Pipeline B)' : 'Score the stored 2024–2025 archive (HISTORICAL)'}
              className="btn btn-primary h-10 w-full text-[13px] font-semibold"
            >
              {running && source === 'archive' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : source === 'live' ? <Radar size={16} aria-hidden /> : <HistoryIcon size={16} aria-hidden />}
              {running && source === 'archive' ? 'Running…' : 'Investigate'}
            </button>
            <p className="mt-1.5 text-center text-[11px] text-muted">
              {source === 'live' ? 'Opens the live workstation with the newest observations.' : 'Historical archive — results are labelled HISTORICAL.'}
            </p>
            {!hasArea && <p className="mt-0.5 text-center text-[11px] text-muted/80">Choose an area first.</p>}
          </div>
        </div>
      </aside>

      <section className="absolute inset-0 z-0" aria-label="Map">
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center text-[12px] text-ink/80">
              Loading the 3D globe…
            </div>
          }
        >
          <CesiumGlobe
            geo={geo.data}
            layers={layerSpecs}
            rasters={rasterSpecs}
            findings={globeFindings}
            plume={plumeGlobe}
            aoi={aoiOverlay}
            drawMode={drawMode}
            focusBounds={focusBounds}
            flyNonce={flyNonce}
            onDraw={(geojson, kind) => {
              setDrawn({ geojson, kind, label: DRAWN_LABELS[kind] })
              setDrawMode(null)
              setNotice(`${DRAWN_LABELS[kind]} captured`)
            }}
            onDrawCancel={() => {
              setDrawMode(null)
              setNotice('Drawing cancelled')
            }}
            onPick={(properties) => {
              setSelected(properties)
              if (properties.kind === 'reference_detection') {
                const lat = Number(properties.lat)
                const lon = Number(properties.lon)
                if (Number.isFinite(lat) && Number.isFinite(lon)) {
                  // fly to the estimated plume origin (~50 km view: the location is uncertain by several km)
                  setRefFocus([lon - 0.25, lat - 0.2, lon + 0.25, lat + 0.2])
                  setFlyNonce((value) => value + 1)
                }
                return
              }
              if (properties.kind === 'finding') {
                const lat = Number(properties.lat)
                const lon = Number(properties.lon)
                if (Number.isFinite(lat) && Number.isFinite(lon)) {
                  setPlumeGlobe({
                    lat,
                    lon,
                    severity: String(properties.risk_level ?? 'low'),
                    label: String(properties.location_label ?? 'Anomaly'),
                  })
                }
              }
            }}
            onClearSelection={() => {
              setSelected(null)
              setAnalysisOpen(false)
              setPlumeGlobe(null)
            }}
          />
        </Suspense>

        <div className="pointer-events-none absolute inset-x-0 bottom-[132px] z-10 flex justify-center px-3 lg:bottom-auto lg:top-[68px] lg:px-[336px]">
          <div className="glass pointer-events-auto flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl py-1 pl-1 pr-1 text-[12px]">
            <button type="button" className={`icon-btn h-8 w-8 ${areaOpen ? 'icon-btn-active' : ''}`} aria-label={areaOpen ? 'Hide area panel' : 'Show area panel'} aria-pressed={areaOpen} onClick={() => setAreaOpen((v) => !v)}>
              <MapPin size={15} />
            </button>
            <span className="max-w-[220px] truncate pl-1 font-medium text-ink" title={aoiLabel}>
              {aoiLabel}
            </span>
            <span className="h-3 w-px bg-line" />
            <span className="text-muted">{month ? monthLabel(month) : 'All months'}</span>
            {visualResult && (
              <span className="rounded-full border border-line bg-mist/70 px-1.5 text-[11px] font-medium text-muted">
                {visualResult.findings.length} verified
              </span>
            )}
            {visualResult && (
              <button
                type="button"
                onClick={() => setResultsOpen(true)}
                className="rounded-lg bg-forest-600 px-2.5 py-1 text-[12px] font-semibold text-white transition hover:bg-forest-700"
              >
                Results <ArrowUpRight size={13} className="inline" aria-hidden />
              </button>
            )}
            <button type="button" className={`icon-btn h-8 w-8 ${layersOpen ? 'icon-btn-active' : ''}`} aria-label={layersOpen ? 'Hide layers panel' : 'Show layers panel'} aria-pressed={layersOpen} onClick={() => setLayersOpen((v) => !v)}>
              <LayersIcon size={15} />
            </button>
          </div>
        </div>

        {visualResult && visualResult.findings.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-[120px] z-10 flex justify-center px-3">
            <div className="glass rounded-xl px-3.5 py-2 text-center text-[12px] text-ink/80">
              No verified anomalies found for this investigation.
            </div>
          </div>
        )}

        {selected?.kind === 'reference_detection' && (
          <ReferenceDetectionCard properties={selected} onClose={() => { setSelected(null); setRefFocus(null) }} />
        )}

        {notice && (
          <div className="absolute bottom-[176px] left-1/2 z-20 max-w-[360px] -translate-x-1/2 rounded-xl border border-amber-200 bg-white/90 px-3 py-1.5 text-[12px] leading-snug text-amber-700 shadow-glass backdrop-blur-xl">
            {notice}
            <button type="button" className="ml-1.5 text-amber-700 hover:text-amber-700" onClick={() => setNotice(null)} aria-label="Dismiss notice"><XIcon size={14} /></button>
          </div>
        )}

      </section>

      <aside
        data-testid="layers-panel"
        aria-label="Evidence layers"
        aria-hidden={!layersOpen}
        className={`glass-strong absolute right-3 top-[68px] z-30 flex max-h-[calc(100dvh-200px)] w-[300px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl transition-[opacity,transform,visibility] duration-200 ${
          layersOpen ? 'visible opacity-100' : 'invisible translate-x-3 opacity-0'
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-ink"><LayersIcon size={15} className="text-forest-600" aria-hidden />Evidence layers</span>
          <span className="ml-auto text-[11px] font-medium text-muted">
            {activeCount} on · {availableCount} available
          </span>
          <button type="button" className="icon-btn h-7 w-7" aria-label="Hide layers panel" onClick={() => setLayersOpen(false)}>
            <PanelRightClose size={15} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
          {(catalog.data?.layers ?? []).map((layer) => {
            const collection = featuresByLayer[layer.code]
            return (
              <LayerRow
                key={layer.code}
                layer={layer}
                active={activeLayers.includes(layer.code)}
                expanded={expandedLayer === layer.code}
                matched={collection ? collection.metadata.matched : null}
                state={layerState(layer)}
                raster={rasterByLayer[layer.code] ?? null}
                error={featureErrors[layer.code] ?? null}
                onToggle={() => toggleLayer(layer.code)}
                onExpand={() => setExpandedLayer((current) => (current === layer.code ? null : layer.code))}
              />
            )
          })}
          {activeLayers.filter((code) => code.startsWith('pollutant_')).map((code) => {
            const md = featuresByLayer[code]?.metadata as unknown as
              | { period: string | null; unit: string; matched: number; legend: { min: number; max: number; ramp: string } }
              | undefined
            const fmtv = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(3))
            return (
              <div key={`legend-${code}`} className="border-b border-line px-2.5 py-2 text-[11px] text-ink/80" data-testid={`pollutant-legend-${code}`}>
                <div className="mb-1 flex justify-between text-[11px] font-medium text-muted">
                  <span>{catalog.data?.layers.find((l) => l.code === code)?.short ?? code}</span>
                  <span>{md ? `${md.period ?? '—'} · ${md.matched.toLocaleString('en-IN')} cells` : 'loading…'}</span>
                </div>
                {md && md.matched > 0 && (
                  <>
                    <div className="h-2 rounded" style={{ background: rampCss(md.legend.ramp) }} />
                    <div className="mt-0.5 flex justify-between font-mono text-[10px] text-muted">
                      <span>{fmtv(md.legend.min)}</span>
                      <span>{md.unit} · p2–p98</span>
                      <span>{fmtv(md.legend.max)}</span>
                    </div>
                  </>
                )}
                {md && !month && <p className="mt-1 text-[10.5px] text-muted/80">No month selected: showing the newest ingested month.</p>}
              </div>
            )
          })}
          {activeLayers.includes('tropomi_reference_plumes') && (
            <div className="border-b border-line px-2.5 py-2 text-[11px] text-ink/80" data-testid="reference-filter">
              <div className="mb-1 font-mono text-[10px] uppercase tracking-[0.08em] text-slate-700">Reference detections</div>
              <label className="flex items-center gap-1.5">
                <span className="text-muted">Source</span>
                <select
                  value={refSource}
                  onChange={(event) => setRefSource(event.target.value as '' | 'sron_weekly' | 'cams_hotspot')}
                  className="h-6 flex-1 rounded border border-line bg-white px-1 text-[11px] text-ink"
                  data-testid="reference-source-filter"
                >
                  <option value="">SRON + CAMS (de-duplicated)</option>
                  <option value="sron_weekly">SRON only</option>
                  <option value="cams_hotspot">CAMS only</option>
                </select>
              </label>
              <label className="mt-1 flex items-center gap-1.5">
                <span className="text-muted">Period</span>
                <select
                  value={refPeriod}
                  onChange={(event) => setRefPeriod(event.target.value)}
                  className="h-6 flex-1 rounded border border-line bg-white px-1 text-[11px] text-ink"
                  data-testid="reference-period-filter"
                >
                  <option value="">Follow layer month</option>
                  <option value="recent">Last 30 days</option>
                  {['2026', '2025', '2024', '2023'].map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </label>
              <p className="mt-1 text-[10.5px] text-muted/80">White points are external TROPOMI detections (SRON/CAMS), not GasGuard predictions. Click one to fly to it.</p>
            </div>
          )}
          {catalog.loading && <div className="px-4 py-6 text-center text-[11px] text-muted/80">Loading layers…</div>}
          {catalog.error && <div className="px-4 py-6 text-center text-[11px] text-red-700">{catalog.error}</div>}
          {Object.entries(featuresByLayer)
            .filter(([, fc]) => fc.metadata?.truncated)
            .map(([code, fc]) => (
              <div key={`trunc-${code}`} className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-700" data-testid="layer-truncated">
                {catalog.data?.layers.find((l) => l.code === code)?.name ?? code}: showing {fc.metadata.returned.toLocaleString('en-IN')} of{' '}
                {fc.metadata.matched.toLocaleString('en-IN')} records. Select a month or a smaller area to see all of them.
              </div>
            ))}
          {Object.entries(featureErrors).map(([code, error]) => (
            <div key={code} className="border-b border-line px-3 py-1.5 text-[11px] text-red-700">
              {code}: {error}
            </div>
          ))}
        </div>
      </aside>

      <div className="glass absolute inset-x-3 bottom-3 z-20 overflow-hidden rounded-2xl">
        <Timeline
          data={timeline.data}
          selected={month}
          playing={playing}
          onSelect={(value) => {
            setMonth(value)
            setPlaying(false)
            setSelected(null)
          }}
          onTogglePlay={() => {
            if (!playing && !month && months.length) setMonth(months[0])
            setPlaying((value) => !value)
          }}
          onStep={(delta) => {
            const list = timeline.data?.months?.length ? timeline.data.months : months
            if (!list.length) return
            setPlaying(false)
            const base = month ? list.indexOf(month) : list.length - 1
            const next = Math.min(list.length - 1, Math.max(0, base + delta))
            setMonth(list[next])
            setSelected(null)
          }}
          flagged={flaggedCount}
          pending={timeline.loading}
        />
      </div>

      {resultsOpen && visualResult && (
        <ErrorBoundary label="Visual results" resetKey={visualResult.investigation.id}>
          <VisualResults
            detail={visualResult}
            geo={geo.data}
            onClose={() => setResultsOpen(false)}
            onOpen3D={(record) => {
              setResultsOpen(false)
              if (Number.isFinite(record.lat) && Number.isFinite(record.lon)) {
                setPlumeGlobe({
                  lat: record.lat,
                  lon: record.lon,
                  severity: record.severity ?? 'low',
                  label: record.locationLabel ?? 'Anomaly',
                })
              }
            }}
          />
        </ErrorBoundary>
      )}

      {plumeGlobe && (
        <div className="absolute bottom-4 left-1/2 z-[1100] flex -translate-x-1/2 items-center gap-2 rounded-md border border-line bg-white/85 px-3 py-1.5 text-[11.5px] shadow-lg backdrop-blur-xl" data-testid="ground-view-bar">
          <span className="rounded border border-violet-300 bg-violet-50 px-1.5 font-mono text-[10.5px] uppercase text-violet-700">Historical</span>
          <span className="h-2 w-2 rounded-full" style={{ background: ({ critical: '#dc2626', high: '#f97316', moderate: '#eab308' } as Record<string, string>)[plumeGlobe.severity.toLowerCase()] ?? '#3b82f6' }} />
          <span className="max-w-[260px] truncate text-ink">Ground view · {plumeGlobe.label}</span>
          {selected?.kind === 'finding' && Number.isFinite(Number(selected.value)) && (
            <span className="font-mono text-ink" data-testid="ground-view-value">
              {Number.isInteger(Number(selected.value)) ? Number(selected.value).toLocaleString('en-IN') : Number(selected.value).toFixed(2)} {String(selected.unit ?? 'ppb')}
            </span>
          )}
          <span className="text-muted">illustrative plume · radial (no wind for archive months)</span>
          <button type="button" className="ml-1 rounded border border-slate-300 px-1.5 py-0.5 text-ink/80 hover:bg-mist" onClick={() => { setPlumeGlobe(null); setSelected(null) }}>Exit</button>
        </div>
      )}
    </div>
  )
}
