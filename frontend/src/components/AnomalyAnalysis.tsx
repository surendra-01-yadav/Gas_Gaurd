import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useApi, type LayerFeatureCollection } from '../api'
import AnomalyVolume, { COLOR_STOPS, cssAt, type AnomalyPoint } from './AnomalyVolume'
import ErrorBoundary from './ErrorBoundary'

export interface AnomalyRecord {
  id: string | number
  layerCode: string
  layerName: string
  lat: number
  lon: number
  value: number | null
  unit: string
  period?: string | null
  observationDate?: string | null
  percentile?: number | null
  band?: string | null
  score?: number | null
  uncertainty?: number | null
  quality?: string | null
  limitations?: string | null
  locationLabel?: string | null
  state?: string | null
  modelName?: string | null
  modelVersion?: string | null
  algorithm?: string | null
  baseline?: number | null
  spatialDeviation?: number | null
  temporalZ?: number | null
  corroboration?: {
    external_id?: string | null
    observation_date?: string
    lat?: number
    lon?: number
    value?: number
    unit?: string
  }[]
  investigationId?: string | null
  findingRef?: string | null
  severity?: string | null
  gasName?: string | null
}

interface Props {
  anomaly: AnomalyRecord
  onClose: () => void
  onGlobeView?: () => void
}

const SEVERITY_HEX: Record<string, string> = {
  low: '#22d3ee',
  moderate: '#eab308',
  high: '#f97316',
  critical: '#ef4444',
}

function featureCoordinate(geometry: unknown, properties: Record<string, unknown>): [number, number] | null {
  if (geometry && typeof geometry === 'object') {
    const candidate = geometry as { type?: string; coordinates?: unknown }
    if (candidate.type === 'Point' && Array.isArray(candidate.coordinates)) {
      const [lon, lat] = candidate.coordinates as number[]
      if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat]
    }
  }
  const lon = Number(properties.lon)
  const lat = Number(properties.lat)
  if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat]
  return null
}

function valueOrDash(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? value.toLocaleString('en-IN') : value.toFixed(digits)
}

function signedValue(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '−' : ''
  return `${sign}${Math.abs(value).toFixed(digits)}`
}

function isPositiveAnomalyBand(band: string | null | undefined): boolean {
  const value = (band ?? '').toLowerCase()
  if (!value) return false
  if (value.includes('no significant') || value.includes('low outlier')) return false
  return value.includes('anomaly') || value.includes('elevated')
}

function Toggle({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-7 items-center gap-1.5 rounded-md border px-2 font-mono text-[10.5px] uppercase tracking-[0.06em] transition ${
        active
          ? 'border-forest-200 bg-forest-50 text-forest-700'
          : 'border-line bg-white/85 text-muted hover:border-slate-300 hover:text-ink'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-300' : 'bg-mist'}`} />
      {children}
    </button>
  )
}

function Row({ label, value, accent }: { label: string; value: ReactNode; accent?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-[7px] last:border-b-0">
      <span className="text-[11.5px] text-muted/80">{label}</span>
      <span className={`font-mono text-[11px] tabular-nums ${accent ? 'text-amber-700' : 'text-ink'}`}>{value}</span>
    </div>
  )
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line py-1.5 last:border-b-0">
      <span className="text-[11px] text-muted/80">{label}</span>
      <span className="max-w-[62%] text-right font-mono text-[11.5px] leading-snug text-ink">{value}</span>
    </div>
  )
}

