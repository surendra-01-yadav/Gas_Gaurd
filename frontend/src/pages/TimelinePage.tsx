import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useApi } from '../api'
import { EmptyState, ErrorState, Loading } from '../components/ui'
import { KindBadge, STATUS_LABEL, STATUS_TONE, type WorkspaceItem } from './WorkspacePage'

interface TimelineEvent {
  observation_date: string
  kind: 'live' | 'historical'
  runs: number
  ids: string[]
  latest_id: string
  label: string | null
  status: WorkspaceItem['status']
  methane_ppb: number | null
  deviation_ppb: number | null
  model: string | null
  model_score: number | null
  evidence_quality: string | null
  distance_km: number
  url: string
  repeat_note: string | null
}
interface TimelineResponse {
  centre: { lat: number; lon: number }
  radius_km: number
  events: TimelineEvent[]
  gaps: { from: string; to: string; days: number }[]
  assessment: string
  investigations: number
}

const PRESETS: [string, number, number][] = [['Delhi', 28.61, 77.21], ['Mumbai', 19.08, 72.88], ['Ahmedabad', 23.02, 72.57], ['Bengaluru', 12.97, 77.59], ['Upper Assam', 27.3, 95.3]]

function Chart({ events, sel, onSel }: { events: TimelineEvent[]; sel: number | null; onSel: (i: number) => void }) {
  const pts = events.map((e, i) => ({ ...e, i, t: new Date(e.observation_date).getTime() })).filter((e) => Number.isFinite(e.t))
  if (pts.length === 0) return null
  const W = 760
  const H = 170
  const t0 = Math.min(...pts.map((p) => p.t))
  const t1 = Math.max(...pts.map((p) => p.t))
  const vals = pts.map((p) => p.methane_ppb).filter((v): v is number => v != null)
  const lo = vals.length ? Math.min(...vals) - 5 : 0
  const hi = vals.length ? Math.max(...vals) + 5 : 1
  const X = (t: number) => 30 + ((t - t0) / Math.max(1, t1 - t0)) * (W - 50)
  const Y = (v: number) => 20 + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - 50)
  const col = (s: string) => (s === 'ANOMALY_DETECTED' ? '#f97316' : s === 'NO_ANOMALY_DETECTED' ? '#10b981' : '#94a3b8')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" data-testid="timeline-chart">
      <line x1={30} x2={W - 20} y1={H - 26} y2={H - 26} stroke="#cbd5e1" />
      {pts.map((p) => {
        const y = p.methane_ppb != null ? Y(p.methane_ppb) : H - 26
        return (
          <g key={p.i} onClick={() => onSel(p.i)} style={{ cursor: 'pointer' }}>
            <line x1={X(p.t)} x2={X(p.t)} y1={H - 26} y2={y} stroke="#e2e8f0" />
            <circle cx={X(p.t)} cy={y} r={sel === p.i ? 7 : 5} fill={col(p.status)} stroke={p.kind === 'live' ? '#065f46' : '#6d28d9'} strokeWidth={sel === p.i ? 2.5 : 1.5}>
              <title>{p.observation_date} · {STATUS_LABEL[p.status]}{p.methane_ppb != null ? ` · ${p.methane_ppb.toFixed(1)} ppb` : ' · no single value (archive)'}</title>
            </circle>
          </g>
        )
      })}
      <text x={30} y={H - 8} fontSize={10} fill="#64748b">{new Date(t0).toISOString().slice(0, 10)}</text>
      <text x={W - 20} y={H - 8} fontSize={10} fill="#64748b" textAnchor="end">{new Date(t1).toISOString().slice(0, 10)}</text>
      {vals.length > 0 && <text x={30} y={14} fontSize={10} fill="#64748b">methane ppb (live lead cell; archive runs on the axis — no single value)</text>}
    </svg>
  )
}

