import { Link } from 'react-router-dom'
import { useApi } from '../api'
import type { PollutantStatus } from '../pages/PollutantsPage'
import { rampCss } from '../live/pollutantRamps'

// Platform overview: every number is read from the backend (pollutant registry, live investigations, providers, geography).
const RAMP_OF: Record<string, string> = { CH4: 'methane', NO2: 'no2', SO2: 'so2', CO: 'co', HCHO: 'hcho', O3: 'o3', AER_AI: 'aer' }

interface LiveItem { id: string; created_at: string; status: string; freshness: string; aoi_label: string; observation_time: string | null; pollutant?: string }
interface Provider { code: string; name: string; latency: string; blocked?: boolean; last_request: { status: string; requested_at: string } | null; last_successful_retrieval_at: string | null }
interface Coverage { cities: number; states_and_uts_with_cities: number; districts: number; population_threshold: number; source: string }

const fmt = (t: string | null | undefined) => (t ? `${t.replace('T', ' ').slice(0, 16)} UTC` : '—')

export default function PlatformOverview() {
  const pol = useApi<{ pollutants: PollutantStatus[] }>('/pollutants')
  const live = useApi<{ investigations: LiveItem[] }>('/live/investigations?limit=200')
  const prov = useApi<{ providers: Provider[] }>('/live/providers')
  const geo = useApi<Coverage>('/geo/coverage')
  const current = useApi<{ investigations: (LiveItem & { freshness_now: { state: string; age_days: number | null } })[] }>('/live/current?hours=24')
  const ps = pol.data?.pollutants ?? []
  const inv = live.data?.investigations ?? []
  const byPollutant = inv.reduce<Record<string, number>>((m, i) => ({ ...m, [i.pollutant ?? 'CH4']: (m[i.pollutant ?? 'CH4'] ?? 0) + 1 }), {})
  const operational = ps.filter((p) => p.readiness.startsWith('OPERATIONAL')).length
  const totalRows = ps.reduce((n, p) => n + p.historical_rows, 0)
  const freshest = inv.filter((i) => i.observation_time).map((i) => i.observation_time!).sort().at(-1)
  return (
    <section className="mb-5" data-testid="platform-overview">
      <div className="eyebrow mb-1">Multi-pollutant atmospheric intelligence · India</div>
      <h1 className="max-w-[760px] text-[24px] font-semibold leading-[1.12] tracking-[-0.02em] text-ink md:text-[28px]">
        Satellite observation, historical baselines and live investigation for seven atmospheric pollutants.
      </h1>
      <p className="mt-1 max-w-[760px] text-[12px] text-muted">
        Satellite columns show atmospheric patterns. A flagged anomaly is not a confirmed leak, emission source, violation or health hazard; attribution needs independent evidence.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6" data-testid="overview-stats">
        {([
          ['Pollutant pipelines operational', ps.length ? `${operational} / ${ps.length}` : '—'],
          ['Historical observations', totalRows ? totalRows.toLocaleString('en-IN') : '—'],
          ['Live investigations stored (latest 200)', live.data ? inv.length.toLocaleString('en-IN') : '—'],
          ['Newest observation used', freshest ? fmt(freshest) : '—'],
          ['Cities & towns (≥ 1,000 people)', geo.data ? geo.data.cities.toLocaleString('en-IN') : '—'],
          ['States/UTs · districts', geo.data ? `${geo.data.states_and_uts_with_cities} · ${geo.data.districts}` : '—'],
        ] as const).map(([k, v]) => (
          <div key={k} className="card p-2.5">
            <div className="text-[10px] uppercase tracking-[0.06em] text-muted">{k}</div>
            <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-ink" data-stat={k}>{v}</div>
          </div>
        ))}
      </div>
      <div className="mt-3 overflow-x-auto rounded border border-line">
        <table className="w-full min-w-[720px] text-[11.5px]" data-testid="overview-pollutants">
          <thead className="bg-slate-50 text-left text-muted">
            <tr><th className="px-2 py-1">Pollutant</th><th>Archive</th><th className="text-right">Rows</th><th>Method</th><th>Validation</th><th className="text-right">Live runs</th><th>Newest live pass</th><th /></tr>
          </thead>
          <tbody>
            {ps.map((p) => (
              <tr key={p.code} className="border-t border-line" data-pollutant={p.code}>
                <td className="px-2 py-1">
                  <span className="mr-1.5 inline-block h-2 w-6 rounded align-middle" style={{ background: rampCss(RAMP_OF[p.code]) }} />
                  <span className="font-semibold text-ink">{p.code === 'AER_AI' ? 'Aerosol index' : p.formula}</span>
                </td>
                <td className="font-mono">{p.historical_period?.[0] ? `${p.historical_period[0]} → ${p.historical_period[1]}` : '—'}</td>
                <td className="text-right font-mono" data-rows>{p.historical_rows.toLocaleString('en-IN')}</td>
                <td className="max-w-[240px] truncate" title={p.detection_method}>{p.model ?? 'none'}</td>
                <td className="max-w-[220px] truncate" title={p.validation_status}>{p.validation_status}</td>
                <td className="text-right font-mono">{byPollutant[p.code] ?? 0}</td>
                <td className="font-mono">{fmt(p.latest_live_observation)}</td>
                <td className="px-2"><Link className="underline" to={`/pollutants/models?p=${p.code}`}>details</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 grid gap-2 lg:grid-cols-2">
        <div className="card min-w-0 overflow-hidden p-3">
          <div className="eyebrow mb-1">Provider health (last request)</div>
          <ul className="space-y-0.5 text-[11.5px]" data-testid="overview-providers">
            {(prov.data?.providers ?? []).map((p) => {
              const st = p.blocked ? 'blocked (test)' : p.last_request?.status ?? 'not requested yet'
              const ok = /ok|success|cache/.test(st)
              return (
                <li key={p.code} className="flex justify-between gap-2">
                  <span className="truncate">{p.name}</span>
                  <span className={`shrink-0 font-mono text-[10.5px] ${ok ? 'text-emerald-700' : st.startsWith('not') ? 'text-muted' : 'text-rose-700'}`} title={`last success ${fmt(p.last_successful_retrieval_at)} · ${p.latency}`}>{st}</span>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="card min-w-0 overflow-hidden p-3">
          <div className="eyebrow mb-1">Current live investigations (last 24 h, observation not stale)</div>
          {current.data && current.data.investigations.length === 0 && <p className="text-[11.5px] text-muted">None in the last 24 hours. Older investigations are in the Workspace archive.</p>}
          <ul className="space-y-0.5 text-[11.5px]" data-testid="overview-recent">
            {(current.data?.investigations ?? []).slice(0, 8).map((i) => (
              <li key={i.id} className="flex justify-between gap-2">
                <Link className="truncate hover:underline" to={`/live?id=${i.id}`}><span className="font-mono text-[10.5px] text-muted">{i.pollutant ?? 'CH4'}</span> {i.aoi_label}</Link>
                <span className="shrink-0 font-mono text-[10.5px] text-muted">{i.status.replace(/_/g, ' ').toLowerCase()} · {i.freshness_now.state} · obs {i.freshness_now.age_days?.toFixed(1)} d</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}