function MiniMap({ points, selectedId }: { points: AnomalyPoint[]; selectedId: string | number | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const cssW = canvas.clientWidth || 268
    const cssH = canvas.clientHeight || 150
    canvas.width = cssW * dpr
    canvas.height = cssH * dpr
    const context = canvas.getContext('2d')
    if (!context) return
    context.scale(dpr, dpr)
    context.fillStyle = '#03100b'
    context.fillRect(0, 0, cssW, cssH)
    context.strokeStyle = 'rgba(120,180,150,0.12)'
    context.lineWidth = 1
    for (let x = 0; x <= cssW; x += cssW / 6) {
      context.beginPath()
      context.moveTo(x, 0)
      context.lineTo(x, cssH)
      context.stroke()
    }
    for (let y = 0; y <= cssH; y += cssH / 4) {
      context.beginPath()
      context.moveTo(0, y)
      context.lineTo(cssW, y)
      context.stroke()
    }
    if (!points.length) return
    const lats = points.map((point) => point.lat)
    const lons = points.map((point) => point.lon)
    const values = points.map((point) => point.value)
    const minLat = Math.min(...lats)
    const maxLat = Math.max(...lats)
    const minLon = Math.min(...lons)
    const maxLon = Math.max(...lons)
    const latSpan = maxLat - minLat || 0.01
    const lonSpan = maxLon - minLon || 0.01
    const min = Math.min(...values)
    const span = Math.max(...values) - min || 1
    const pad = 16
    const px = (lon: number) => pad + ((lon - minLon) / lonSpan) * (cssW - pad * 2)
    const py = (lat: number) => cssH - pad - ((lat - minLat) / latSpan) * (cssH - pad * 2)
    for (const point of points) {
      const ratio = (point.value - min) / span
      const flagged = isPositiveAnomalyBand(point.band)
      const size = 5 + ratio * 7
      context.fillStyle = `${cssAt(ratio)}${flagged ? 'E6' : '59'}`
      context.fillRect(px(point.lon) - size / 2, py(point.lat) - size / 2, size, size)
    }
    const selected = points.find((point) => String(point.id) === String(selectedId))
    if (selected) {
      context.strokeStyle = '#fbbf24'
      context.lineWidth = 1.6
      context.strokeRect(px(selected.lon) - 8, py(selected.lat) - 8, 16, 16)
    }
  }, [points, selectedId])

  return (
    <div className="relative">
      <canvas ref={canvasRef} className="h-[150px] w-full rounded-md border border-line" aria-label="Methane enhancement mini map" />
      <span className="absolute bottom-1.5 left-2 font-mono text-[7.5px] uppercase tracking-[0.12em] text-muted">
        Methane enhancement
      </span>
    </div>
  )
}

