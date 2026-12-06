import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { MapContainer, Rectangle, TileLayer, Tooltip, useMap } from 'react-leaflet'
import { useEffect } from 'react'
import { useApi } from '../api'
import { EmptyState, ErrorState, PageHeader } from '../components/ui'
import { Skeleton } from '../components/glass'

/* backend: app/intelligence.py (events-v1) */
interface MethaneEvent {
  id: string
  grid_cell: string
  lat: number
  lon: number
  state: string | null
  nearest_place: string | null
  nearest_place_km: number | null
  first_observed: string
  last_observed: string
  n_findings: number
  n_independent_acquisitions: number
  n_observed_windows: number | null
  flag_rate: number | null
  classification: string
  status: string
  evidence_quality: string | null
  independent_support: number
  max_probability: number | null
  max_deviation_ppb: number | null
  prior_events: number
}
interface EventsResponse {
  build: { n_events: number; built_at: string; rebuilt: boolean }
  rules: string
  summary: Record<string, number>
  events: MethaneEvent[]
  disclaimer: string
}
interface EventDetail extends MethaneEvent {
  detail: { rules: Record<string, string | number>; independent_windows: string[][]; observed_windows: string[][]; verification_classes: string[]; sources: string[]; uncertainty: string[] }
  observations: { investigation_id: string; finding_ref: string; window_start: string; window_end: string; latest_overpass: string | null; independent: number }[]
  other_events_in_cell: { id: string; first_observed: string; last_observed: string; classification: string }[]
}

const CLASSES = ['PERSISTENT PATTERN', 'RECURRING PATTERN', 'NEW OBSERVATION', 'INSUFFICIENT EVIDENCE'] as const
const TONE: Record<string, { chip: string; color: string }> = {
  'PERSISTENT PATTERN': { chip: 'border-red-200 bg-red-50 text-critical', color: '#b42318' },
  'RECURRING PATTERN': { chip: 'border-amber-300 bg-amber-50 text-amber-700', color: '#b45309' },
  'NEW OBSERVATION': { chip: 'border-forest-200 bg-forest-50 text-forest-700', color: '#2459e8' },
  'INSUFFICIENT EVIDENCE': { chip: 'border-line bg-mist text-muted', color: '#94a0b4' },
}
const MEANING: Record<string, string> = {
  'PERSISTENT PATTERN': '≥ 3 independent acquisitions, flagged in at least half of the windows in which the cell was observed',
  'RECURRING PATTERN': '≥ 2 independent acquisitions of the same cell, linked by gaps ≤ 120 days',
  'NEW OBSERVATION': 'one independent acquisition so far',
  'INSUFFICIENT EVIDENCE': 'observation quality or verification too weak to group meaningfully',
}
const HALF = 0.125 // half of the 0.25 deg analysis cell
const day = (t: string | null | undefined) => (t ? t.slice(0, 10) : '—')

function FitTo({ ev }: { ev: MethaneEvent | null }) {
  const map = useMap()
  useEffect(() => {
    if (ev) map.flyTo([ev.lat, ev.lon], 10, { duration: 0.6 })
  }, [ev, map])
  return null
}

function EventMap({ events, selected, onSelect }: { events: MethaneEvent[]; selected: MethaneEvent | null; onSelect: (e: MethaneEvent) => void }) {
  const [imagery, setImagery] = useState(false)
  return (
    <div className="relative h-full min-h-[420px] overflow-hidden rounded-xl border border-line" data-testid="events-map">
      <MapContainer center={[22.6, 80.5]} zoom={5} minZoom={3} maxZoom={13} scrollWheelZoom className="h-full w-full">
        {imagery ? (
          <TileLayer key="img" attribution='Imagery &copy; <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics'
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" maxZoom={17} />
        ) : (
          <TileLayer key="gray" attribution='Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, DeLorme, NAVTEQ'
            url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}" maxZoom={16} />
        )}
        {events.map((e) => {
          const on = selected?.id === e.id
          const c = TONE[e.classification]?.color ?? '#94a0b4'
          return (
            <Rectangle key={e.id} bounds={[[e.lat - HALF, e.lon - HALF], [e.lat + HALF, e.lon + HALF]]}
              pathOptions={{ color: c, weight: on ? 3 : 1, fillColor: c, fillOpacity: on ? 0.35 : 0.22, dashArray: on ? undefined : '3 3' }}
              eventHandlers={{ click: () => onSelect(e) }}>
              <Tooltip sticky>{e.classification.toLowerCase()} · cell centre near {e.nearest_place ?? '—'} ({e.nearest_place_km ?? '—'} km)</Tooltip>
            </Rectangle>
          )
        })}
        <FitTo ev={selected} />
      </MapContainer>
      <div className="absolute right-2 top-2 z-[500] flex gap-1">
        <button className={`btn h-7 px-2 text-[11px] ${!imagery ? 'btn-primary' : ''}`} onClick={() => setImagery(false)}>Map</button>
        <button className={`btn h-7 px-2 text-[11px] ${imagery ? 'btn-primary' : ''}`} onClick={() => setImagery(true)} data-testid="events-imagery">Satellite</button>
      </div>
      <div className="pointer-events-none absolute bottom-2 left-2 z-[500] max-w-[300px] rounded-lg border border-line bg-white/90 p-2 text-[10.5px] leading-snug text-ink/80">
        Each square is one 0.25° analysis cell (~28 km). It marks where the satellite saw the anomaly, not a source or a pipeline.
      </div>
    </div>
  )
}

