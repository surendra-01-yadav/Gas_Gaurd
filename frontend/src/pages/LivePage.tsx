import { fmtScore } from '../format'
import ReferenceEvidence from '../components/ReferenceEvidence'
import EvidenceLedger from '../components/EvidenceLedger'
import FindingIntelligence from '../components/FindingIntelligence'
import StreetView from '../components/StreetView'
import AnomalyCard from '../components/AnomalyCard'
import AnomalyTimeline, { type TimelineFrame, type TimelineResponse } from '../components/AnomalyTimeline'
import TransectChart from '../components/TransectChart'
import { DEFAULT_DISPLAY, type AnomalyDisplay, type AnomalyField, type AnomalySceneInfo, type SectionProfile, type SectionSpec } from '../live/anomalyScene'
import { Modal } from '../components/glass'
import { BusyOverlay } from '../components/ui'
import { Camera, ChevronDown, Crosshair, Hexagon, Loader2, MapPin, RotateCcw, Square, History as HistoryIcon, PanelLeftClose, PanelLeftOpen, Radar, RefreshCw, X as XIcon } from 'lucide-react'
import { ClassBadge, ContextPanel, VerificationPanel } from '../components/Verification'
import { IRONBOW } from '../components/LiveEarth'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, originHeaders, postApi, useApi } from '../api'
import LiveEarth, { captureLiveView, type LiveLayers, type PickMode } from '../components/LiveEarth'
import {
  RAMP,
  ageText,
  compass,
  fmtUtc,
  postJson,
  type Freshness,
  type GeoPolygon,
  type LiveFinding,
  type LiveListItem,
  type LiveLocationRequest,
  type LiveResult,
  type LiveStatus,
  type Place as OsmPlace,
} from '../live/types'
import { plainClass, plainFreshness } from '../plain'

interface JobStage { name: string; state: 'pending' | 'running' | 'done' | 'failed' | 'no_data' | 'skipped' | 'interrupted'; detail: string; started_at: string | null; finished_at: string | null }
interface Job { job_id: string; status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'interrupted'; stages: JobStage[]; result_id: string | null; error: string | null; deduplicated?: boolean; retry_of?: string | null }

// the job being followed survives a page reload (the API persists jobs; an API restart marks them 'interrupted')
const JOB_KEY = 'gasguard.liveJob'
const rememberJob = (id: string | null) => { try { if (id) sessionStorage.setItem(JOB_KEY, id); else sessionStorage.removeItem(JOB_KEY) } catch { /* storage unavailable */ } }
const rememberedJob = () => { try { return sessionStorage.getItem(JOB_KEY) } catch { return null } }
const RETRYABLE = new Set(['interrupted', 'failed', 'timed_out'])

const STATUS_STYLE: Record<LiveStatus, { label: string; cls: string }> = {
  ENHANCEMENT_DETECTED: { label: 'Higher-than-normal gas found', cls: 'border-amber-300 bg-amber-50 text-amber-700' },
  MODEL_ANOMALY_NO_ENHANCEMENT: { label: 'Flagged by the computer, but gas is not higher than normal', cls: 'border-slate-300 bg-mist/70 text-ink' },
  NO_ENHANCEMENT_DETECTED: { label: 'Nothing unusual found (this is not an all-clear)', cls: 'border-sky-300 bg-sky-50 text-sky-700' },
  INSUFFICIENT_EVIDENCE: { label: 'Not enough data to tell', cls: 'border-slate-300 bg-mist/70 text-ink' },
  LIVE_DATA_UNAVAILABLE: { label: 'No new satellite data available', cls: 'border-rose-300 bg-rose-50 text-rose-700' },
}

const FRESH_STYLE: Record<Freshness, string> = {
  LIVE: 'border-forest-300 bg-forest-50 text-forest-700',
  RECENT: 'border-teal-300/60 bg-teal-50 text-teal-700',
  DELAYED: 'border-amber-300 bg-amber-50 text-amber-700',
  STALE: 'border-slate-300 bg-slate-50 text-slate-700',
  HISTORICAL: 'border-violet-300 bg-violet-50 text-violet-700',
  UNAVAILABLE: 'border-rose-300 bg-rose-50 text-rose-700',
}

interface StateRow { name: string; lat: number; lon: number }
interface SearchResult { gas: { ga_id: string; name: string; state: string }[]; states: string[] }
interface Place { name: string; lat: number; lon: number; kind: string; boundary: GeoPolygon | null }

const SEV_HEX: Record<string, string> = { critical: '#dc2626', high: '#f97316', moderate: '#eab308', low: '#3b82f6' }
function SeverityChip({ severity }: { severity: string }) {
  const s = severity.toLowerCase()
  return (
    <span className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 font-mono text-[11px] uppercase" data-severity={s}>
      <span className="h-2 w-2 rounded-full" style={{ background: SEV_HEX[s] ?? SEV_HEX.low }} />
      {s}
    </span>
  )
}
interface GeoFeature { properties: { state: string }; geometry: GeoPolygon }

type Selection = { request: LiveLocationRequest; label: string; preview: GeoPolygon | null }

function circle(lat: number, lon: number, km: number): GeoPolygon {
  const pts: number[][] = []
  const r = km / 6371.0088
  const la = (lat * Math.PI) / 180
  const lo = (lon * Math.PI) / 180
  for (let i = 0; i <= 64; i += 1) {
    const b = (i / 64) * Math.PI * 2
    const pl = Math.asin(Math.sin(la) * Math.cos(r) + Math.cos(la) * Math.sin(r) * Math.cos(b))
    const pn = lo + Math.atan2(Math.sin(b) * Math.sin(r) * Math.cos(la), Math.cos(r) - Math.sin(la) * Math.sin(pl))
    pts.push([(pn * 180) / Math.PI, (pl * 180) / Math.PI])
  }
  return { type: 'Polygon', coordinates: [pts] }
}

function Badge({ children, cls, title }: { children: ReactNode; cls: string; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.04em] ${cls}`}>
      {children}
    </span>
  )
}

function Row({ k, v, hint }: { k: string; v: ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-1 text-[12px] last:border-0">
      <span className="shrink-0 text-muted" title={hint}>{k}</span>
      <span className="text-right tabular-nums text-ink">{v}</span>
    </div>
  )
}

function Section({ title, children, tone }: { title: string; children: ReactNode; tone?: string }) {
  return (
    <section className={`rounded-xl border border-line/70 bg-white/70 p-3 ${tone ?? ''}`}>
      <h3 className="mb-2 text-[12.5px] font-semibold text-ink">{title}</h3>
      {children}
    </section>
  )
}

const ppb = (v: number | null | undefined, d = 1) => (v == null ? '—' : `${v.toFixed(d)} ppb`)
const signed = (v: number | null | undefined) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)} ppb`)
// Unit-aware formatting for the non-methane pipelines (µmol/m², DU, mmol/m², index) — decimals follow the magnitude.
const digits = (v: number) => (Math.abs(v) >= 100 ? 1 : Math.abs(v) >= 1 ? 2 : 3)
const qty = (v: number | null | undefined, unit?: string) => (v == null ? '—' : `${v.toFixed(digits(v))}${unit ? ` ${unit}` : ''}`)
const sqty = (v: number | null | undefined, unit?: string) => (v == null ? '—' : `${v > 0 ? '+' : ''}${qty(v, unit)}`)

interface PollutantStatus {
  code: string
  name: string
  formula: string
  unit: string
  measures: string
  readiness: string
  model: string | null
  live_investigation_available: boolean
  product_live: string
  latency: string
  notes: string
}
const isMethane = (r: { pollutant?: string } | null | undefined) => !r?.pollutant || r.pollutant === 'CH4'