export default function AnomalyAnalysis({ anomaly, onClose, onGlobeView }: Props) {
  const defaultMonth = (anomaly.period || anomaly.observationDate || '').slice(0, 7)
  const [month, setMonth] = useState(defaultMonth)
  const [selectedId, setSelectedId] = useState<string | number>(anomaly.id)
  const [showFootprint, setShowFootprint] = useState(true)
  const [showObservations, setShowObservations] = useState(true)
  const [showVolume, setShowVolume] = useState(true)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [resetNonce, setResetNonce] = useState(0)

  useEffect(() => {
    setMonth(defaultMonth)
    setSelectedId(anomaly.id)
    setDetailsOpen(false)
  }, [anomaly.id, defaultMonth])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const nearbyPath = month
    ? `/layers/${anomaly.layerCode}?lat=${anomaly.lat}&lon=${anomaly.lon}&radius_km=180&period_start=${month}&period_end=${month}&limit=500`
    : null
  const nearby = useApi<LayerFeatureCollection>(nearbyPath)

  const points = useMemo<AnomalyPoint[]>(() => {
    const list: AnomalyPoint[] = []
    const seen = new Set<string>()
    for (const feature of nearby.data?.features ?? []) {
      const properties = feature.properties as Record<string, unknown>
      const coordinate = featureCoordinate(feature.geometry, properties)
      const value = Number(properties.value)
      if (!coordinate || !Number.isFinite(value)) continue
      const id = (properties.id as string | number | undefined) ?? feature.id
      seen.add(String(id))
      list.push({
        id,
        lat: coordinate[1],
        lon: coordinate[0],
        value,
        unit: String(properties.unit ?? anomaly.unit),
        observationDate: (properties.observation_date as string | null) ?? null,
        percentile: properties.model_percentile as number | null,
        band: properties.model_band as string | null,
        uncertainty: properties.uncertainty as number | null,
        quality: (properties.quality_flag as string | null) ?? (properties.quality as string | null),
        source: anomaly.layerName,
      })
    }
    if (anomaly.value !== null && !seen.has(String(anomaly.id))) {
      list.push({
        id: anomaly.id,
        lat: anomaly.lat,
        lon: anomaly.lon,
        value: anomaly.value,
        unit: anomaly.unit,
        observationDate: anomaly.observationDate ?? null,
        percentile: anomaly.percentile ?? null,
        band: anomaly.band ?? null,
        uncertainty: anomaly.uncertainty ?? null,
        quality: anomaly.quality ?? null,
        source: anomaly.layerName,
      })
    }
    return list
  }, [nearby.data, anomaly])

  const center = useMemo(() => ({ lat: anomaly.lat, lon: anomaly.lon }), [anomaly.lat, anomaly.lon])
  const activePoint =
    points.find((point) => String(point.id) === String(selectedId)) ??
    points.find((point) => String(point.id) === String(anomaly.id)) ??
    null
  const values = points.map((point) => point.value)
  const minValue = values.length ? Math.min(...values) : null
  const maxValue = values.length ? Math.max(...values) : null
  const gradient = COLOR_STOPS.map(([stop, color]) => `${color} ${Math.round(stop * 100)}%`).join(', ')
  const flagged = isPositiveAnomalyBand(anomaly.band)
  const flaggedCells = points.filter((point) => isPositiveAnomalyBand(point.band)).length
  const status = flagged ? 'ANOMALY DETECTED' : points.length ? 'NO ANOMALY DETECTED' : 'INSUFFICIENT EVIDENCE'
  const statusClass = flagged
    ? 'border-red-200 bg-red-50 text-red-700'
    : points.length
      ? 'border-forest-200 bg-forest-50 text-forest-700'
      : 'border-slate-300 bg-mist/70 text-muted'
  const deviation =
    activePoint && anomaly.baseline !== null && anomaly.baseline !== undefined
      ? activePoint.value - anomaly.baseline
      : null

  return createPortal(
    <div className="fixed inset-0 z-[1200] flex flex-col bg-white text-ink">
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-white/85 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 items-center gap-1.5 rounded-md border border-line bg-mist/70 px-2 text-[11.5px] text-ink/80 transition hover:border-slate-300 hover:text-ink"
          >
            <span aria-hidden>←</span> Back
          </button>
          <span className="truncate text-[12.5px] font-semibold tracking-tight text-ink">Anomaly Analysis</span>
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.1em] ${statusClass}`}
          >
            {status}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="month"
            aria-label="Observation month"
            min="2024-01"
            max="2025-12"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
            className="h-7 w-[118px] rounded border border-line bg-white px-1.5 font-mono text-[11px] text-ink outline-none focus:border-forest-300"
          />
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted/80 transition hover:bg-mist hover:text-ink"
            aria-label="Close anomaly analysis"
          >
            ✕
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="flex max-h-[46vh] w-full shrink-0 flex-col overflow-y-auto border-b border-line bg-white/85 px-3 py-3 scroll-thin md:max-h-none md:w-[300px] md:border-b-0 md:border-r">
          <MiniMap points={points} selectedId={selectedId} />

          <div className="mt-3">
            <Row label="Location" value={anomaly.locationLabel ?? anomaly.state ?? anomaly.layerName} />
            <Row
              label="Coordinates"
              value={`${anomaly.lat.toFixed(4)}°, ${anomaly.lon.toFixed(4)}°`}
            />
            <Row label="Date" value={activePoint?.observationDate ?? anomaly.observationDate ?? month ?? '—'} />
            <Row
              label="Gas"
              value={anomaly.gasName ?? 'Methane (CH₄)'}
            />
            <Row
              label="Severity"
              value={
                anomaly.severity ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ background: SEVERITY_HEX[anomaly.severity.toLowerCase()] ?? '#94a3b8' }}
                    />
                    {anomaly.severity}
                  </span>
                ) : (
                  '—'
                )
              }
            />
            <Row
              label="CH₄ (observed)"
              accent={flagged}
              value={
                activePoint
                  ? `${valueOrDash(activePoint.value)} ${activePoint.unit}`
                  : '—'
              }
            />
            <Row
              label="Baseline"
              value={anomaly.baseline === null || anomaly.baseline === undefined ? '—' : `${valueOrDash(anomaly.baseline)} ${anomaly.unit}`}
            />
            <Row
              label="Deviation"
              accent={deviation !== null && deviation > 0}
              value={deviation === null ? '—' : `${signedValue(deviation)} ${anomaly.unit}`}
            />
            <Row
              label="Anomaly score"
              value={anomaly.score === null || anomaly.score === undefined ? '—' : anomaly.score.toFixed(4)}
            />
            <Row label="Flagged cells" value={String(flaggedCells)} />
          </div>

          <button
            type="button"
            onClick={() => setDetailsOpen((value) => !value)}
            aria-expanded={detailsOpen}
            className="mt-2 flex h-7 items-center justify-between rounded-md border border-line px-2 text-[11px] text-muted transition hover:text-ink"
          >
            Details <span aria-hidden>{detailsOpen ? '▴' : '▾'}</span>
          </button>

          {detailsOpen && (
            <div className="mt-1.5 rounded-md border border-line px-2.5 py-1.5">
              <Field label="Dataset" value={anomaly.layerName} />
              <Field label="Period" value={anomaly.period ?? month ?? '—'} />
              {anomaly.state && <Field label="State" value={anomaly.state} />}
              {anomaly.baseline !== null && anomaly.baseline !== undefined && (
                <Field label="Spatial baseline" value={`${valueOrDash(anomaly.baseline)} ${anomaly.unit}`} />
              )}
              {anomaly.spatialDeviation !== null && anomaly.spatialDeviation !== undefined && (
                <Field label="Spatial deviation" value={`${signedValue(anomaly.spatialDeviation)} ${anomaly.unit}`} />
              )}
              {anomaly.temporalZ !== null && anomaly.temporalZ !== undefined && (
                <Field label="Temporal z-score" value={signedValue(anomaly.temporalZ)} />
              )}
              <Field label="Severity band" value={anomaly.band ?? '—'} />
              <Field
                label="Uncertainty"
                value={
                  activePoint?.uncertainty === null || activePoint?.uncertainty === undefined
                    ? '—'
                    : `±${activePoint.uncertainty.toFixed(2)} ${activePoint.unit}`
                }
              />
              <Field label="Quality" value={activePoint?.quality ?? '—'} />
              <Field label="Model" value={`${anomaly.modelName ?? 's5p_ch4_iforest'} ${anomaly.modelVersion ?? 'v1.0.0'}`} />
              <Field label="Algorithm" value={anomaly.algorithm ?? 'IsolationForest'} />
              <Field label="Training" value="2024 · unsupervised" />
              <Field label="Leak probability" value="not modelled" />
              {anomaly.corroboration && anomaly.corroboration.length > 0 && (
                <div className="mt-1.5 rounded border border-amber-200 bg-amber-50 p-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-amber-700">
                    Independent plume corroboration
                  </div>
                  {anomaly.corroboration.map((item, index) => (
                    <div key={item.external_id ?? index} className="mt-0.5 text-[10.5px] text-amber-700">
                      {item.observation_date ?? '—'} · {valueOrDash(item.value)} {item.unit ?? ''} ·{' '}
                      {item.lat?.toFixed(3)}, {item.lon?.toFixed(3)}
                    </div>
                  ))}
                </div>
              )}
              <p className="mt-1.5 pb-1 text-[10.5px] leading-relaxed text-muted/80">
                {anomaly.limitations ??
                  'Column-average methane at coarse monthly resolution. Wetlands, agriculture, waste, industry and transport are not separated.'}
              </p>
            </div>
          )}

          <div className="flex-1" />
          <p className="mt-3 font-mono text-[10px] leading-relaxed text-muted/80">
            Vertical extent is illustrative only. Sentinel-5P provides column-average methane, not a vertical profile or
            underground depth.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="btn mt-2 h-8 w-full border-forest-200 bg-forest-50 text-[11px] font-semibold text-forest-700 hover:bg-forest-100"
          >
            ← Back to Map
          </button>
        </aside>

        <section className="relative min-h-0 min-h-[300px] flex-1 overflow-hidden">
          <ErrorBoundary label="3D methane field">
            <AnomalyVolume
              points={points}
              center={center}
              selectedId={selectedId}
              severity={anomaly.severity ?? null}
              deviation={deviation}
              showFootprint={showFootprint}
              showObservations={showObservations}
              showVolume={showVolume}
              resetNonce={resetNonce}
              onInspect={(point) => setSelectedId(point.id)}
            />
          </ErrorBoundary>

          <div className="pointer-events-none absolute bottom-12 left-3 max-w-[300px] rounded-md border border-amber-200 bg-white/85 px-2.5 py-1.5 backdrop-blur-xl">
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-amber-700">Scientific note</span>
            <p className="mt-0.5 text-[11px] leading-snug text-amber-700">
              Illustrative 3D visualization — vertical structure is not directly measured.
            </p>
          </div>

          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_45%,transparent_52%,rgba(0,0,0,0.34)_100%)]" />

          <div className="pointer-events-none absolute left-1/2 top-3 hidden -translate-x-1/2 rounded-full border border-line bg-white/85 px-3 py-1 font-mono text-[10px] text-muted backdrop-blur-xl md:block">
            Drag to orbit · scroll to zoom · click a cell to inspect
          </div>

          <div className="pointer-events-none absolute right-3 top-3 rounded-md border border-line bg-white/85 px-2 py-1 font-mono text-[10.5px] text-muted backdrop-blur-xl">
            {nearby.loading ? 'loading cells…' : `${nearby.data?.metadata.returned ?? points.length} real cells`}
          </div>

          {nearby.error && (
            <div className="absolute left-1/2 top-16 -translate-x-1/2 rounded-md border border-red-200 bg-red-100 px-3 py-2 text-[11px] text-red-700">
              Nearby observations unavailable: {nearby.error}
            </div>
          )}

          <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 flex-wrap items-center justify-center gap-1.5">
            <Toggle active={showFootprint} onClick={() => setShowFootprint((value) => !value)}>
              Footprint
            </Toggle>
            <Toggle active={showObservations} onClick={() => setShowObservations((value) => !value)}>
              Observations
            </Toggle>
            <Toggle active={showVolume} onClick={() => setShowVolume((value) => !value)}>
              Plume
            </Toggle>
            {onGlobeView && (
              <Toggle active={false} onClick={onGlobeView}>
                Globe view
              </Toggle>
            )}
            <button
              type="button"
              onClick={() => setResetNonce((value) => value + 1)}
              className="flex h-7 items-center rounded-md border border-line bg-white/85 px-2 text-[11px] font-medium text-muted transition hover:border-slate-300 hover:text-ink"
            >
              Reset
            </button>
          </div>

          <div className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md border border-line bg-white/85 px-2 py-2 backdrop-blur-xl">
            <div className="text-[11px] font-medium text-muted">CH₄ (ppb)</div>
            <div className="mt-1 flex items-center gap-1.5">
              <div className="h-32 w-2 rounded-full" style={{ background: `linear-gradient(0deg, ${gradient})` }} />
              <div className="flex h-32 flex-col justify-between font-mono text-[10px] text-ink/80">
                <span>{valueOrDash(maxValue, 1)}</span>
                <span>{valueOrDash(minValue, 1)}</span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>,
    document.body,
  )
}
