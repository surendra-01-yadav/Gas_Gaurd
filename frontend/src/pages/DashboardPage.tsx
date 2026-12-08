import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useApi } from '../api'
import type { GeoData } from '../components/InvestigationMap'
import { ErrorState, Loading } from '../components/ui'

interface Dash {
  generated_at: string
  archived_hidden: number
  totals: Record<string, number>
  by_state: Record<string, { investigations: number; anomaly: number; insufficient_or_unavailable: number }>
  by_month: Record<string, { live: number; historical: number }>
  by_day: Record<string, { live: number; historical: number }>
  repeated_areas: { state: string; investigations: number; anomaly: number }[]
  points: { kind: string; id: string; lat: number; lon: number; status: string }[]
  data_sources: {
    providers: { code: string; name: string | null; realtime_class: string | null; last_status: string | null; last_request: string | null; last_success: string | null; errors: number; requests: number }[]
    newest_live_observation: string | null
    newest_live_observation_age_days: number | null
    historical_archive: { rows: number; first_month: string; last_month: string }
  }
  models: {
    primary: { name: string; version: string; algorithm: string; status: string; test: Record<string, number> } | null
    supplementary: { name: string; version: string; algorithm: string } | null
  }
}

function Stat({ label, value, tone = 'text-ink' }: { label: string; value: number | string; tone?: string }) {
  return (
    <div className="card p-3">
      <div className="text-[10px] uppercase tracking-[0.06em] text-muted">{label}</div>
      <div className={`mt-0.5 text-[20px] font-semibold tabular-nums ${tone}`}>{value}</div>
    </div>
  )
}

const STATUS_COL: Record<string, string> = { ANOMALY_DETECTED: '#f97316', MODEL_ANOMALY_NO_ENHANCEMENT: '#38bdf8', NO_ANOMALY_DETECTED: '#10b981', INSUFFICIENT_EVIDENCE: '#94a3b8', LIVE_DATA_UNAVAILABLE: '#e11d48' }

function IndiaPoints({ points, geo }: { points: Dash['points']; geo: GeoData | null }) {
  const [w, s, e, n] = [67, 6, 98, 37.5]
  const W = 360
  const H = (W * (n - s)) / (e - w)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded border border-line bg-mist/60" data-testid="dashboard-map">
      {(geo?.features ?? []).map((f, k) => {
        const g = f.geometry as { type: string; coordinates: number[][][][] | number[][][] } | null
        if (!g) return null
        const polys = (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]) as number[][][][]
        const d = polys.map((poly) => poly.map((ring) => ring.map(([x, y], i) => `${i ? 'L' : 'M'}${(((x - w) / (e - w)) * W).toFixed(1)},${(H - ((y - s) / (n - s)) * H).toFixed(1)}`).join('') + 'Z').join('')).join('')
        return <path key={k} d={d} fill="#e7ede6" stroke="#9fb5a6" strokeWidth={0.4} />
      })}
      {points.map((p) => (
        <circle key={`${p.kind}-${p.id}`} cx={((p.lon - w) / (e - w)) * W} cy={H - ((p.lat - s) / (n - s)) * H} r={p.kind === 'live' ? 3.2 : 2.4}
          fill={STATUS_COL[p.status] ?? '#64748b'} fillOpacity={0.65} stroke={p.kind === 'live' ? '#065f46' : '#6d28d9'} strokeWidth={0.6} />
      ))}
      <text x={4} y={H - 4} fontSize={8} fill="#475569">Investigation centres · colour = status · dark ring live, violet ring historical</text>
    </svg>
  )
}