function Detail({ id }: { id: string }) {
  const { data: d, loading, error, reload } = useApi<EventDetail>(`/intelligence/events/${encodeURIComponent(id)}`)
  if (loading) return <Skeleton className="h-48 w-full" />
  if (error || !d) return <ErrorState message={error ?? 'No event'} onRetry={reload} />
  const t = TONE[d.classification]
  return (
    <div className="space-y-3" data-testid="event-detail">
      <div>
        <div className="font-mono text-[10.5px] text-muted">{d.id}</div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <span className={`chip ${t?.chip}`}>{d.classification}</span>
          <span className="chip border-line bg-mist text-muted">{d.status}</span>
          {d.independent_support > 0 && <span className="chip border-forest-200 bg-forest-50 text-forest-700">plume catalogue entry nearby</span>}
        </div>
        <p className="mt-1.5 text-[11.5px] text-muted">{MEANING[d.classification]}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11.5px]">
        <dt className="text-muted">Nearest place</dt><dd className="text-ink">{d.nearest_place ?? '—'} · {d.nearest_place_km ?? '—'} km from cell centre</dd>
        <dt className="text-muted">State</dt><dd className="text-ink">{d.state ?? '—'}</dd>
        <dt className="text-muted">Cell centre</dt><dd className="font-mono text-ink">{d.lat.toFixed(3)}, {d.lon.toFixed(3)}</dd>
        <dt className="text-muted">First / latest</dt><dd className="text-ink">{day(d.first_observed)} → {day(d.last_observed)}</dd>
        <dt className="text-muted">Independent acquisitions</dt><dd className="text-ink">{d.n_independent_acquisitions} of {d.n_observed_windows ?? '—'} observed windows</dd>
        <dt className="text-muted">Finding records</dt><dd className="text-ink">{d.n_findings} (re-runs of a window are not independent)</dd>
        <dt className="text-muted">Max deviation</dt><dd className="text-ink">{d.max_deviation_ppb != null ? `+${d.max_deviation_ppb.toFixed(1)} ppb vs seasonal baseline` : '—'}</dd>
        <dt className="text-muted">Max model score</dt><dd className="text-ink">{d.max_probability?.toFixed(3) ?? '—'} <span className="text-muted">(ranking score)</span></dd>
        <dt className="text-muted">Verification</dt><dd className="text-ink">{d.detail.verification_classes.join(', ').replace(/_/g, ' ') || '—'}</dd>
        <dt className="text-muted">Sources</dt><dd className="text-ink">{d.detail.sources.join('; ')}</dd>
      </dl>
      <div>
        <div className="mb-1 text-[11.5px] font-semibold text-ink">Independent windows</div>
        <ol className="space-y-0.5 border-l border-line pl-3 text-[11px] text-ink/80">
          {d.detail.independent_windows.map(([a, b]) => <li key={b}>{day(a)} → {day(b)}</li>)}
        </ol>
      </div>
      <details className="text-[11px]">
        <summary className="cursor-pointer font-semibold text-ink">Linked findings ({d.observations.length})</summary>
        <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto scroll-thin">
          {d.observations.map((o) => (
            <li key={`${o.investigation_id}-${o.finding_ref}`}>
              <Link to={`/investigations?id=${encodeURIComponent(o.investigation_id)}`} className="font-mono text-forest-700">{o.investigation_id}</Link> · {o.finding_ref} · window ending {day(o.window_end)}
            </li>
          ))}
        </ul>
      </details>
      {d.other_events_in_cell.length > 0 && (
        <div className="text-[11px] text-ink/80"><b>Earlier events in this cell:</b> {d.other_events_in_cell.map((o) => `${day(o.first_observed)}–${day(o.last_observed)} (${o.classification.toLowerCase()})`).join('; ')}</div>
      )}
      <ul className="list-disc space-y-0.5 pl-4 text-[10.5px] text-muted">{d.detail.uncertainty.map((u) => <li key={u}>{u}</li>)}</ul>
    </div>
  )
}