export default function LivePage() {
  const [params, setParams] = useSearchParams()
  const { data: locs } = useApi<{ states: StateRow[] }>('/infrastructure/locations')
  const { data: geo } = useApi<{ features: GeoFeature[] }>('/geo')
  const [history, setHistory] = useState<LiveListItem[]>([])
  const [selection, setSelection] = useState<Selection | null>(null)
  const [result, setResult] = useState<LiveResult | null>(null)
  const [selectedRef, setSelectedRef] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [offline, setOffline] = useState(false)
  const [job, setJob] = useState<Job | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pickMode, setPickMode] = useState<PickMode>('none')
  const [tab, setTab] = useState<'search' | 'state' | 'coords' | 'draw'>('search')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<SearchResult | null>(null)
  const [places, setPlaces] = useState<Place[]>([])
  const [lat, setLat] = useState('')
  const [lon, setLon] = useState('')
  const [radius, setRadius] = useState('30')
  // the particle plume is illustrative (not observed): off by default
  const [layers, setLayers] = useState<LiveLayers>({ overlay: true, plume: true, wind: true, buildings: true })
  const [viewMode, setViewMode] = useState<'scientific' | 'thermal' | 'context' | 'cutaway' | 'section'>('scientific')
  // 3D anomaly view: measured timeline frames, cross-section placement, scene read-outs
  const [timeline, setTimeline] = useState<{ key: string; frames: TimelineFrame[]; loading: boolean; error: string | null }>({ key: '', frames: [], loading: false, error: null })
  const [frameIdx, setFrameIdx] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [section, setSection] = useState<SectionSpec>({ azimuthDeg: 90, offsetKm: 0 })
  const [profile, setProfile] = useState<SectionProfile | null>(null)
  const [sceneInfo, setSceneInfo] = useState<AnomalySceneInfo | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [anomalyDisplay, setAnomalyDisplay] = useState<AnomalyDisplay>(DEFAULT_DISPLAY)
  // true while the 3D anomaly view is open (distinguishes the panel's Thermal Map from the overview thermal mode)
  const [anomalyOpen, setAnomalyOpen] = useState(false)
  const [thermalTile, setThermalTile] = useState<string | null>(null)
  const [cameraTarget, setCameraTarget] = useState<'finding' | 'footprint' | 'aoi'>('finding')
  const [cameraNonce, setCameraNonce] = useState(0)
  const [panelOpen, setPanelOpen] = useState(true)
  const [plumeStyle, setPlumeStyle] = useState({ opacity: 1, density: 1 })
  const [streetOpen, setStreetOpen] = useState(false)
  const [groundFocus, setGroundFocus] = useState<{ kind: 'photoreal' | 'satellite'; lat: number; lon: number; nonce: number } | null>(null)
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  // On phones the legend starts collapsed so it does not cover the globe.
  const [legendOpen, setLegendOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 640)
  const pollRef = useRef<{ stop: boolean }>({ stop: false })
  const { data: pollutantData } = useApi<{ pollutants: PollutantStatus[] }>('/pollutants')
  const [pollutant, setPollutant] = useState(() => (params.get('pollutant') ?? 'CH4').toUpperCase())
  const pollutantInfo = pollutantData?.pollutants.find((p) => p.code === pollutant) ?? null

  const loadHistory = () => api<{ investigations: LiveListItem[] }>('/live/investigations?limit=25').then((d) => setHistory(d.investigations)).catch(() => {})
  useEffect(() => {
    loadHistory()
  }, [])

  // Prefill from the main globe: /live?state= | ?lat=&lon=&r= | ?bbox=w,s,e,n | ?ga=
  useEffect(() => {
    if (params.get('id')) return
    const st = params.get('state')
    const la = Number(params.get('lat'))
    const lo = Number(params.get('lon'))
    const bb = params.get('bbox')?.split(',').map(Number)
    const ga = params.get('ga')
    if (st && geo) chooseState(st)
    else if (params.get('lat') && Number.isFinite(la) && Number.isFinite(lo)) {
      const r = Number(params.get('r')) || undefined
      if (r) setRadius(String(r))
      choosePoint(la, lo, undefined, r)
    } else if (bb && bb.length === 4 && bb.every(Number.isFinite)) {
      const [w, s2, e, n] = bb as [number, number, number, number]
      setSelection({ request: { kind: 'bbox', bbox: [w, s2, e, n] }, label: `Area ${s2.toFixed(2)}–${n.toFixed(2)}°N, ${w.toFixed(2)}–${e.toFixed(2)}°E`, preview: { type: 'Polygon', coordinates: [[[w, s2], [e, s2], [e, n], [w, n], [w, s2]]] } })
    } else if (ga) setSelection({ request: { kind: 'ga', ga_id: ga }, label: `GA ${ga}`, preview: null })
    else if (params.get('aoi') === 'session') {
      try {
        const saved = JSON.parse(sessionStorage.getItem('gasguard.liveAoi') ?? 'null') as { geojson: GeoPolygon; label: string } | null
        if (saved?.geojson) setSelection({ request: { kind: 'polygon', geojson: saved.geojson, label: saved.label }, label: saved.label, preview: saved.geojson })
      } catch { /* storage unavailable */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo])

  // Explore's Investigate button opens this page with ?run=1: start the run once the area is set.
  const autoRunRef = useRef(params.get('run') === '1')
  useEffect(() => {
    if (!autoRunRef.current || !selection || running) return
    autoRunRef.current = false
    const next = new URLSearchParams(params)
    next.delete('run')
    setParams(next, { replace: true })
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection])

  // Deep link: /live?id=LIVE-...
  useEffect(() => {
    const id = params.get('id')
    if (!id || id === result?.id) return
    // a stale response (an earlier request, or the first of React StrictMode's double-invoked effects) must not be
    // applied after the user has already selected an anomaly: it would reset the selection to the first finding
    let stale = false
    api<LiveResult>(`/live/investigations/${encodeURIComponent(id)}`)
      .then((r) => { if (!stale) showResult(r) })
      .catch((e: Error) => { if (!stale) setError(e.message) })
    return () => { stale = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])

  const statePolygon = (name: string): GeoPolygon | null => geo?.features.find((f) => f.properties.state === name)?.geometry ?? null

  // search: local states/GAs + place names
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setSearch(null)
      setPlaces([])
      return
    }
    const ctl = new AbortController()
    const t = window.setTimeout(() => {
      api<SearchResult>(`/search?q=${encodeURIComponent(q)}`, ctl.signal).then(setSearch).catch(() => {})
      if (q.length >= 3) api<{ places: Place[] }>(`/live/geocode?q=${encodeURIComponent(q)}`, ctl.signal).then((d) => setPlaces(d.places)).catch(() => setPlaces([]))
    }, 350)
    return () => {
      ctl.abort()
      window.clearTimeout(t)
    }
  }, [query])

  const coordsInQuery = useMemo(() => {
    const m = query.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/)
    if (!m) return null
    const a = Number(m[1])
    const b = Number(m[2])
    return Math.abs(a) <= 90 ? { lat: a, lon: b } : { lat: b, lon: a }
  }, [query])

  function choosePoint(la: number, lo: number, label?: string, r?: number) {
    const km = Math.min(300, Math.max(1, r ?? (Number(radius) || 30)))
    setSelection({
      request: { kind: 'point', lat: la, lon: lo, radius_km: km, label },
      label: label ?? `${la.toFixed(4)}, ${lo.toFixed(4)} · r ${km} km`,
      preview: circle(la, lo, km),
    })
    setLat(la.toFixed(5))
    setLon(lo.toFixed(5))
  }

  function chooseState(name: string) {
    setSelection({ request: { kind: 'state', state: name }, label: name, preview: statePolygon(name) })
  }

  function showResult(r: LiveResult) {
    setResult(r)
    setPollutant((r.pollutant ?? 'CH4').toUpperCase())
    setSelectedRef(r.findings[0]?.ref ?? null)
    setCameraTarget(r.findings.length ? 'finding' : 'aoi')
    setCameraNonce((n) => n + 1)
    setSelection((s) => s ?? { request: { kind: 'polygon', geojson: r.location.geojson, label: r.location.label }, label: r.location.label, preview: r.location.geojson })
  }

  async function run(refreshOf?: string) {
    if (!selection && !refreshOf) return
    await follow(() => refreshOf
      ? postJson<Job>(`/live/investigations/${encodeURIComponent(refreshOf)}/refresh-job`, {})
      : postJson<Job>('/live/jobs', { location: selection!.request, pollutant }))
  }

  /** Start (or re-attach to) a job and poll it to the end. The API may restart meanwhile: polling waits up to ~90 s for
   * it to come back, then the persisted job reports its real state ('interrupted' if it was running — never a result). */
  async function follow(startOrGet: () => Promise<Job>) {
    setRunning(true)
    setError(null)
    setOffline(false)
    pollRef.current.stop = true
    const token = { stop: false }
    pollRef.current = token
    try {
      let j = await startOrGet()
      setJob(j)
      rememberJob(j.job_id)
      let failures = 0
      while (j.status === 'running' && !token.stop) {
        await new Promise((r) => setTimeout(r, 1500))
        try {
          j = await api<Job>(`/live/jobs/${j.job_id}`)
          failures = 0
          setOffline(false)
          setJob(j)
        } catch (e) {
          failures += 1
          setOffline(true)
          if (failures >= 60) throw new Error(`The API has not answered for 90 s while the investigation was running (${(e as Error).message}). No result is shown; reload the page when the API is back to see the job's recorded state.`)
        }
      }
      if (token.stop) return
      if (j.status !== 'running') rememberJob(null)
      if (j.status === 'completed' && j.result_id) {
        const r = await api<LiveResult>(`/live/investigations/${encodeURIComponent(j.result_id)}`)
        showResult(r)
        setParams({ id: r.id })
        loadHistory()
      } else {
        setError(j.error ?? `Investigation ${j.status.replace('_', ' ')}.`)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      if (pollRef.current === token) {
        setRunning(false)
        setOffline(false)
      }
    }
  }

  /** Attach the rendered view of the selected finding to the investigation's PDF report (3D views are captioned as
   * illustrative in the report; the map view as measured cells on the calibrated scale). */
  async function addSnapshot() {
    if (!result || !selected) throw new Error('No finding selected.')
    const image = captureLiveView()
    if (!image) throw new Error('The globe could not be captured.')
    await postJson(`/live/investigations/${encodeURIComponent(result.id)}/snapshots`, {
      kind: viewMode === 'thermal' ? 'map' : '3d', finding_ref: selected.ref, image,
      view: { mode: viewMode, relief: anomalyDisplay.relief, basemap: anomalyDisplay.basemap, frame: frame?.label ?? '' },
    })
  }

  async function retryJob() {
    if (!job) return
    const id = job.job_id
    await follow(() => postJson<Job>(`/live/jobs/${encodeURIComponent(id)}/retry`, {}))
  }

  // re-attach to the job this tab was following (page reload, or the API restarted while it ran)
  useEffect(() => {
    const id = rememberedJob()
    if (!id || params.get('id')) return
    void follow(() => api<Job>(`/live/jobs/${encodeURIComponent(id)}`)).catch(() => rememberJob(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function cancel() {
    if (!job) return
    pollRef.current.stop = true
    setRunning(false)
    try {
      const j = await postJson<Job>(`/live/jobs/${job.job_id}/cancel`, {})
      setJob({ ...j, status: 'cancelled' })
    } catch {
      /* the job may already have finished */
    }
    rememberJob(null)
    setError('Investigation cancelled. No result was stored.')
  }

  useEffect(() => () => {
    pollRef.current.stop = true
  }, [])

  const selected = result?.findings.find((f) => f.ref === selectedRef) ?? null
  const anomalyMode = Boolean(selected) && (viewMode === 'cutaway' || viewMode === 'section' || (viewMode === 'thermal' && anomalyOpen))
  const methaneFinding = Boolean(selected) && (!selected?.pollutant || selected.pollutant === 'CH4')
  // measured frames around the selected anomaly (stored monthly composites + live 30-day windows)
  useEffect(() => {
    if (!selected || !methaneFinding) return
    const key = `${selected.lat.toFixed(4)},${selected.lon.toFixed(4)}`
    if (timeline.key === key) return
    const ac = new AbortController()
    setTimeline({ key, frames: [], loading: true, error: null })
    setPlaying(false)
    api<TimelineResponse>(`/live/anomaly-timeline?lat=${selected.lat}&lon=${selected.lon}`, ac.signal)
      .then((r) => {
        setTimeline({ key, frames: r.frames, loading: false, error: null })
        const end = selected.observation.window_end
        let i = r.frames.findIndex((fr) => fr.kind === 'live' && fr.window_end === end)
        if (i < 0) i = r.frames.findIndex((fr) => fr.kind === 'live' && fr.date.slice(0, 10) === String(end).slice(0, 10))
        setFrameIdx(i >= 0 ? i : Math.max(0, r.frames.length - 1))
      })
      .catch((e: Error) => { if (e.name !== 'AbortError') setTimeline({ key, frames: [], loading: false, error: e.message }) })
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.ref, selected?.lat, selected?.lon, methaneFinding])
  const frame = timeline.frames[Math.min(frameIdx, timeline.frames.length - 1)] ?? null
  // one colour scale for the whole timeline so frames are comparable: the 75th percentile of the frames' peaks
  // (a single sparse frame cannot compress every other frame's colours; values above it saturate at red)
  // one archive-calibrated colour scale for every frame, view and investigation (backend `/live/visual-calibration`)
  const [calibration, setCalibration] = useState<{ scale: { max: number }; method: string } | null>(null)
  useEffect(() => {
    api<{ scale: { max: number }; method: string }>('/live/visual-calibration').then(setCalibration).catch(() => setCalibration(null))
  }, [])
  const scaleMax = calibration?.scale.max ?? 34
  const field = useMemo<AnomalyField | null>(() => {
    if (frame) {
      return {
        // the coloured quantity is the seasonal deviation (the finding's own "Deviation"); cells without a baseline are not drawn
        cells: frame.cells.filter((c) => c.seasonal_deviation_ppb != null).map((c) => ({ lat: c.lat, lon: c.lon, v: c.seasonal_deviation_ppb as number, value: c.value_ppb })),
        label: frame.label,
        scaleMax,
        // the finding's wind record is valid for its own 30-day window only; other frames are drawn without a lean
        windApplies: frame.kind === 'live' && String(frame.window_end).slice(0, 10) === String(selected?.observation.window_end).slice(0, 10),
      }
    }
    // until the timeline arrives: the investigation's own cells, same quantity (seasonal deviation) and same scale
    if (!result) return null
    const cells = result.cells.filter((c) => c.value_ppb != null && c.seasonal_baseline_ppb != null)
      .map((c) => ({ lat: c.lat, lon: c.lon, v: (c.value_ppb as number) - (c.seasonal_baseline_ppb as number), value: c.value_ppb }))
    return { cells, label: 'investigation window', scaleMax, windApplies: true }
  }, [frame, scaleMax, selected?.observation.window_end, result])
  const openAnomaly = (ref: string) => {
    setSelectedRef(ref)
    setCameraTarget('finding')
    setCameraNonce((n) => n + 1)
    const f = result?.findings.find((x) => x.ref === ref)
    if (f && (!f.pollutant || f.pollutant === 'CH4')) {
      setViewMode('cutaway')
      setAnomalyOpen(true)
      if (wide) setPanelOpen(false)
    }
  }
  // first close leaves the 3D anomaly view (the anomaly stays selected in the scientific overview); a second close deselects
  const closeAnomaly = () => {
    setPlaying(false)
    if (anomalyMode) {
      setViewMode('scientific')
      setAnomalyOpen(false)
      if (wide) setPanelOpen(true)
    } else setSelectedRef(null)
  }
  // stable identity: LiveEarth redraws every finding outline and cell when this object changes, so a new object on every
  // render (e.g. each timeline frame) made the map rebuild its result layers and hitch
  const classOf = useMemo(() => Object.fromEntries((result?.findings ?? []).filter((f) => f.verification).map((f) => [f.ref, f.verification!.classification])), [result])
  const range = useMemo<[number, number] | null>(() => {
    const v = (result?.cells ?? []).map((c) => c.value_ppb).filter((x): x is number => x != null).sort((a, b) => a - b)
    if (!v.length) return null
    const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))]
    const lo = q(0.05)
    const hi = q(0.95)
    if (isMethane(result)) return [Math.floor(lo), Math.ceil(hi === lo ? lo + 10 : hi)]
    const span = hi - lo || Math.abs(lo) * 0.1 || 1
    return [lo, lo + span]
  }, [result])

  return (
    <div
      className="relative h-[100dvh] bg-paper min-h-[560px] overflow-hidden"
      style={{ '--map-top': '68px', '--map-left': wide ? (panelOpen ? '424px' : '186px') : '12px' } as CSSProperties}
    >
      {/* Globe — full screen; the workstation panel floats over it */}
      <div className="absolute inset-0">
        <LiveEarth
          result={result}
          selected={selected}
          preview={result ? null : selection?.preview ?? null}
          pickMode={pickMode}
          layers={layers}
          range={range}
          cameraNonce={cameraNonce}
          cameraTarget={cameraTarget}
          onPickPoint={(la, lo) => {
            setPickMode('none')
            setResult(null)
            choosePoint(la, lo)
          }}
          onRect={(bbox) => {
            setPickMode('none')
            setResult(null)
            const [w, s, e, n] = bbox
            setSelection({
              request: { kind: 'bbox', bbox },
              label: `Drawn area ${s.toFixed(2)}–${n.toFixed(2)}°N, ${w.toFixed(2)}–${e.toFixed(2)}°E`,
              preview: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
            })
          }}
          onSelectFinding={openAnomaly}
          viewMode={viewMode}
          anomalyThermal={anomalyOpen}
          anomalyDisplay={anomalyDisplay}
          groundFocus={groundFocus}
          field={field}
          section={section}
          onProfile={setProfile}
          onSceneInfo={setSceneInfo}
          thermalTileUrl={thermalTile}
          plumeStyle={plumeStyle}
          classOf={classOf}
        />
        {selected && result && (
          <div className={`absolute top-[68px] z-20 max-lg:hidden ${anomalyMode ? 'right-3' : 'right-3 lg:right-[272px]'}`}>
            <AnomalyCard
              f={selected}
              result={result}
              view={viewMode}
              onView={(v) => { setViewMode(v); setAnomalyOpen(true); if (wide) setPanelOpen(false) }}
              onClose={closeAnomaly}
              onRecentre={() => { setCameraTarget('finding'); setCameraNonce((n) => n + 1) }}
              frame={frame}
              scaleMax={scaleMax}
              sceneInfo={sceneInfo}
              section={section}
              onSection={setSection}
              plumeStyle={plumeStyle}
              onPlumeStyle={setPlumeStyle}
              display={anomalyDisplay}
              onDisplay={setAnomalyDisplay}
              layers={layers}
              onLayer={(k) => setLayers((l) => ({ ...l, [k]: !l[k] }))}
              onStreet={anomalyMode ? () => setStreetOpen(true) : undefined}
              onSnapshot={result?.id?.startsWith('LIVE-') ? addSnapshot : undefined}
            />
          </div>
        )}
        {anomalyMode && selected && result && (
          <>
            {/* Investigation details (bottom-left, collapsible) */}
            <div className="glass-strong absolute bottom-3 left-3 z-20 w-[248px] overflow-hidden rounded-xl max-lg:hidden" data-testid="investigation-details">
              <button className="flex w-full items-center justify-between gap-2 px-3 py-[7px] text-left" onClick={() => setDetailsOpen((o) => !o)} aria-expanded={detailsOpen}>
                <span className="truncate text-[11.5px] font-semibold text-ink">Investigation <span className="font-mono font-normal text-muted">· {selected.ref}</span></span>
                <ChevronDown size={13} className={`shrink-0 text-muted transition-transform ${detailsOpen ? '' : 'rotate-180'}`} />
              </button>
              <dl className={`grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t border-line px-3 py-1.5 text-[11px] ${detailsOpen ? 'grid' : 'sr-only'}`}>
                  <dt className="text-muted">Anomaly ID</dt><dd className="truncate text-right font-mono text-ink">{selected.ref}</dd>
                  <dt className="text-muted">Investigation</dt><dd className="truncate text-right font-mono text-[10.5px] text-ink" title={result.id}>{result.id}</dd>
                  <dt className="text-muted">Date range</dt><dd className="text-right tabular-nums text-ink">{String(selected.observation.window_start).slice(0, 10)} → {String(selected.observation.window_end).slice(0, 10)}</dd>
                  <dt className="text-muted">Data source</dt><dd className="truncate text-right text-ink" title={selected.observation.dataset}>Sentinel-5P · {String(selected.observation.dataset).split('/').slice(-1)[0]}</dd>
                  <dt className="text-muted">ML model</dt><dd className="truncate text-right text-ink">{selected.model.name} {selected.model.version}</dd>
                  <dt className="text-muted">Verification</dt><dd className="truncate text-right font-medium text-amber-700">{selected.verification?.label ?? 'not verified'}</dd>
              </dl>
            </div>
            {/* Playback timeline of stored, measured frames */}
            {viewMode === 'section' && profile && (
              <div className="absolute bottom-[78px] left-[272px] right-[348px] z-20 max-lg:hidden" data-testid="transect-wrap">
                <TransectChart p={profile} refLabel={selected.ref} />
              </div>
            )}
            <div className="absolute bottom-3 left-[272px] right-[348px] z-20 max-lg:hidden" data-testid="timeline-wrap">
              <AnomalyTimeline frames={timeline.frames} idx={Math.min(frameIdx, Math.max(0, timeline.frames.length - 1))} onIdx={setFrameIdx}
                playing={playing} onPlaying={setPlaying} speed={speed} onSpeed={setSpeed} loading={timeline.loading} error={timeline.error} />
            </div>
          </>
        )}
        {/* View modes: what the colours mean changes with the mode */}
        <div className={`glass absolute bottom-3 right-3 z-10 flex rounded-xl p-1 text-[12px] max-lg:hidden ${anomalyMode ? 'hidden' : ''}`} data-testid="view-modes">
          {([
            ['scientific', 'Scientific', 'Measured Sentinel-5P footprints, coloured by the observed value'],
            ['thermal', 'Thermal-inspired', 'Anomaly magnitude in an infrared-style palette (not a temperature)'],
            ['cutaway', '3D anomaly view', '3D view of the selected anomaly: cutaway terrain, volumetric plume from the measured cells'],
            ['context', 'Geographic context', 'Street basemap with footprint outlines: roads, settlements, land use'],
          ] as const).map(([k, label, hint]) => (
            <button key={k} title={hint} data-view={k} aria-pressed={viewMode === k} onClick={() => { setViewMode(k); setAnomalyOpen(k === 'cutaway'); if (k === 'cutaway' && wide) setPanelOpen(false) }}
              disabled={k === 'cutaway' && !selected}
              className={`rounded-lg px-2.5 py-1 font-medium transition-colors disabled:opacity-40 ${viewMode === k ? 'bg-sky-100 text-sky-800' : 'text-muted hover:text-ink'}`}>{label}</button>
          ))}
        </div>
        {viewMode === 'thermal' && (
          <div className={anomalyMode
            ? 'absolute left-[calc((100%-336px)/2)] top-[72px] z-10 -translate-x-1/2 whitespace-nowrap rounded-full border border-amber-200 bg-white/90 px-3 py-1 text-[11px] font-medium text-amber-700 shadow-glass backdrop-blur-xl'
            : 'absolute left-[calc(var(--map-left)+(100%-var(--map-left))/2)] top-[116px] z-10 w-[min(420px,calc(100%-24px))] -translate-x-1/2 rounded-xl border border-amber-200 bg-white/90 px-3 py-1.5 text-center text-[11.5px] text-amber-700 shadow-glass backdrop-blur-xl'} data-testid="thermal-inspired-banner">
            {anomalyMode
              ? <>Thermal-style anomaly map — not measured thermal imagery</>
              : <>Thermal-inspired anomaly visualisation — not measured thermal imagery. Colour shows how far each cell's measured value is above its own seasonal baseline{isMethane(result) ? ' (ppb)' : ' (robust z)'}, interpolated between 27.75 km cells.</>}
          </div>
        )}
        {thermalTile && (
          <div className="absolute left-[calc(var(--map-left)+(100%-var(--map-left))/2)] top-[168px] z-10 -translate-x-1/2 rounded-xl border border-sky-200 bg-white/90 px-3 py-1.5 text-[11.5px] text-sky-700 shadow-glass backdrop-blur-xl" data-testid="measured-thermal-banner">
            Landsat surface temperature — measured (not at the Sentinel-5P overpass time)
          </div>
        )}
        {/* Layer + camera controls */}
        <div className={`absolute top-[68px] z-10 flex flex-col gap-1.5 right-3 ${anomalyMode ? 'lg:hidden' : ''}`}>
          <div className="glass rounded-xl p-1.5">
            {([
              ['overlay', 'Concentration'],
              ['plume', 'Illustrative plume'],
              ['wind', 'Wind'],
              ['buildings', '3D buildings'],
            ] as [keyof LiveLayers, string][]).map(([k, label]) => (
              <button
                key={k}
                aria-pressed={layers[k]}
                data-layer={k}
                onClick={() => setLayers((l) => ({ ...l, [k]: !l[k] }))}
                className={`mb-0.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] font-medium transition-colors last:mb-0 ${
                  layers[k] ? 'bg-forest-50 text-forest-700' : 'text-muted hover:bg-mist hover:text-ink'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${layers[k] ? 'bg-forest-600' : 'bg-slate-300'}`} aria-hidden /> {label}
              </button>
            ))}
          </div>
          {selected && layers.plume && selected.visual.plume !== 'NONE' && viewMode === 'scientific' && (
            <div className="glass w-[188px] rounded-xl p-2.5" data-testid="plume-controls">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11.5px] font-semibold text-ink">Plume display</span>
                <button type="button" className="icon-btn h-6 w-6" aria-label="Reset plume display" title="Reset" onClick={() => setPlumeStyle({ opacity: 1, density: 1 })}>
                  <RotateCcw size={12} />
                </button>
              </div>
              <label className="block text-[11px] text-muted">
                Opacity <span className="float-right tabular-nums text-ink/80">{Math.round(plumeStyle.opacity * 100)}%</span>
                <input type="range" min="0.1" max="1" step="0.05" value={plumeStyle.opacity} aria-label="Plume opacity"
                  onChange={(e) => setPlumeStyle((st) => ({ ...st, opacity: Number(e.target.value) }))} className="mt-1 h-1 w-full accent-forest-600" />
              </label>
              <label className="mt-1.5 block text-[11px] text-muted">
                Density <span className="float-right tabular-nums text-ink/80">{plumeStyle.density.toFixed(2)}×</span>
                <input type="range" min="0.25" max="1.5" step="0.05" value={plumeStyle.density} aria-label="Plume density"
                  onChange={(e) => setPlumeStyle((st) => ({ ...st, density: Number(e.target.value) }))} className="mt-1 h-1 w-full accent-forest-600" />
              </label>
              <p className="mt-1.5 text-[10.5px] leading-snug text-amber-700"><b>Illustrative 3D shape.</b> Plume height, shape and rate are not measured.</p>
            </div>
          )}
          {result && (
            <div className="glass hidden rounded-xl p-1.5 sm:block">
              <div className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-muted/80">View</div>
              {(anomalyMode ? [] : ([
                ['aoi', 'Whole area'],
                ['footprint', 'Observed cell'],
                ['finding', 'Ground view'],
              ] as const)).map(([k, label]) => (
                <button
                  key={k}
                  data-camera={k}
                  disabled={k !== 'aoi' && !selected}
                  onClick={() => {
                    setCameraTarget(k)
                    setCameraNonce((n) => n + 1)
                  }}
                  className="mb-0.5 block w-full rounded-lg px-2 py-1.5 text-left text-[12px] font-medium text-ink/80 last:mb-0 hover:bg-mist disabled:opacity-30"
                >
                  {label}
                </button>
              ))}
              <button
                data-camera="street"
                disabled={!selected}
                onClick={() => setStreetOpen(true)}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] font-medium text-ink/80 hover:bg-mist disabled:opacity-30"
                title={selected ? 'Street-level photographs near the selected finding' : 'Select a finding first'}
              >
                <Camera size={13} aria-hidden /> Street level
              </button>
            </div>
          )}
        </div>
        {/* Legend */}
        {result && range && !legendOpen && !anomalyMode && (
          <button
            className="glass absolute bottom-[60px] right-3 z-10 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-ink max-lg:bottom-3"
            onClick={() => setLegendOpen(true)}
            data-testid="legend-toggle"
          >
            Legend
          </button>
        )}
        {result && range && legendOpen && !anomalyMode && (
          <div className="glass absolute bottom-[60px] right-3 z-10 w-[250px] max-w-[calc(100%-24px)] rounded-xl p-3 text-[11px] max-lg:bottom-3 max-lg:top-[68px] max-lg:bottom-auto" data-testid="legend">
            <button className="float-right -mt-0.5 text-muted/80 hover:text-ink sm:hidden" onClick={() => setLegendOpen(false)} aria-label="Hide legend"><XIcon size={14} /></button>
            <div className="mb-1.5 text-[11.5px] font-semibold text-ink">{viewMode === 'thermal' ? (isMethane(result) ? 'Extra methane compared with usual (parts per billion)' : 'How unusual each square is') : isMethane(result) ? 'Methane in the air, last 30 days (parts per billion)' : `${result.pollutant}, last 30 days (${result.unit ?? ''})`}</div>
            {viewMode === 'context'
              ? <div className="rounded border border-sky-200 px-1.5 py-1 text-ink/80">Blue outlines = the satellite's measuring squares (about 28 km). Colours are hidden so roads and towns stay visible.</div>
              : <div className="h-2.5 rounded" style={{ background: `linear-gradient(90deg, ${(viewMode === 'thermal' ? IRONBOW : RAMP).join(',')})` }} />}
            {viewMode === 'context' ? null : viewMode === 'thermal' ? (
              <div className="mt-0.5 flex justify-between font-mono text-ink/80">{(() => { const d = (result.cells ?? []).filter((c) => c.value_ppb != null && c.seasonal_baseline_ppb != null).map((c) => c.value_ppb! - c.seasonal_baseline_ppb!).sort((x, y) => x - y); const q = (p: number) => d.length ? d[Math.min(d.length - 1, Math.floor(p * d.length))] : null; const lo = q(0.02); const hi = q(0.98); return isMethane(result) && lo != null && hi != null ? <><span>{lo > 0 ? '+' : ''}{lo.toFixed(1)} ppb</span><span>0 = usual</span><span>+{hi.toFixed(1)} ppb</span></> : <><span>below</span><span>0 = usual</span><span>above</span></> })()}</div>
            ) : (
            <div className="mt-0.5 flex justify-between font-mono text-ink/80">
              <span>{isMethane(result) ? range[0] : qty(range[0])}</span>
              <span>{isMethane(result) ? Math.round((range[0] + range[1]) / 2) : qty((range[0] + range[1]) / 2)}</span>
              <span>{isMethane(result) ? range[1] : qty(range[1])}</span>
            </div>
            )}
            <div className="mt-1.5 space-y-0.5 text-ink/80">
              <div><span className="text-forest-700">Measured</span> · coloured squares, from the Sentinel-5P satellite</div>
              {isMethane(result)
                ? <div><span className="text-amber-700">Drawn for illustration</span> · the moving plume, its height and spread</div>
                : <div><span className="text-ink/80">No plume drawn</span> · {result.pollutant} is shown as measured squares only</div>}
              {selected && <div><span className="text-sky-700">{selected.wind.available ? 'Weather model' : 'No wind data'}</span> · {selected.wind.available ? 'wind when the satellite passed' : 'plume drawn spreading evenly'}</div>}
              <div className="flex flex-wrap gap-x-2 pt-0.5" data-testid="severity-legend">
                {([['HIGH_CONFIDENCE_SUSPECTED', 'very likely real'], ['POSSIBLE_EMISSION', 'possibly real'], ['UNVERIFIED_ANOMALY', 'not confirmed'], ['LIKELY_FALSE_POSITIVE', 'probably false alarm'], ['INSUFFICIENT_DATA', 'not enough data']] as const).map(([k, l]) => (
                  <span key={k} className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm border" style={{ borderColor: CLASS_COLORS[k] }} />{l}</span>
                ))}
              </div>
              <div className="text-muted">Outline colour = result of the evidence checks. White = the square you selected.</div>
              <div className="text-muted">{result?.model?.kind === 'baseline' ? 'Flag strength = how far above its usual level the square is. It is not a measured release.' : result?.model?.kind === 'supervised' ? 'Flag strength = how strongly the computer model picked the square out. It is not the chance of a leak.' : 'Flag strength = how unusual the square is. It is not the chance of a leak.'}</div>
            </div>
          </div>
        )}
        {running && (
          <div className="absolute inset-x-0 top-0 z-[70] h-1 overflow-hidden bg-forest-100/60">
            <div className="h-full bg-gradient-to-r from-forest-500 to-teal-500 transition-all duration-700" style={{ width: `${((job?.stages.filter((x) => x.state !== 'pending' && x.state !== 'running').length ?? 0) / 6) * 100}%` }} />
          </div>
        )}
        {!panelOpen && (
          <button
            className="glass absolute bottom-3 left-3 z-20 flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12.5px] font-medium text-ink lg:top-[68px] lg:bottom-auto"
            onClick={() => setPanelOpen(true)}
            aria-label="Show panel"
          >
            <PanelLeftOpen size={16} /> Investigation panel
          </button>
        )}
      </div>

      {/* Panel */}
      <aside
        className={`glass-strong absolute inset-x-2 bottom-2 z-20 max-h-[46dvh] overflow-y-auto rounded-2xl p-4 scroll-thin lg:inset-x-auto lg:bottom-3 lg:left-3 lg:top-[68px] lg:max-h-none lg:w-[400px] ${panelOpen ? '' : 'hidden'}`}
        data-testid="live-panel"
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-forest-50 px-2 py-0.5 text-[11px] font-medium text-forest-700"><Radar size={12} aria-hidden /> Live investigation</div>
            <h1 className="text-[16px] font-semibold leading-snug tracking-tight text-ink">{pollutantInfo && pollutant !== 'CH4' ? pollutantInfo.name : 'Methane'} · latest data</h1>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Link to="/investigations/history" className="icon-btn h-8 w-8" aria-label="Investigation history" title="Investigation history"><HistoryIcon size={16} /></Link>
            <button className="icon-btn h-8 w-8" onClick={() => setPanelOpen(false)} aria-label="Hide panel" title="Hide panel"><PanelLeftClose size={16} /></button>
          </div>
        </div>

        {/* Pollutant — each has its own product, preprocessing, baseline and method */}
        <Section title="Pollutant">
          <div className="grid grid-cols-4 gap-1" data-testid="live-pollutant">
            {(pollutantData?.pollutants ?? [{ code: 'CH4', formula: 'CH₄', live_investigation_available: true, readiness: '' } as PollutantStatus]).map((p) => (
              <button
                key={p.code}
                data-pollutant={p.code}
                aria-pressed={pollutant === p.code}
                disabled={!p.live_investigation_available || running}
                title={`${p.name ?? p.code} · ${p.readiness}${p.model ? ` · ${p.model}` : ''}`}
                onClick={() => {
                  setPollutant(p.code)
                  setResult(null)
                  setJob(null)
                }}
                className={`rounded border px-1 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-35 ${pollutant === p.code ? 'border-forest-300 bg-forest-50 text-forest-700' : 'border-line text-ink/80 hover:bg-mist'}`}
              >
                {p.code === 'AER_AI' ? 'Aerosol' : p.formula}
              </button>
            ))}
          </div>
          {pollutantInfo && (
            <p className="mt-1.5 text-[11px] leading-snug text-muted" data-testid="live-pollutant-info">
              <span className="text-ink">{pollutantInfo.name}</span> · {pollutantInfo.measures} · {pollutantInfo.unit}
              <br />
              <span className="text-muted/80">{pollutantInfo.model ?? 'no registered method'} · {pollutantInfo.latency}</span>
            </p>
          )}
          {pollutantData && pollutantData.pollutants.some((p) => !p.live_investigation_available) && (
            <p className="mt-1 text-[11.5px] text-muted/80">Greyed-out gases have no baseline yet.</p>
          )}
        </Section>

        {/* Location */}
        <div className="mt-2" />
        <Section title="Location">
          <div className="mb-2 grid grid-cols-4 gap-1">
            {([
              ['search', 'Search'],
              ['state', 'State'],
              ['coords', 'Coordinates'],
              ['draw', 'Draw / click'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`rounded px-1 py-1 text-[11px] ${tab === k ? 'bg-forest-50 text-forest-700' : 'text-muted hover:bg-mist'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'search' && (
            <div>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Place, state, GA or 'lat, lon'"
                className="w-full rounded border border-line bg-mist/60 px-2 py-1.5 text-[12px] outline-none focus:border-forest-300"
                data-testid="live-search"
              />
              <div className="mt-1 max-h-48 overflow-y-auto scroll-thin text-[12px]">
                {coordsInQuery && (
                  <button className="block w-full rounded px-2 py-1 text-left hover:bg-mist" onClick={() => choosePoint(coordsInQuery.lat, coordsInQuery.lon)}>
                    <Crosshair size={13} className="mr-1.5 inline text-muted" aria-hidden />Coordinates {coordsInQuery.lat}, {coordsInQuery.lon}
                  </button>
                )}
                {search?.states.map((s) => (
                  <button key={s} className="block w-full rounded px-2 py-1 text-left hover:bg-mist" onClick={() => chooseState(s)} data-state={s}>
                    <Square size={13} className="mr-1.5 inline text-muted" aria-hidden />{s} <span className="text-muted/80">· state</span>
                  </button>
                ))}
                {places.map((p) => (
                  <button key={`${p.lat}${p.lon}`} className="block w-full truncate rounded px-2 py-1 text-left hover:bg-mist" onClick={() => {
                      const label = p.name.split(',').slice(0, 3).join(',')
                      if (p.boundary) setSelection({ request: { kind: 'polygon', geojson: p.boundary, label: `${label} (OSM boundary)` }, label: `${label} · OSM boundary`, preview: p.boundary })
                      else choosePoint(p.lat, p.lon, label)
                    }} title={p.name}>
                    <MapPin size={13} className="mr-1.5 inline text-muted" aria-hidden />{p.name} <span className="text-muted/80">· {p.boundary ? 'boundary' : 'place'} (OSM)</span>
                  </button>
                ))}
                {search?.gas.slice(0, 5).map((g) => (
                  <button
                    key={g.ga_id}
                    className="block w-full truncate rounded px-2 py-1 text-left hover:bg-mist"
                    onClick={() => setSelection({ request: { kind: 'ga', ga_id: g.ga_id }, label: `${g.name} GA (${g.state})`, preview: statePolygon(g.state) })}
                  >
                    <Hexagon size={13} className="mr-1.5 inline text-muted" aria-hidden />{g.name} <span className="text-muted/80">· GA, {g.state} scope</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {tab === 'state' && (
            <select
              className="w-full rounded border border-line bg-mist/60 px-2 py-1.5 text-[12px]"
              value={selection?.request.kind === 'state' ? selection.request.state : ''}
              onChange={(e) => e.target.value && chooseState(e.target.value)}
              data-testid="live-state"
            >
              <option value="">Choose a state…</option>
              {locs?.states.map((s) => (
                <option key={s.name} value={s.name}>{s.name}</option>
              ))}
            </select>
          )}
          {tab === 'coords' && (
            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              <label>Lat<input value={lat} onChange={(e) => setLat(e.target.value)} className="mt-0.5 w-full rounded border border-line bg-mist/60 px-1.5 py-1" /></label>
              <label>Lon<input value={lon} onChange={(e) => setLon(e.target.value)} className="mt-0.5 w-full rounded border border-line bg-mist/60 px-1.5 py-1" /></label>
              <label>Radius km<input value={radius} onChange={(e) => setRadius(e.target.value)} className="mt-0.5 w-full rounded border border-line bg-mist/60 px-1.5 py-1" /></label>
              <button
                className="col-span-3 rounded border border-line py-1 hover:bg-mist"
                onClick={() => {
                  const a = Number(lat)
                  const b = Number(lon)
                  if (Number.isFinite(a) && Number.isFinite(b)) choosePoint(a, b)
                }}
              >
                Use coordinates
              </button>
            </div>
          )}
          {tab === 'draw' && (
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <button className={`rounded border px-2 py-1.5 ${pickMode === 'point' ? 'border-cyan-300 bg-cyan-50' : 'border-line hover:bg-mist'}`} onClick={() => setPickMode(pickMode === 'point' ? 'none' : 'point')}>
                Click a point
              </button>
              <button className={`rounded border px-2 py-1.5 ${pickMode === 'rect' ? 'border-cyan-300 bg-cyan-50' : 'border-line hover:bg-mist'}`} onClick={() => setPickMode(pickMode === 'rect' ? 'none' : 'rect')}>
                Draw a rectangle
              </button>
              <p className="col-span-2 text-muted">Radius: {radius} km</p>
            </div>
          )}
          {selection && (
            <div className="mt-2 rounded border border-cyan-200 bg-cyan-50 px-2 py-1.5 text-[12px]" data-testid="live-selection">
              <span className="text-muted">Selected:</span> {selection.label}
            </div>
          )}
          <div className="mt-2 flex gap-1.5">
            <button
              className="btn btn-primary h-10 flex-1 text-[13px] font-semibold"
              disabled={!selection || running}
              onClick={() => run()}
              data-testid="live-run"
            >
              <Radar size={15} aria-hidden /> Investigate
            </button>
            {running && (
              <button className="btn h-10 border-rose-200 px-3 text-rose-700 hover:border-rose-300 hover:bg-rose-50" onClick={cancel} data-testid="live-cancel"><XIcon size={14} aria-hidden />Cancel</button>
            )}
            {result && !running && (
              <button
                className="btn h-10 px-3"
                disabled={running}
                onClick={() => run(result.id)}
                title="Bypass the cache and request the newest observations again (creates a new investigation)"
                data-testid="live-refresh"
              >
                <RefreshCw size={14} aria-hidden /> Refresh
              </button>
            )}
          </div>
          {running && offline && <div data-testid="api-offline" className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[12px] text-amber-700">API not responding · waiting for it to come back (the job's state is saved)</div>}
          {error && (
            <div data-testid="job-error" data-status={job?.status ?? ''} className="mt-2 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[12px] text-rose-700">
              {error}
              {!running && job && RETRYABLE.has(job.status) && (
                <button data-testid="job-retry" onClick={() => void retryJob()} className="ml-2 rounded border border-rose-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100">Retry from the start</button>
              )}
            </div>
          )}
        </Section>

        <WatchPanel selection={selection} pollutant={pollutant} onOpen={(id) => setParams({ id })} />

        {/* Workflow — every stage state comes from the backend job */}
        {job && (
          <div className="mt-2">
            <Section title={`Progress${job.deduplicated ? ' · joined running request' : ''}`}>
              <ol className="space-y-1 text-[12px]" data-testid="live-steps">
                {job.stages.map((st) => (
                  <li key={st.name} className="flex gap-2" data-stage-state={st.state}>
                    {st.state === 'running' ? <Loader2 size={12} className="mt-[2px] shrink-0 animate-spin text-forest-600" aria-label="running" /> : <span className={`mt-[4px] h-2 w-2 shrink-0 rounded-full ${st.state === 'done' ? 'bg-emerald-500' : st.state === 'failed' ? 'bg-rose-500' : st.state === 'no_data' ? 'bg-amber-400' : st.state === 'interrupted' ? 'bg-rose-300' : 'bg-slate-300'}`} />}
                    <span className="min-w-0">
                      <span className={st.state === 'pending' || st.state === 'skipped' ? 'text-muted/80' : 'text-ink'}>{st.name}</span>
                      {st.state === 'skipped' && <span className="text-muted/80"> · not reached</span>}
                      {st.state === 'interrupted' && <span className="text-rose-600"> · interrupted (API restarted)</span>}
                      {st.detail && <span className="block text-muted">{st.detail}</span>}
                    </span>
                  </li>
                ))}
              </ol>
              {job.status !== 'running' && job.status !== 'completed' && <p className="mt-1 text-[11px] text-rose-700">{job.status.replace('_', ' ')}</p>}
            </Section>
          </div>
        )}

        {result && <ResultPanel result={result} selected={selected} onThermal={setThermalTile} onSelect={openAnomaly} />}

        {/* Live-only: past investigations are not listed here (they remain stored; see the Workspace archive) */}
        <p className="mt-3 text-[11px] text-muted/80" data-testid="archive-pointer">
          Past runs are in{' '}
          <Link to="/investigations/history" className="underline">history</Link>.
        </p>
      </aside>
      {running && (
        <BusyOverlay
          title="Investigating…"
          detail={offline ? 'Waiting for the API to come back…' : (job?.stages.find((st) => st.state === 'running')?.name ?? 'Starting…')}
          onCancel={job ? () => void cancel() : undefined}
        />
      )}
      <Modal open={streetOpen && Boolean(selected)} onClose={() => setStreetOpen(false)} title={selected ? `Ground-level context · ${selected.ref} · ${selected.lat.toFixed(4)}, ${selected.lon.toFixed(4)}` : ''} width={720}>
        {selected && (
          <StreetView lat={selected.lat} lon={selected.lon} onGroundView={(kind) => {
            setStreetOpen(false)
            setViewMode('scientific')
            setAnomalyOpen(false)
            // ground-level look: the illustrative plume would cover the ground being inspected, so it is switched off
            setLayers((l) => ({ ...l, plume: false }))
            setGroundFocus({ kind, lat: selected.lat, lon: selected.lon, nonce: Date.now() })
          }} />
        )}
      </Modal>
    </div>
  )
}

interface Watch {
  id: number
  pollutant: string
  label: string
  interval_hours: number
  enabled: boolean
  next_run_at: string
  last_run_at: string | null
  last_status: string | null
  last_result_id: string | null
  last_error: string | null
  runs: number
  failures: number
  last_observation_time?: string | null
  last_run_new_data?: boolean | null
  runs_without_new_data?: number
}

// Scheduled re-runs of a live investigation. Each run is an ordinary live investigation (tagged "scheduled").
function WatchPanel({ selection, pollutant, onOpen }: { selection: Selection | null; pollutant: string; onOpen: (id: string) => void }) {
  const [data, setData] = useState<{ scheduler: { running: boolean; min_interval_hours: number }; watches: Watch[] } | null>(null)
  const [creating, setCreating] = useState(false)
  const [hours, setHours] = useState('24')
  const [msg, setMsg] = useState<string | null>(null)
  const load = () => api<typeof data>('/live/watches').then(setData).catch(() => setData(null))
  useEffect(() => {
    load()
  }, [])
  const send = async (method: 'PATCH' | 'DELETE', id: number, body?: object) => {
    const r = await fetch(`/api/live/watches/${id}`, { method, headers: { 'Content-Type': 'application/json', ...originHeaders() }, body: body ? JSON.stringify(body) : undefined })
    if (!r.ok) setMsg((await r.json().catch(() => ({}))).detail ?? `HTTP ${r.status}`)
    load()
  }
  return (
    <div className="mt-2">
      <Section title="Scheduled monitoring">
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="text-muted">Every</span>
          <select value={hours} onChange={(e) => setHours(e.target.value)} className="rounded border border-line bg-mist/60 px-1 py-0.5" aria-label="Interval" data-testid="watch-interval">
            {['6', '12', '24', '72', '168'].map((h) => <option key={h} value={h}>{Number(h) >= 24 ? `${Number(h) / 24} day${h === '24' ? '' : 's'}` : `${h} h`}</option>)}
          </select>
          <button
            className="btn h-8 flex-1 px-2 text-[12px]"
            disabled={!selection || creating}
            aria-busy={creating}
            data-testid="watch-create"
            onClick={async () => {
              if (creating) return
              setMsg(null)
              setCreating(true)
              try {
                await postApi('/live/watches', { pollutant, location: selection!.request, label: selection!.label, interval_hours: Number(hours) })
                load()
              } catch (e) {
                setMsg((e as Error).message)
              } finally {
                setCreating(false)
              }
            }}
          >
            {creating && <Loader2 size={13} className="animate-spin" aria-hidden />}
            {creating ? 'Scheduling…' : `Schedule ${pollutant} for this area`}
          </button>
        </div>
        {msg && <p className="mt-1 text-[11px] text-rose-700">{msg}</p>}
        {data && !data.scheduler.running && (data.watches.length > 0) && (
          <p className="mt-1 text-[11.5px] text-amber-700">The scheduler thread is off in this server process (test mode). Watches are stored but will not run until the API runs without GASGUARD_TEST_MODE, or GASGUARD_SCHEDULER=1.</p>
        )}
        <ul className="mt-1.5 space-y-1 text-[11px]" data-testid="watch-list">
          {(data?.watches ?? []).map((w) => (
            <li key={w.id} className="rounded border border-line px-1.5 py-1" data-watch={w.id}>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate"><span className="font-mono text-forest-700">{w.pollutant}</span> · {w.label}</span>
                <span className="flex shrink-0 gap-1">
                  <button className="rounded border border-line px-1 text-[11px] hover:bg-mist" onClick={() => send('PATCH', w.id, { enabled: !w.enabled })}>{w.enabled ? 'Pause' : 'Resume'}</button>
                  <button className="rounded border border-line px-1 text-[11px] text-rose-700 hover:bg-rose-50" title="Removes the schedule only; past investigations are kept" onClick={() => send('DELETE', w.id)}>Remove</button>
                </span>
              </div>
              <div className="font-mono text-[11px] text-muted/80">
                every {w.interval_hours} h · {w.enabled ? `next ${fmtUtc(w.next_run_at)}` : 'paused'} · runs {w.runs}{w.failures ? ` · ${w.failures} failed` : ''}
                {w.last_status && ` · last ${w.last_status}`}
                {w.last_run_new_data === false && ' · no newer overpass than the previous run'}
                {w.last_observation_time && ` · newest pass ${fmtUtc(w.last_observation_time)}`}
                {w.last_result_id && <button className="ml-1 underline" onClick={() => onOpen(w.last_result_id!)}>open</button>}
              </div>
              {w.last_error && <div className="text-[11px] text-rose-700">{w.last_error}</div>}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  )
}

function Question({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line/70 bg-white/75 p-3" data-question={n}>
      <h3 className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-forest-50 text-[11px] font-semibold text-forest-700">{n}</span>
        {title}
      </h3>
      {children}
    </section>
  )
}

function ResultPanel({ result, selected, onSelect, onThermal }: { result: LiveResult; selected: LiveFinding | null; onSelect: (ref: string) => void; onThermal: (u: string | null) => void }) {
  const st = STATUS_STYLE[result.status]
  const fn = result.freshness_now
  // anything not created in the last 6 hours, or whose observation is now stale, is an archived view
  const archived = Date.now() - new Date(result.created_at).getTime() > 6 * 3600 * 1000 || fn?.state === 'STALE'
  const v = result.verification
  const cm = result.evidence?.carbon_mapper
  const emit = result.evidence?.nasa_emit
  return (
    <div className="mt-3 space-y-2" data-testid="live-result" data-status={result.status} data-freshness={result.freshness}>
      {archived && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[12px] text-amber-700" data-testid="archived-banner">
          <b>Opened from the archive — not a current detection.</b> This investigation was created {ageText(result.created_at)}
          {fn ? `; its newest observation is now ${fn.age_days?.toFixed(1)} days old (${fn.state})` : ''}. Run a new investigation for the newest satellite data.
        </div>
      )}

      {result.detected_plumes && <DetectedPlumesCard dp={result.detected_plumes} />}
      <ResultHeadline result={result} />
      <AnomalyLocations result={result} selected={selected} onSelect={onSelect} />
      <PlainSummaryCard result={result} />

      <details className="group rounded-xl border border-line/70 bg-white/60 p-3" data-testid="live-full-details">
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Full evidence &amp; technical details</summary>
        <div className="mt-2 space-y-2">
      <Question n={1} title="What did we find?">
        <div className={`mb-2 rounded-lg border p-2.5 ${st.cls}`}>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge cls={FRESH_STYLE[(fn?.state as keyof typeof FRESH_STYLE) ?? result.freshness] ?? FRESH_STYLE.DELAYED} title={fn ? `${fn.rule.product}: LIVE ≤ ${fn.rule.live_days} d, RECENT ≤ ${fn.rule.recent_days} d, DELAYED ≤ ${fn.rule.delayed_days} d, STALE after (age of the newest observation, recomputed now)` : 'freshness at creation'}>{plainFreshness(fn?.state ?? result.freshness)}</Badge>
            <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em]">{st.label}</span>
          </div>
          <p className="mt-1 text-[13px] font-medium">{result.headline}</p>
        </div>
        {result.status === 'LIVE_DATA_UNAVAILABLE' && (
          <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50/60 p-2.5 text-[12px] text-ink">
            <p>{result.explanation.what_it_means}</p>
            <p className="mt-1">{result.explanation.why}</p>
            <p className="mt-1 text-ink/80" data-testid="latest-known">{result.explanation.latest_available}</p>
          </div>
        )}
      </Question>

      <Question n={2} title="Where did we look?">
        <Row k="Area" v={<span className="text-[12px]">{result.location.label}</span>} />
        {result.coverage && (
          <Row k="Squares with a good reading" v={`${result.coverage.cells_with_valid_retrieval}/${result.coverage.cells_sampled} cells (${Math.round(result.coverage.coverage_fraction * 100)}%)`} hint="Cells with a valid satellite retrieval in the window" />
        )}
        {result.spatial_resolution && <Row k="Detail of the satellite" v={<span className="text-[11.5px]">{isMethane(result) ? '5.5 × 7 km native · 27.75 km cells' : result.spatial_resolution}</span>} hint={result.spatial_resolution} />}
        <Row k="Dates covered" v={result.observation_window_start ? `${result.observation_window_start.slice(0, 10)} → ${result.observation_window_end?.slice(0, 10)}` : '—'} hint="30-day median composite, the same aggregation as the training data" />
      </Question>

      <Question n={3} title="How sure are we?">
        {v && (
          <p className="mb-2 text-[12px] leading-relaxed text-ink">
            <span className="font-semibold">{v.label}.</span> {v.summary}
          </p>
        )}
        {result.model && <ModelRows result={result} />}
        {result.status === 'NO_ENHANCEMENT_DETECTED' && !isMethane(result) && (
          <>
            <Row k="Most unusual square" v={qty(result.summary.value, result.unit)} />
            <Row k="Its usual level" v={qty(result.summary.baseline_value, result.unit)} hint="Same cell, same calendar month, 2024–2025 archive" />
            <Row k="How unusual (score)" v={result.summary.seasonal_z?.toFixed(2) ?? '—'} hint="How many times bigger than its normal ups and downs; 3 or more counts as unusual" />
          </>
        )}
        {result.status === 'NO_ENHANCEMENT_DETECTED' && isMethane(result) && (
          <>
            <Row k="Most unusual square" v={ppb(result.summary.methane_ppb)} />
            <Row k="Its usual level" v={ppb(result.summary.baseline_ppb)} hint={result.summary.baseline_kind ?? ''} />
            <Row k="Difference from usual" v={signed(result.summary.deviation_ppb)} />
            {result.summary.model_kind === 'supervised'
              ? <Row k="Highest computer score (0–1)" v={fmtScore(result.summary.plume_probability)} hint={`Ranking score (0–1), not a probability. Decision threshold ${fmtScore(result.model?.threshold)}`} />
              : <Row k="How unusual (rank)" v={result.summary.model_percentile?.toFixed(2) ?? '—'} />}
          </>
        )}
        {isMethane(result) && (cm || emit) && (
          <div className="mt-1">
            {cm && <Row k="Plumes photographed (Carbon Mapper)" v={cm.available ? `${cm.plumes_in_search} in search area` : 'unavailable'} hint={`Independent airborne/satellite plume catalogue · ${cm.classification}${cm.latest_plume_in_search ? ` · latest ${cm.latest_plume_in_search}` : ''}`} />}
            {emit && <Row k="NASA EMIT pictures" v={emit.available ? `${emit.granules_last_2_years ?? 0} in 2 years${emit.in_observation_window ? ' · in window' : ''}` : 'unavailable'} hint={`Imaging-spectrometer coverage · ${emit.classification}`} />}
          </div>
        )}
        {result.missing.length > 0 && (
          <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11.5px] text-amber-700" data-testid="live-missing">
            <div className="mb-0.5 font-semibold">Missing or limited evidence</div>
            <ul className="list-disc space-y-0.5 pl-4">{result.missing.map((m) => <li key={m}>{m}</li>)}</ul>
          </div>
        )}
      </Question>

      <Question n={4} title="Weather at the time">
        {selected ? (
          <div>
            {selected.wind.available
              ? <Row k="Wind (weather model)" v={`${selected.wind.speed_ms?.toFixed(1)} m/s from ${compass(selected.wind.direction_from_deg)}`} hint={`${selected.wind.source} · ${selected.wind.valid_time_utc}`} />
              : <Row k="Wind" v="not available" hint="No modelled wind for this overpass" />}
            {selected.wind.temperature_c != null && <Row k="Temperature (weather model)" v={`${selected.wind.temperature_c.toFixed(1)} °C`} />}
            {selected.wind.cloud_cover_pct != null && <Row k="Cloud cover (weather model)" v={`${Math.round(selected.wind.cloud_cover_pct)}%`} hint="Cloud reduces valid Sentinel-5P retrievals" />}
            {selected.metar && <Row k={`Measured · ${selected.metar.station}`} v={selected.metar.wind_variable ? 'variable wind' : selected.metar.wind_speed_ms === 0 ? 'calm' : `${selected.metar.wind_speed_ms ?? '—'} m/s · ${selected.metar.wind_direction_deg ?? '—'}°`} hint={`${selected.metar.station_name} · ${selected.metar.distance_km} km`} />}
            {isMethane(selected) && selected.cams.record && <Row k="Forecast model (CAMS, past data)" v={`${selected.cams.record.value} ppb · ${selected.cams.record.period}`} hint={selected.cams.note} />}
            {(selected.explanation.environmental_conditions ?? selected.explanation.environmental_context) && <p className="mt-1.5 text-[12px] leading-relaxed text-ink">{selected.explanation.environmental_conditions ?? selected.explanation.environmental_context}</p>}
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted">Wind spreads and dilutes enhancements; cloud and aerosol reduce valid retrievals.</p>
          </div>
        ) : (
          <p className="text-[12px] text-muted">{result.findings.length > 0 ? 'Select a finding to see wind, temperature and cloud at its overpass.' : 'No finding to assess conditions for.'}</p>
        )}
      </Question>

      <Question n={5} title="What does this mean?">
        {result.explanation.what_it_means && result.status !== 'LIVE_DATA_UNAVAILABLE' && <p className="text-[12px] leading-relaxed text-ink">{result.explanation.what_it_means}</p>}
        {result.explanation.why && result.status !== 'LIVE_DATA_UNAVAILABLE' && <p className="mt-1 text-[12px] leading-relaxed text-ink">{result.explanation.why}</p>}
        {v?.meaning && <p className="mt-1 text-[12px] leading-relaxed text-ink">{v.meaning}</p>}
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{result.explanation.scientific_limitation ?? 'An atmospheric anomaly is not a confirmed leak. Source attribution and field verification are needed to establish a physical emission.'}</p>
      </Question>

      {selected && (
        <div className="pt-1">
          <div className="mb-1.5 px-1 text-[12.5px] font-semibold text-ink">Selected finding · {selected.ref}{selected.place?.name ? ` · ${selected.place.name}` : ''}</div>
          <FindingPanel f={selected} result={result} onThermal={onThermal} />
        </div>
      )}

      <details className="rounded-xl border border-line/70 bg-white/75 p-3" data-testid="live-provenance">
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Data provenance &amp; report</summary>
        <div className="mt-2">
          <Row k="Investigation ID" v={<span data-testid="live-id">{result.id}</span>} />
          <Row k="Investigation time" v={fmtUtc(result.created_at)} hint="When this investigation was generated" />
          <Row k="Gas" v={result.gas ?? 'Methane (CH₄)'} />
          <Row k="Newest satellite pass" v={<span data-testid="live-obs-time">{fmtUtc(result.observation_time)}</span>} hint="Newest valid satellite overpass in the area" />
          <Row k="Satellite file name" v={<span className="text-[11px]" data-testid="live-product-id">{result.product_id ?? '—'}</span>} hint={result.processor_version ? `processor ${result.processor_version}` : 'newest product used'} />
          <Row k="Satellite processing date" v={<span data-testid="live-processing">{fmtUtc(result.processing_time ?? null)}</span>} hint={`L2 processing timestamp from the product ID${result.product_id ? ` (${result.product_id})` : ''}; Earth Engine ingestion ${fmtUtc(result.ee_ingestion_time ?? null)}`} />
          {result.coverage?.observation_age_days != null && <Row k="How old the data is" v={`${result.coverage.observation_age_days.toFixed(1)} days`} />}
          <Row k="Downloaded at" v={<span data-testid="live-retrieved">{fmtUtc(result.retrieval_at)}{result.cache_hit ? ' (cache)' : ''}</span>} hint="When the provider returned these data; a cache hit keeps the original retrieval time" />
          <Row k="Data from" v={<span className="text-[11px]">{result.provider}</span>} />
          <Row k="Data product" v={<span className="text-[11px]">{result.dataset}</span>} />
        </div>
      </details>
        </div>
      </details>
      <a href={`/api/live/investigations/${encodeURIComponent(result.id)}/report`} target="_blank" rel="noreferrer" data-testid="live-pdf"
        className="btn w-full no-underline hover:no-underline">Download investigation report (PDF)</a>
    </div>
  )
}

const FEATURE_LABEL: Record<string, string> = {
  local_enhancement_ppb: 'above neighbours', neighbour_std_ppb: 'neighbour variability', spatial_deviation_ppb: 'above India level',
  temporal_delta_ppb: 'change vs prior months', temporal_z: 'change vs prior months (z)', xch4_ppb: 'methane level',
  wind_speed_ms: 'wind speed', wind_u_ms: 'east-west wind', wind_v_ms: 'north-south wind', temperature_2m_k: 'temperature',
  precipitation_m: 'rainfall', aod: 'aerosol', uncertainty_ppb: 'uncertainty', neighbour_count: 'neighbour coverage',
  surface_pressure_pa: 'surface pressure', aerosol_height_m: 'aerosol height', quality_limited: 'quality flag',
}

function pct(v: number | null | undefined): string {
  return v == null ? '—' : `${(v * 100).toFixed(1)}%`
}

function ModelRows({ result }: { result: LiveResult }) {
  const m = result.model!
  if (m.kind === 'baseline')
    return (
      <div data-testid="live-model">
        <Row k="Method" v={<span className="text-[11px]">{m.name} {m.version} · robust seasonal baseline</span>} hint={m.role ?? ''} />
        <Row k="Learning model" v={<span className="text-[11px]">not used · no confirmed examples to learn from</span>} hint={m.labels} />
      </div>
    )
  if (m.kind !== 'supervised') return <Row k="Model" v={`${m.name} ${m.version} · no refit`} />
  const t = m.test_metrics ?? {}
  return (
    <div data-testid="live-model">
      <Row k="Computer model" v={<span className="text-[11px]">{m.name} {m.version} · {m.algorithm}</span>} hint={`Supervised plume classifier (primary), applied without refitting. ${m.labels}`} />
      <Row k="How well it tested" v={<span className="text-[11px]">test precision {pct(t.precision)} · recall {pct(t.recall)} · ROC-AUC {t.roc_auc?.toFixed(2) ?? '—'}</span>}
        hint={`Independent 2025 H2 test split, positive prevalence ${pct(t.prevalence)}. ${m.meets_promotion_criteria ? '' : 'Below the pre-declared promotion criteria: weak skill, treat as experimental.'}`} />
      {result.supplementary_model && <Row k="Backup method" v={<span className="text-[11px]">{result.supplementary_model.name} {result.supplementary_model.version}</span>} hint="Isolation Forest anomaly detector" />}
    </div>
  )
}

function FindingPanel({ f, result, onThermal }: { f: LiveFinding; result: LiveResult; onThermal: (u: string | null) => void }) {
  const independent = f.source.kind === 'independent_detection'
  const methane = isMethane(f)
  const e = f.explanation
  const pick = (a?: string, b?: string) => a ?? b ?? ''
  return (
    <div className="space-y-2" data-testid="finding-panel" data-ref={f.ref}>
      {f.verification ? <VerificationPanel v={f.verification} /> : <p className="text-[11px] text-muted">No verification assessment is stored for this finding.</p>}
      <details className="rounded-xl border border-line/70 bg-white/75 p-3" open data-testid="finding-reference">
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Reference observations · plumes, surface, thermal, confirmation</summary>
        <div className="mt-1">
          <ReferenceEvidence lat={f.lat} lon={f.lon} at={f.observation.latest_overpass_utc ?? result.observation_time ?? result.created_at} pollutant={f.pollutant ?? result.pollutant ?? 'CH4'} />
        </div>
      </details>
      <details className="rounded-xl border border-line/70 bg-white/75 p-3" open>
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Surroundings · imagery, places, street level</summary>
        <div className="mt-2"><ContextPanel lat={f.lat} lon={f.lon} onThermal={onThermal} /></div>
      </details>
      <Section title={`Investigation result · ${f.ref}`}>
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <SeverityChip severity={f.severity} />
          <Badge cls={FRESH_STYLE[f.observation.classification] ?? FRESH_STYLE.UNAVAILABLE}>{plainFreshness(f.observation.classification)}</Badge>
          <span className="text-[12px] font-medium text-amber-700">{!isEnhancement(f) ? `Model anomaly — ${f.signal ? f.signal.label.toLowerCase() : 'no measured enhancement'}` : methane ? 'Measured methane enhancement — not a confirmed leak' : f.pollutant === 'AER_AI' ? 'Absorbing-aerosol anomaly (smoke or dust; not PM2.5/PM10)' : `${f.pollutant} column above its seasonal baseline — not an attributed emission`}</span>
        </div>
        <Row k="Map position" v={<span data-testid="finding-coords">{f.lat.toFixed(4)}, {f.lon.toFixed(4)}</span>} hint="Centre of the 28 km satellite square" />
        <Row k="Gas" v={result.gas ?? 'Methane (CH₄)'} />
        {methane ? (
          <>
            <Row k="Methane measured" v={<span data-testid="finding-value">{ppb(f.measured.xch4_30d_median_ppb)}</span>} hint="Middle value of the last 30 days of methane readings for the air above this square" />
            <Row k="Usual level" v={ppb(f.baselines.seasonal_ppb)} hint={f.baselines.seasonal_kind ?? ''} />
            <Row k="Difference from usual" v={<span data-testid="finding-deviation">{signed(f.baselines.seasonal_deviation_ppb)}</span>} />
          </>
        ) : (
          <>
            <Row k="Gas measured" v={<span data-testid="finding-value">{qty(f.measured.value, f.measured.unit)}</span>} hint="30-day median of valid near-real-time passes" />
            <Row k="Usual level" v={qty(f.baselines.seasonal_ppb, f.measured.unit)} hint={f.baselines.seasonal_kind ?? ''} />
            <Row k="Difference from usual" v={<span data-testid="finding-deviation">{sqty(f.baselines.seasonal_deviation_ppb, f.measured.unit)}</span>} />
            <Row k="How unusual (score)" v={<span data-testid="finding-z">{f.model.score.toFixed(2)}</span>} hint="How many times bigger the difference is than this square's normal ups and downs; 3 or more counts as unusual" />
          </>
        )}
        {f.model.kind === 'supervised' && (
          <>
            <Row k="Methane vs normal" v={<span data-testid="finding-signal" className="text-[11px]">{f.signal?.label ?? '—'}</span>} hint={f.signal ? `Rule: ${f.signal.rule}` : ''} />
            {f.screening && (
              <Row k="Overall result" v={<span data-testid="finding-screening" className="text-[11px]">{f.screening.label}</span>}
                hint={`${f.screening.meaning} ${f.screening.why.join('; ')}. ${f.screening.never}`} />
            )}
            <Row k="Computer says" v={<span data-testid="finding-class" className="text-[11px]">{plainClass(f.model.predicted_class)}</span>} hint={`${f.model.name} ${f.model.version} · supervised plume classifier. A model pattern, not a measurement of elevated methane.`} />
            {(f.model.input_validation?.outside_validated_conditions?.length ?? 0) > 0 && (
              <Row k="Unusual inputs" v={<span className="text-[11px]">Outside the range the model was tested on: {f.model.input_validation!.outside_validated_conditions.map((x) => FEATURE_LABEL[x] ?? x).join(', ')}</span>}
                hint="These inputs lie outside the 0.5–99.5 percentile range of the data the model was validated on, so its score is less reliable here." />
            )}
            <Row k="Computer score (0–1)" v={<span data-testid="finding-probability">{fmtScore(f.model.plume_probability)}</span>} hint={`${f.model.probability_meaning ?? ''} Ranking score from 0 to 1, not a probability. Threshold ${fmtScore(f.model.threshold)}.`} />
            {(f.model.contributions?.length ?? 0) > 0 && (
              <Row k="What drove the score" v={<span className="text-[11.5px]" data-testid="finding-factors">{f.model.contributions!.slice(0, 3).map((c) => `${FEATURE_LABEL[c.feature] ?? c.feature} ${c.contribution_log_odds > 0 ? '↑' : '↓'}`).join(' · ')}</span>} hint="Per-cell TreeSHAP contributions: ↑ pushes towards the plume class, ↓ away from it" />
            )}
          </>
        )}
        {f.model.kind === 'baseline'
          ? <Row k="Method" v={<span className="text-[11px]">{f.model.name} {f.model.version} · statistical baseline</span>} hint="No supervised model: no independent labelled events exist for this pollutant." />
          : <Row k={f.model.kind === 'supervised' ? 'Supplementary anomaly score' : 'Anomaly score (percentile)'} v={`${f.model.score.toFixed(4)} (${f.model.percentile?.toFixed(2) ?? '—'})`} hint="Isolation Forest decision score; lower is more unusual. Not a leak probability." />}
        <Row k="Satellite passed over" v={fmtUtc(f.observation.latest_overpass_utc)} />
        <Row k="Data processed" v={fmtUtc(f.observation.processing_utc ?? null)} hint={f.observation.product_id ?? ''} />
        <Row k="Data source" v={<span className="text-[11px]">Sentinel-5P TROPOMI · {f.observation.dataset ?? 'Google Earth Engine'}</span>} />
        <Row k="Data quality" v={f.evidence_quality} />
      </Section>
      {([
        ['What was observed?', pick(e.what_was_observed, e.what_it_means)],
        ['Why was it flagged?', e.why_flagged],
        ['Where was it observed?', e.where_observed ?? ''],
      ] as const).map(([t, text]) => text && <Section key={t} title={t}><p className="text-[12px] leading-relaxed text-ink">{text}</p></Section>)}
      <Section title="Possible source">
        <div className="mb-1"><Badge cls={independent ? 'border-forest-300 bg-forest-50 text-forest-700' : 'border-amber-300 bg-amber-50 text-amber-700'}>{independent ? 'Independent detection' : 'Unknown · illustrative origin'}</Badge></div>
        <p className="text-[12px] leading-relaxed text-ink">{e.possible_source}</p>
        {f.nearby_plumes.length > 0 && (
          <ul className="mt-1.5 space-y-0.5 text-[11px] text-ink/80">
            {f.nearby_plumes.map((p) => (
              <li key={p.plume_id ?? `${p.lat}`}>Carbon Mapper {String(p.observed_at).slice(0, 10)} · {p.distance_km} km · {p.sector ?? 'sector n/a'}</li>
            ))}
          </ul>
        )}
        {f.infrastructure.available && (f.infrastructure.features?.length ?? 0) > 0 && (
          <ul className="mt-1.5 max-h-28 space-y-0.5 overflow-y-auto scroll-thin text-[11px] text-ink/80">
            {f.infrastructure.features!.slice(0, 12).map((i) => (
              <li key={i.osm_id}>{i.kind.replace('_', ' ')} · {i.name ?? 'unnamed'} · {i.distance_km} km (OSM)</li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Evidence quality"><p className="text-[12px] leading-relaxed text-ink">{e.evidence_quality ?? `${f.evidence_quality}: ${f.evidence_notes.join('; ')}`}</p></Section>
      <Section title="Limitations" tone="border-line">
        <p className="text-[12px] leading-relaxed text-ink/80">{pick(e.limitations, e.scientific_limitation)}</p>
        <p className="mt-1 text-[11.5px] text-muted">{f.visual.note}</p>
      </Section>
      {isMethane(f) && <FindingIntelligence invId={result.id} findingRef={f.ref} />}
      <EvidenceLedger f={f} result={result} />
      <details className="rounded-lg border border-line bg-mist/70 p-3 text-[11px]" data-testid="finding-technical">
        <summary className="cursor-pointer font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Technical details</summary>
        <div className="mt-2">
          <Row k="Model" v={`${f.model.name} ${f.model.version}`} />
          {f.model.kind === 'supervised' && f.model.supplementary && <Row k="Backup method" v={`${f.model.supplementary.name} ${f.model.supplementary.version}`} />}
          <Row k="Anomaly band" v={<span className="text-[11.5px]">{f.model.band}</span>} />
          {(f.model.missing_features?.length ?? 0) > 0 && <Row k="Missing features" v={<span className="text-[11.5px]">{f.model.missing_features!.join(', ')}</span>} hint="Handled as missing values by the model" />}
          {f.model.contributions?.map((c) => <Row key={`c-${c.feature}`} k={`contribution · ${c.feature}`} v={`${c.contribution_log_odds > 0 ? '+' : ''}${c.contribution_log_odds.toFixed(3)} (value ${c.value ?? '—'})`} />)}
          {methane ? (
            <>
              <Row k="Latest single pass" v={ppb(f.measured.xch4_latest_overpass_ppb)} />
              <Row k="vs India window median" v={signed(f.baselines.spatial_deviation_ppb)} />
              <Row k="Prior-window mean" v={ppb(f.baselines.recent_prior_windows_mean_ppb)} />
              <Row k="Temporal z" v={f.baselines.temporal_z?.toFixed(2) ?? '—'} />
              <Row k="Uncertainty / AOD" v={`${f.measured.uncertainty_ppb ?? '—'} ppb / ${f.measured.aerosol_optical_depth ?? '—'}`} />
            </>
          ) : (
            <>
              <Row k="vs India window median" v={sqty(f.baselines.spatial_deviation_ppb, f.measured.unit)} />
              <Row k="Prior-window mean" v={qty(f.baselines.recent_prior_windows_mean_ppb, f.measured.unit)} />
            </>
          )}
          <Row k="Passes in window" v={f.observation.n_overpass ?? '—'} />
          <Row k="Window" v={`${f.observation.window_start.slice(0, 10)} → ${f.observation.window_end.slice(0, 10)}`} />
          <Row k="Retrieved" v={fmtUtc(f.observation.retrieval_at)} />
          <Row k="Region" v={result.location.state ?? result.location.label} />
          {Object.entries(f.model.inputs).map(([k, v]) => <Row key={k} k={`input · ${k}`} v={v ?? '—'} />)}
        </div>
      </details>
    </div>
  )
}

const CLASS_COLORS: Record<string, string> = {
  CONFIRMED_EMISSION: '#ef4444', HIGH_CONFIDENCE_SUSPECTED: '#f97316', POSSIBLE_EMISSION: '#facc15',
  UNVERIFIED_ANOMALY: '#cbd5e1', LIKELY_FALSE_POSITIVE: '#64748b', INSUFFICIENT_DATA: '#475569',
}

// One plain-language paragraph built only from the stored result: what was measured, when, and what it means.
function PlainSummary({ result }: { result: LiveResult }) {
  const gas = result.gas ?? 'Methane (CH₄)'
  const when = result.observation_time ? `${fmtUtc(result.observation_time)}` : null
  const age = result.freshness_now?.age_days ?? result.coverage?.observation_age_days ?? null
  const n = result.findings.length
  const flagged = result.cells.filter((c) => c.flagged).length || n
  const scored = result.summary?.cells_scored ?? result.cells.length
  const v = result.verification
  let text: string
  if (result.status === 'LIVE_DATA_UNAVAILABLE') text = `We could not get new satellite data for ${gas} over ${result.location.label}. Nothing was checked, and older data was not used instead.`
  else if (result.status === 'INSUFFICIENT_EVIDENCE') text = `${gas} over ${result.location.label} could not be checked: ${result.insufficient_reason ?? 'the satellite data was too poor'}. This does not mean there is no gas.`
  else if (n === 0) text = `The satellite last measured ${gas} over ${result.location.label} on ${when}${age != null ? ` (${age.toFixed(1)} days ago)` : ''}. We checked ${scored} squares (about 28 km each) and none had more than its usual amount for this time of year. This is not an all-clear: small releases, or ones hidden by cloud, cannot be seen.`
  else {
    const e = result.findings.filter(isEnhancement).length
    const measured = e === n ? `In all ${n} of them, methane is clearly higher than usual.`
      : e === 0 ? `In none of them is ${isMethane(result) ? 'methane' : 'the gas'} clearly higher than usual, so these are computer flags only.`
      : `In ${e} of them, methane is clearly higher than usual; the other ${n - e} are computer flags only.`
    text = `The satellite last measured ${gas} over ${result.location.label} on ${when}${age != null ? ` (${age.toFixed(1)} days ago)` : ''}. The computer flagged ${flagged} of ${scored} squares${flagged > n ? `; the ${n} strongest were checked in detail` : ''}. ${measured} After checking data quality, repeat sightings, nearby squares, wind and other satellites, the result is: ${v?.summary ?? 'not checked yet'}.`
  }
  return (
    <div data-testid="plain-summary">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="text-[11.5px] font-medium text-muted">Result</span>
        {v && <ClassBadge code={v.classification} label={v.label} />}
      </div>
      <p className="text-[12.5px] leading-relaxed text-ink">{text}</p>
      {v?.meaning && n > 0 && <p className="mt-1 text-[11.5px] text-ink/80">{v.meaning}</p>}
      <p className="mt-1.5 text-[11.5px] leading-snug text-muted/80">{v?.disclaimer ?? 'Satellite-detected atmospheric anomalies indicate unusual observations and do not independently establish the presence, exact location or cause of a gas leak. Confirmation requires appropriate independent measurement or authoritative verification.'}</p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Simple result view: what was found, and exactly where (real OSM place names)
// ---------------------------------------------------------------------------

const placeCache = new Map<string, Promise<OsmPlace | null>>()

/** Place stored with the investigation, or (for investigations saved before naming existed) looked up from OSM. */
function usePlace(stored: OsmPlace | undefined, lat: number, lon: number): { place: OsmPlace | null; loading: boolean } {
  const [place, setPlace] = useState<OsmPlace | null>(stored ?? null)
  const [loading, setLoading] = useState(!stored)
  useEffect(() => {
    if (stored) { setPlace(stored); setLoading(false); return }
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`
    let p = placeCache.get(key)
    if (!p) {
      p = api<OsmPlace>(`/live/place?lat=${lat}&lon=${lon}`).catch(() => null)
      placeCache.set(key, p)
    }
    let alive = true
    setLoading(true)
    p.then((v) => { if (alive) { setPlace(v); setLoading(false) } })
    return () => { alive = false }
  }, [stored, lat, lon])
  return { place, loading }
}

function PlaceName({ place, loading, lat, lon, testid }: { place: OsmPlace | null; loading: boolean; lat: number; lon: number; testid?: string }) {
  const coords = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`
  if (loading) return <span className="text-muted" data-testid={testid}>Looking up place name…</span>
  if (!place?.found || !place.name) {
    return (
      <span data-testid={testid} title={place?.reason ?? 'OpenStreetMap could not be reached'}>
        {coords} <span className="text-[11px] font-normal text-muted">· no named place in OpenStreetMap</span>
      </span>
    )
  }
  return <span data-testid={testid} title={place.display_name ?? place.name}>{place.name}</span>
}

const HEADLINE: Record<LiveStatus, { title: (methane: boolean) => string; cls: string }> = {
  ENHANCEMENT_DETECTED: { title: (m) => (m ? 'More methane than normal found' : 'Higher-than-normal gas found'), cls: 'border-amber-300 bg-amber-50 text-amber-700' },
  MODEL_ANOMALY_NO_ENHANCEMENT: { title: (m) => `Flagged by the computer, but ${m ? 'methane' : 'gas'} is not higher than normal`, cls: 'border-slate-300 bg-mist/70 text-ink' },
  NO_ENHANCEMENT_DETECTED: { title: () => 'Nothing unusual found', cls: 'border-sky-300 bg-sky-50 text-sky-700' },
  INSUFFICIENT_EVIDENCE: { title: () => 'Not enough data to tell', cls: 'border-slate-300 bg-mist/70 text-ink' },
  LIVE_DATA_UNAVAILABLE: { title: () => 'No new satellite data available', cls: 'border-rose-300 bg-rose-50 text-rose-700' },
}

const isEnhancement = (f: LiveFinding) => (f.finding_type ? f.finding_type === 'ENHANCEMENT' : Boolean(f.signal?.enhanced))

function ResultHeadline({ result }: { result: LiveResult }) {
  const methane = isMethane(result)
  const h = HEADLINE[result.status]
  const c = result.location.centroid
  const { place, loading } = usePlace(result.location.place, c.lat, c.lon)
  const fn = result.freshness_now
  const n = result.findings.length
  const e = result.findings.filter(isEnhancement).length
  const count = result.status === 'ENHANCEMENT_DETECTED' ? ` · ${e} of ${n} flagged location${n > 1 ? 's' : ''}`
    : result.status === 'MODEL_ANOMALY_NO_ENHANCEMENT' ? ` · ${n} flagged location${n > 1 ? 's' : ''}` : ''
  return (
    <div className={`rounded-xl border p-3 ${h?.cls ?? 'border-line bg-mist text-ink'}`} data-testid="result-headline" data-status={result.status}>
      <div className="flex items-start justify-between gap-2">
        <div className="text-[15px] font-semibold leading-tight" data-testid="result-title">{h ? h.title(methane) : result.status}{count}</div>
        <Badge cls={FRESH_STYLE[(fn?.state as keyof typeof FRESH_STYLE) ?? result.freshness] ?? FRESH_STYLE.DELAYED}>{plainFreshness(fn?.state ?? result.freshness)}</Badge>
      </div>
      {(result.status === 'ENHANCEMENT_DETECTED' || result.status === 'MODEL_ANOMALY_NO_ENHANCEMENT') && (
        <p className="mt-1 text-[12px] leading-snug opacity-90" data-testid="result-headline-text">{result.headline}</p>
      )}
      <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-[12px] text-ink">
        <dt className="text-muted">Searched area</dt>
        <dd className="min-w-0 break-words font-medium">{result.location.kind === 'state' || result.location.kind === 'ga' ? result.location.label : <PlaceName place={place} loading={loading} lat={c.lat} lon={c.lon} testid="area-place" />}</dd>
        <dt className="text-muted">Gas</dt>
        <dd>{result.gas ?? 'Methane (CH₄)'}</dd>
        {result.observation_time && <><dt className="text-muted">Satellite pass</dt><dd>{fmtUtc(result.observation_time)}</dd></>}
        <dt className="text-muted">Data</dt>
        <dd className="min-w-0 break-words">{result.provider}</dd>
      </dl>
    </div>
  )
}

function findingValues(f: LiveFinding): { value: string; baseline: string; deviation: string } {
  if (isMethane(f)) {
    const unc = f.signal?.uncertainty ?? f.measured.uncertainty_ppb
    return { value: ppb(f.measured.xch4_30d_median_ppb), baseline: ppb(f.baselines.seasonal_ppb), deviation: `${signed(f.baselines.seasonal_deviation_ppb)}${unc != null ? ` (±${unc.toFixed(1)})` : ''}` }
  }
  return { value: qty(f.measured.value, f.measured.unit), baseline: qty(f.baselines.seasonal_ppb, f.measured.unit), deviation: sqty(f.baselines.seasonal_deviation_ppb, f.measured.unit) }
}

function signalNote(f: LiveFinding): string | null {
  const s = f.signal
  if (!s || s.enhanced) return null
  const gas = isMethane(f) ? 'Methane' : 'The measured column'
  if (s.code === 'NOT_ELEVATED') return `${gas} here is not above its usual level. The computer flagged this square for other reasons (its neighbours, a recent change, or the weather), not because methane is higher.`
  if (s.code === 'WITHIN_UNCERTAINTY') return `${gas} is only ${s.deviation?.toFixed(1)} ppb above its usual level. The satellite can be off by about ±${s.uncertainty?.toFixed(1)} ppb, so this is too small to be sure.`
  return 'There is no record of the usual level for this square, so we cannot say whether methane is higher.'
}

function AnomalyRow({ f, active, onSelect }: { f: LiveFinding; active: boolean; onSelect: (ref: string) => void }) {
  const { place, loading } = usePlace(f.place, f.lat, f.lon)
  const v = findingValues(f)
  const enhanced = isEnhancement(f)
  const color = enhanced ? (f.verification ? CLASS_COLORS[f.verification.classification] : SEV_HEX[f.severity] ?? SEV_HEX.low) : '#94a3b8'
  const note = signalNote(f)
  return (
    <li>
      <button
        data-ref={f.ref}
        data-finding-type={enhanced ? 'ENHANCEMENT' : 'MODEL_ANOMALY'}
        data-signal={f.signal?.code}
        onClick={() => onSelect(f.ref)}
        aria-pressed={active}
        className={`w-full rounded-lg border p-2.5 text-left transition-colors ${active ? 'border-forest-300 bg-forest-50' : 'border-line bg-white hover:bg-mist'}`}
      >
        <div className="flex items-start gap-2">
          <MapPin size={15} className="mt-0.5 shrink-0" style={{ color }} />
          <div className="min-w-0 flex-1">
            <div className="break-words text-[13px] font-semibold leading-snug text-ink"><PlaceName place={place} loading={loading} lat={f.lat} lon={f.lon} testid="finding-place" /></div>
            <div className="mt-0.5 text-[11px] tabular-nums text-muted">{f.lat.toFixed(4)}°, {f.lon.toFixed(4)}° · {f.ref}{f.verification ? ` · ${f.verification.label}` : ''}</div>
            <div className="mt-1.5 grid grid-cols-3 gap-2 text-[11.5px]">
              <div><div className="text-muted">Measured</div><div className="font-medium tabular-nums text-ink">{v.value}</div></div>
              <div><div className="text-muted">Usual level</div><div className="tabular-nums text-ink">{v.baseline}</div></div>
              <div><div className="text-muted">Difference</div><div className="font-medium tabular-nums text-ink">{v.deviation}</div></div>
            </div>
            {note && <div className="mt-1.5 text-[11px] leading-snug text-muted" data-testid="finding-signal-note">{note}</div>}
          </div>
        </div>
      </button>
    </li>
  )
}

function AnomalyLocations({ result, selected, onSelect }: { result: LiveResult; selected: LiveFinding | null; onSelect: (ref: string) => void }) {
  if (result.findings.length === 0) return null
  const methane = isMethane(result)
  const groups = [
    { key: 'ENHANCEMENT', title: methane ? 'More methane than normal' : 'Higher than normal', sub: 'The satellite measured clearly more than usual for this place and time of year', items: result.findings.filter(isEnhancement) },
    { key: 'MODEL_ANOMALY', title: `Computer flag only (${methane ? 'methane' : 'gas'} not higher than normal)`, sub: 'The computer picked these out, but the measured amount is not clearly higher than usual. Shown so nothing is hidden.', items: result.findings.filter((f) => !isEnhancement(f)) },
  ].filter((g) => g.items.length > 0)
  return (
    <section className="rounded-xl border border-line/70 bg-white/75 p-3" data-testid="live-findings">
      <h3 className="mb-2 text-[13px] font-semibold text-ink">Places the satellite flagged</h3>
      <div className="space-y-3">
        {groups.map((g) => (
          <div key={g.key} data-group={g.key}>
            <div className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-ink">
              <span className={`inline-block h-2 w-2 rounded-full ${g.key === 'ENHANCEMENT' ? 'bg-amber-500' : 'bg-slate-400'}`} />{g.title} · {g.items.length}
            </div>
            <p className="mb-1.5 text-[11px] leading-snug text-muted">{g.sub}</p>
            <ul className="space-y-1.5">
              {g.items.map((f) => <AnomalyRow key={f.ref} f={f} active={selected?.ref === f.ref} onSelect={onSelect} />)}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] leading-snug text-muted">
        Place names are from OpenStreetMap at each location's centre point. A satellite cell is about 28 km across, so a
        finding covers the surrounding area, not one exact site. Select a location to fly to it.
      </p>
    </section>
  )
}

/** Plumes photographed by high-resolution satellites in the investigated area, in plain English (backend plume_catalogue.py). */
function DetectedPlumesCard({ dp }: { dp: NonNullable<LiveResult['detected_plumes']> }) {
  const [showAll, setShowAll] = useState(false)
  const [open, setOpen] = useState<number | null>(null)
  if (dp.error) {
    return <section className="rounded-xl border border-line/70 bg-white/75 p-3 text-[12px] text-muted" data-testid="detected-plumes">{dp.error}</section>
  }
  const sites = dp.sites ?? []
  const shown = showAll ? sites : sites.slice(0, 6)
  const found = (dp.counts?.plumes ?? 0) > 0
  return (
    <section className={`rounded-xl border p-3 ${found ? 'border-rose-200 bg-rose-50/50' : 'border-line/70 bg-white/75'}`} data-testid="detected-plumes">
      <div className="text-[11.5px] font-medium text-muted">Methane plumes photographed in this area</div>
      <p className="mt-1 text-[13px] font-semibold leading-snug text-ink" data-testid="detected-plumes-headline">{dp.headline}</p>
      {shown.length > 0 && (
        <ol className="mt-2 space-y-1.5" data-testid="detected-plume-sites">
          {shown.map((s, i) => (
            <li key={`${s.lat},${s.lon}`} className="rounded-lg border border-line/60 bg-white/80 p-2">
              <button type="button" className="w-full text-left text-[12px] leading-snug text-ink" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                <span className="font-semibold">{i + 1}.</span> {s.sentence}
                <span className="ml-1 text-[11px] text-sky-700">{open === i ? 'Hide' : 'Details'}</span>
              </button>
              {open === i && (
                <ul className="mt-1.5 space-y-0.5 border-t border-line/50 pt-1.5 text-[11.5px] text-ink/85">
                  {s.plumes.map((p) => (
                    <li key={p.id}>{fmtPlumeDate(p.date)} · {p.emission_text} · seen by {p.instrument === 'tan' ? 'Tanager' : p.instrument === 'emi' ? 'NASA EMIT' : (p.instrument ?? 'unknown instrument')} · {p.lat.toFixed(4)}, {p.lon.toFixed(4)}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
      {sites.length > 6 && (
        <button type="button" className="mt-1.5 text-[11.5px] font-medium text-sky-700" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer sites' : `Show all ${sites.length} sites`}
        </button>
      )}
      {(dp.points?.length ?? 0) > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-ink" data-testid="detected-plumes-points">
          {dp.points!.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      {dp.absence_note && <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{dp.absence_note}</p>}
    </section>
  )
}

function fmtPlumeDate(d: string) {
  const x = new Date(`${d}T00:00:00Z`)
  return x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function PlainSummaryCard({ result }: { result: LiveResult }) {
  return (
    <section className="rounded-xl border border-line/70 bg-white/75 p-3">
      <PlainSummary result={result} />
    </section>
  )
}