export default function TimelinePage() {
  const [params, setParams] = useSearchParams()
  const lat = params.get('lat')
  const lon = params.get('lon')
  const r = params.get('r') ?? '50'
  const [form, setForm] = useState({ lat: lat ?? '', lon: lon ?? '', r })
  const [sel, setSel] = useState<number | null>(null)
  const res = useApi<TimelineResponse>(lat && lon ? `/workspace/timeline?lat=${lat}&lon=${lon}&radius_km=${r}` : null)
  const go = (la: string | number, lo: string | number, rr: string | number) => { setSel(null); setParams({ lat: String(la), lon: String(lo), r: String(rr) }) }
  const ev = res.data?.events ?? []
  return (
    <div data-testid="timeline-page">
      <div className="mb-3">
        <Link to="/workspace" className="text-[11px] text-muted hover:text-ink">← Workspace</Link>
        <h1 className="mt-1 text-[22px] font-semibold tracking-[-0.02em] text-ink">Area timeline</h1>
        <p className="mt-0.5 max-w-[760px] text-[11px] text-muted">
          Every stored investigation within the radius, ordered by satellite observation date (live: newest overpass; historical: end of
          the archive window). Repeated coarse satellite anomalies do not establish a continuous emission source.
        </p>
      </div>
      <div className="card mb-3 flex flex-wrap items-end gap-2 p-3 text-[11px]">
        {(['lat', 'lon', 'r'] as const).map((k) => (
          <label key={k} className="flex flex-col text-muted">{k === 'r' ? 'Radius km' : k === 'lat' ? 'Latitude' : 'Longitude'}
            <input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className="h-8 w-28 rounded-md border border-line px-2 text-ink" />
          </label>
        ))}
        <button className="btn btn-primary h-8 px-3 text-[11px]" onClick={() => go(form.lat, form.lon, form.r)} disabled={!form.lat || !form.lon}>Show timeline</button>
        <span className="mx-1 h-6 w-px bg-line" />
        {PRESETS.map(([name, a, b]) => <button key={name} className="btn h-8 px-2.5 text-[11px]" onClick={() => { setForm({ lat: String(a), lon: String(b), r: '60' }); go(a, b, 60) }}>{name}</button>)}
      </div>
      {!lat && <EmptyState title="Choose an area" body="Enter coordinates or pick a preset to see the investigation history there." />}
      {res.loading && lat && <Loading label="Building the timeline…" />}
      {res.error && <ErrorState message={res.error} />}
      {res.data && (
        <>
          <div className="mb-3 rounded-lg border border-line bg-white p-3 text-[11.5px] text-ink" data-testid="timeline-assessment">
            <b>{res.data.investigations}</b> investigation run(s) on <b>{new Set(ev.map((e) => e.observation_date)).size}</b> observation date(s) within {res.data.radius_km} km of {res.data.centre.lat}, {res.data.centre.lon}. {res.data.assessment}
            {res.data.gaps.length > 0 && <div className="mt-1 text-amber-800">Coverage gaps between live observations: {res.data.gaps.map((g) => `${g.from} → ${g.to} (${g.days} d)`).join(' · ')}</div>}
          </div>
          {ev.length > 0 && <div className="card mb-3 p-3"><Chart events={ev} sel={sel} onSel={setSel} /></div>}
          {ev.length > 0 && (
            <div className="card overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-[11px]" data-testid="timeline-table">
                <thead className="bg-paper text-[10px] uppercase tracking-[0.06em] text-muted"><tr>{['Observation date', 'Pipeline', 'Status', 'Methane / deviation', 'Model', 'Evidence', 'Distance', 'Runs'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
                <tbody>
                  {ev.map((e, i) => (
                    <tr key={`${e.kind}-${e.observation_date}`} className={`border-t border-line align-top ${sel === i ? 'bg-amber-50' : ''}`} onClick={() => setSel(i)}>
                      <td className="px-3 py-1.5 font-mono">{e.observation_date}</td>
                      <td className="px-3 py-1.5"><KindBadge kind={e.kind} /></td>
                      <td className="px-3 py-1.5"><span className={`chip border text-[10px] ${STATUS_TONE[e.status]}`}>{STATUS_LABEL[e.status]}</span></td>
                      <td className="px-3 py-1.5 tabular-nums">{e.methane_ppb != null ? `${e.methane_ppb.toFixed(1)} ppb` : '—'}{e.deviation_ppb != null && <span className="text-muted"> ({e.deviation_ppb > 0 ? '+' : ''}{e.deviation_ppb.toFixed(1)})</span>}</td>
                      <td className="px-3 py-1.5">{e.model ?? '—'}{e.model_score != null && <div className="text-[10px] text-muted">plume score {e.model_score.toFixed(3)} (ranking)</div>}</td>
                      <td className="px-3 py-1.5">{e.evidence_quality ?? '—'}</td>
                      <td className="px-3 py-1.5">{e.distance_km} km</td>
                      <td className="px-3 py-1.5"><Link to={e.url} className="underline">{e.latest_id}</Link>{e.repeat_note && <div className="text-[10px] text-muted">{e.repeat_note}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {ev.length === 0 && <EmptyState title="No investigations in this area" body="Run a live investigation here to start its history." />}
        </>
      )}
    </div>
  )
}