export default function DashboardPage() {
  const [withArchived, setWithArchived] = useState(false)
  const res = useApi<Dash>(`/workspace/dashboard${withArchived ? '?include_archived=true' : ''}`)
  const geo = useApi<GeoData>('/geo')
  if (res.loading && !res.data) return <Loading label="Counting investigations…" />
  if (res.error) return <ErrorState message={res.error} />
  const d = res.data!
  const t = d.totals
  // fewer than three months of activity: show days, otherwise months
  const byDay = Object.keys(d.by_month).length < 3
  const months = Object.entries(byDay ? d.by_day : d.by_month)
  const maxM = Math.max(1, ...months.map(([, v]) => v.live + v.historical))
  return (
    <div data-testid="dashboard-page">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="eyebrow mb-1">Investigation intelligence</div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink">Dashboard</h1>
          <p className="mt-1 text-[12.5px] text-muted">Stored records as of {d.generated_at.replace('T', ' ').replace('Z', ' UTC')}.</p>
        </div>
        <div className="flex items-center gap-3 text-[11px]">
          <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={withArchived} onChange={(e) => setWithArchived(e.target.checked)} /> Include archived{d.archived_hidden ? ` (${d.archived_hidden} hidden)` : ''}</label>
          <Link to="/workspace" className="btn h-8 px-3 text-[11px]">Open workspace</Link>
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8" data-testid="dashboard-totals">
        <Stat label="Investigations" value={t.investigations} />
        <Stat label="Live" value={t.live} />
        <Stat label="Historical" value={t.historical} />
        <Stat label="Higher-than-normal gas found" value={t.anomaly_detected} tone="text-orange-700" />
        <Stat label="Computer flag only · gas not higher" value={t.model_anomaly_no_enhancement ?? 0} tone="text-sky-700" />
        <Stat label="Nothing unusual found" value={t.no_anomaly_detected} tone="text-emerald-700" />
        <Stat label="Not enough data to tell" value={t.insufficient_evidence} tone="text-slate-600" />
        <Stat label="No new satellite data" value={t.live_data_unavailable} tone="text-rose-700" />
      </div>

      <div className="mb-3 grid gap-3 lg:grid-cols-3">
        <div className="card p-3 lg:col-span-2">
          <div className="mb-2 text-[12px] font-semibold text-ink">Investigations per {byDay ? 'day' : 'month'} (run date)</div>
          <div className="flex h-[140px] items-end gap-1" data-testid="dashboard-months">
            {months.map(([m, v]) => (
              <div key={m} className="flex min-w-[18px] flex-1 flex-col items-center" title={`${m}: ${v.live} live, ${v.historical} historical`}>
                <div className="w-full bg-violet-400" style={{ height: `${(v.historical / maxM) * 110}px` }} />
                <div className="w-full bg-emerald-500" style={{ height: `${(v.live / maxM) * 110}px` }} />
                <div className="mt-1 text-[8.5px] text-muted">{byDay ? m.slice(5) : m.slice(2)}</div>
              </div>
            ))}
          </div>
          <div className="mt-1 text-[10px] text-muted"><span className="mr-1 inline-block h-2 w-2 bg-emerald-500" />live <span className="ml-2 mr-1 inline-block h-2 w-2 bg-violet-400" />historical</div>
        </div>
        <div className="card p-3"><div className="mb-2 text-[12px] font-semibold text-ink">Where</div><IndiaPoints points={d.points} geo={geo.data} /></div>
      </div>

      <div className="mb-3 grid gap-3 lg:grid-cols-2">
        <div className="card overflow-x-auto">
          <table className="w-full text-left text-[11px]" data-testid="dashboard-states">
            <thead className="bg-paper text-[10px] uppercase tracking-[0.06em] text-muted"><tr><th className="px-3 py-2">State / area</th><th className="px-3 py-2">Investigations</th><th className="px-3 py-2">Anomaly</th><th className="px-3 py-2">Insufficient / unavailable</th></tr></thead>
            <tbody>{Object.entries(d.by_state).slice(0, 15).map(([s, v]) => <tr key={s} className="border-t border-line"><td className="px-3 py-1.5">{s}</td><td className="px-3 py-1.5 tabular-nums">{v.investigations}</td><td className="px-3 py-1.5 tabular-nums">{v.anomaly}</td><td className="px-3 py-1.5 tabular-nums">{v.insufficient_or_unavailable}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="card p-3 text-[11px]">
          <div className="mb-1 text-[12px] font-semibold text-ink">Models</div>
          {d.models.primary && (
            <p>Primary: <b>{d.models.primary.name} {d.models.primary.version}</b> ({d.models.primary.algorithm}) — <span className="text-amber-800">{d.models.primary.status}</span>.
              Independent test: ROC-AUC {d.models.primary.test.roc_auc?.toFixed(2)}, precision {((d.models.primary.test.precision ?? 0) * 100).toFixed(1)}%, recall {((d.models.primary.test.recall ?? 0) * 100).toFixed(1)}%. Its output is a ranking score, not a leak probability.</p>
          )}
          {d.models.supplementary && <p className="mt-1">Supplementary anomaly detector: {d.models.supplementary.name} {d.models.supplementary.version}.</p>}
          <div className="mb-1 mt-3 text-[12px] font-semibold text-ink">Data freshness</div>
          <p>Newest live satellite observation on record: {d.data_sources.newest_live_observation?.replace('T', ' ').slice(0, 16) ?? 'none'} UTC
            {d.data_sources.newest_live_observation_age_days != null && ` (${d.data_sources.newest_live_observation_age_days} days old)`}.</p>
          <p>Historical archive: {d.data_sources.historical_archive.rows.toLocaleString('en-IN')} Sentinel-5P cell-months, {d.data_sources.historical_archive.first_month} → {d.data_sources.historical_archive.last_month}.</p>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-[11px]" data-testid="dashboard-providers">
          <thead className="bg-paper text-[10px] uppercase tracking-[0.06em] text-muted"><tr>{['Provider', 'Class', 'Last request', 'Last result', 'Last success', 'Errors / requests'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
          <tbody>{d.data_sources.providers.map((p) => (
            <tr key={p.code} className="border-t border-line">
              <td className="px-3 py-1.5"><div className="font-medium text-ink">{p.name ?? p.code}</div><div className="font-mono text-[10px] text-muted">{p.code}</div></td>
              <td className="px-3 py-1.5 font-mono text-[10px]">{p.realtime_class?.replace(/_/g, ' ') ?? '—'}</td>
              <td className="px-3 py-1.5 font-mono text-[10px]">{p.last_request?.replace('T', ' ').slice(0, 16) ?? 'never'}</td>
              <td className={`px-3 py-1.5 ${p.last_status === 'error' ? 'text-rose-700' : p.last_status === 'blocked' ? 'text-amber-800' : ''}`}>{p.last_status ?? '—'}</td>
              <td className="px-3 py-1.5 font-mono text-[10px]">{p.last_success?.replace('T', ' ').slice(0, 16) ?? '—'}</td>
              <td className="px-3 py-1.5 tabular-nums">{p.errors} / {p.requests}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  )
}