export default function EventsPage() {
  const [cls, setCls] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [state, setState] = useState<string>('')
  const [selected, setSelected] = useState<MethaneEvent | null>(null)
  const { data, loading, error, reload } = useApi<EventsResponse>('/intelligence/events?limit=2000')
  const states = useMemo(() => [...new Set((data?.events ?? []).map((e) => e.state).filter(Boolean) as string[])].sort(), [data])
  const shown = useMemo(() => (data?.events ?? []).filter((e) => (!cls || e.classification === cls) && (!status || e.status === status) && (!state || e.state === state)), [data, cls, status, state])

  return (
    <div data-testid="events-page">
      <PageHeader eyebrow="Event intelligence" title="Methane events"
        subtitle={<>Repeated Sentinel-5P methane anomalies grouped by analysis cell and time (rules {data?.rules ?? 'events-v1'}). {data?.disclaimer}</>} />
      {loading && <div className="grid gap-3 lg:grid-cols-[1fr_380px]"><Skeleton className="h-[480px] w-full" /><Skeleton className="h-[480px] w-full" /></div>}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by classification">
            <button className={`chip ${!cls ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink'}`} onClick={() => setCls('')}>All · {data.events.length}</button>
            {CLASSES.map((c) => (
              <button key={c} title={MEANING[c]} className={`chip ${cls === c ? 'border-ink bg-ink text-white' : TONE[c].chip}`} onClick={() => setCls(cls === c ? '' : c)} data-testid={`events-filter-${c}`}>
                {c.toLowerCase()} · {data.summary[c] ?? 0}
              </button>
            ))}
            <select className="input h-8 w-auto text-[12px]" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
              <option value="">Any status</option><option value="ACTIVE">Active (≤ 45 days)</option><option value="DORMANT">Dormant</option>
            </select>
            <select className="input h-8 w-auto text-[12px]" value={state} onChange={(e) => setState(e.target.value)} aria-label="State">
              <option value="">All states</option>{states.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <span className="ml-auto text-[10.5px] text-muted">Built {day(data.build.built_at)} from stored live findings</span>
          </div>
          {data.events.length === 0 ? (
            <EmptyState title="No events yet" body="Events appear once live methane investigations have flagged cells." />
          ) : (
            <div className="grid gap-3 lg:grid-cols-[1fr_400px]">
              <div className="h-[clamp(420px,62vh,720px)]"><EventMap events={shown} selected={selected} onSelect={setSelected} /></div>
              <div className="card max-h-[clamp(420px,62vh,720px)] overflow-y-auto scroll-thin p-3">
                {selected ? (
                  <>
                    <button className="mb-2 text-[11px] text-forest-700 hover:underline" onClick={() => setSelected(null)}>← All events</button>
                    <Detail id={selected.id} />
                  </>
                ) : (
                  <ul className="divide-y divide-line/60" data-testid="events-list">
                    {shown.slice(0, 300).map((e) => (
                      <li key={e.id}>
                        <button className="w-full py-2 text-left hover:bg-mist/60" onClick={() => setSelected(e)}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-medium text-ink">{e.nearest_place ?? e.grid_cell}{e.state ? `, ${e.state}` : ''}</span>
                            <span className={`chip shrink-0 ${TONE[e.classification]?.chip}`}>{e.classification.toLowerCase()}</span>
                          </div>
                          <div className="text-[10.5px] text-muted">
                            {day(e.first_observed)} → {day(e.last_observed)} · {e.n_independent_acquisitions} independent acq. · {e.status.toLowerCase()}
                            {e.max_deviation_ppb != null ? ` · +${e.max_deviation_ppb.toFixed(1)} ppb` : ''}
                          </div>
                        </button>
                      </li>
                    ))}
                    {shown.length === 0 && <li className="py-6 text-center text-[12px] text-muted">No events match these filters.</li>}
                  </ul>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
