import { useMemo, useState } from 'react'
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom'
import { useApi } from '../api'
import type { GeoData } from '../components/InvestigationMap'
import { ErrorState, Loading } from '../components/ui'
import { rampAt, rampCss } from '../live/pollutantRamps'

// Multi-pollutant atmospheric intelligence: one page with three views, each reading the backend's own records.
//   /pollutants          overview (readiness of every pollutant pipeline)
//   /pollutants/data     Data & Preprocessing (ingestion, QC, rejection reasons, per-month coverage)
//   /pollutants/models   Model Registry (method per pollutant, holdout evaluation, limitations)

export interface PollutantStatus {
  code: string
  name: string
  formula: string
  product_historical: string
  product_live: string
  unit: string
  resolution: string
  latency: string
  measures: string
  visual: string
  notes: string
  historical_rows: number
  model: string | null
  supervised_labels: boolean
  supervised_training: string
  readiness: string
  live_investigation_available: boolean
  historical_period?: [string | null, string | null] | null
  latest_live_observation?: string | null
  detection_method?: string
  z_threshold?: number | null
  validation_status?: string
}

interface Report {
  pollutant: string
  name?: string
  product?: string
  band?: string
  unit?: string
  raw_unit?: string
  unit_conversion?: string
  quality_rule?: string
  physical_range_raw?: [number, number]
  aggregation?: string
  preprocessing_version?: string
  feature_version?: string
  dataset_version?: string | null
  months_expected?: number
  months_ingested?: number
  months?: number
  months_failed?: string[]
  months_missing?: string[]
  exported_rows?: number
  valid_rows: number
  rejected_rows?: number
  duplicate_rows?: number
  rejection_reasons?: { reason: string; n: number }[]
  grid_cells?: number
  cells?: number
  periods?: [string, string]
  geographic_extent?: [number, number, number, number] | null
  value_distribution?: Record<string, number> | null
  mean_valid_overpasses_per_cell_month?: number | null
  per_month?: { period: string; status: string; images: number | null; valid_rows: number | null; rejected_rows: number | null; duplicate_rows: number | null }[]
  raw_files?: string
  source_table?: string
}

interface ModelResp {
  pollutant: string
  see?: string
  models?: {
    id: number
    name: string
    version: string
    algorithm: string
    active: number
    created_at: string
    metadata: {
      kind: string
      features: string[]
      rule: string
      supervised_training: string
      dataset_version: string | null
      preprocessing_version: string
      feature_version: string
      evaluation: { design: string; holdout_cells_scored: number; holdout_flagged: number; holdout_flag_rate: number | null; holdout_with_baseline: number; monthly: { period: string; cells: number; flagged: number; median: number }[]; baseline_confidence?: Record<string, number> }
      baseline_cells: number
      limitations: string
      z_threshold?: number
      min_baseline_years?: number
      target_alert_rate?: number | null
      archive_period?: [string, string]
      calibration?: { calibration_quantile_z?: number | null; eligible_fraction?: number; flag_rate_at_fixed_z?: Record<string, number>; note?: string }
    } | null
  }[]
}

interface Layer {
  features: { geometry: { coordinates: [number, number] }; properties: { value: number; ramp_t: number; n_valid: number } }[]
  metadata: { period: string | null; unit: string; matched: number; legend: { min: number; max: number; ramp: string }; product: string; aggregation: string; measures: string }
}

const fmt = (v: number | null | undefined, d = 3) => (v == null ? '—' : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(d))
const RAMP_OF: Record<string, string> = { CH4: 'methane', NO2: 'no2', SO2: 'so2', CO: 'co', HCHO: 'hcho', O3: 'o3', AER_AI: 'aer' }

function readinessTone(r: string) {
  if (r.startsWith('OPERATIONAL')) return 'border-emerald-300 bg-emerald-50 text-emerald-800'
  if (r.startsWith('DATA')) return 'border-amber-300 bg-amber-50 text-amber-800'
  return 'border-slate-300 bg-slate-50 text-slate-600'
}

function Kv({ k, v, hint }: { k: string; v: React.ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-1 text-[12px] last:border-0">
      <span className="shrink-0 text-muted" title={hint}>{k}</span>
      <span className="text-right font-mono text-ink">{v}</span>
    </div>
  )
}

function PollutantTabs({ list, code, base }: { list: PollutantStatus[]; code: string; base: string }) {
  return (
    <div className="mb-3 flex flex-wrap gap-1" data-testid="pollutant-tabs">
      {list.map((p) => (
        <Link
          key={p.code}
          to={`${base}?p=${p.code}`}
          data-pollutant={p.code}
          className={`rounded border px-2.5 py-1 text-[12px] ${code === p.code ? 'border-emerald-500 bg-emerald-50 font-semibold text-emerald-800' : 'border-line text-muted hover:text-ink'}`}
        >
          {p.code === 'AER_AI' ? 'Aerosol index' : p.formula}
        </Link>
      ))}
    </div>
  )
}

function MonthMap({ code }: { code: string }) {
  const [period, setPeriod] = useState<string | null>(null)
  const rep = useApi<Report>(`/pollutants/${code}/report`)
  const layer = useApi<Layer>(code === 'CH4' ? null : `/layers/pollutant/${code}${period ? `?period=${period}` : ''}`)
  const geo = useApi<GeoData>('/geo')
  const periods = (rep.data?.per_month ?? []).filter((m) => m.status === 'ok').map((m) => m.period)
  const [w, s, e, n] = [67, 6, 98, 37.5]
  const W = 420
  const H = (W * (n - s)) / (e - w)
  const px = (lon: number) => ((lon - w) / (e - w)) * W
  const py = (lat: number) => H - ((lat - s) / (n - s)) * H
  const cell = (0.25 / (e - w)) * W
  const outline = useMemo(
    () =>
      (geo.data?.features ?? []).map((f) => {
        const g = f.geometry as { type: string; coordinates: number[][][][] | number[][][] } | null
        if (!g) return ''
        const polys = (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]) as number[][][][]
        return polys.map((poly) => poly.map((ring) => ring.map(([x, y], i) => `${i ? 'L' : 'M'}${px(x).toFixed(1)},${py(y).toFixed(1)}`).join('') + 'Z').join('')).join('')
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [geo.data],
  )
  if (code === 'CH4') return <p className="text-[12px] text-muted">Methane maps are on the <Link className="underline" to="/explore">globe</Link> (Sentinel-5P methane layer).</p>
  const md = layer.data?.metadata
  const ramp = md?.legend.ramp ?? RAMP_OF[code]
  return (
    <div data-testid="pollutant-map">
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px]">
        <label className="text-muted">
          Month{' '}
          <select className="rounded border border-line bg-white px-1 py-0.5" value={period ?? md?.period ?? ''} onChange={(ev) => setPeriod(ev.target.value || null)} data-testid="pollutant-map-period">
            {periods.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        {md && <span className="text-muted">{md.matched.toLocaleString('en-IN')} cells · {md.aggregation}</span>}
      </div>
      {layer.loading && <Loading label="Loading cells" />}
      {layer.error && <ErrorState message={layer.error} />}
      {md && (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[520px] rounded border border-line bg-[#f3f6f2]">
            {outline.map((d, k) => <path key={k} d={d} fill="#e7ede6" stroke="#9fb5a6" strokeWidth={0.4} />)}
            {layer.data!.features.map((f, k) => (
              <rect key={k} x={px(f.geometry.coordinates[0]) - cell / 2} y={py(f.geometry.coordinates[1]) - cell / 2} width={cell} height={cell} fill={rampAt(ramp, f.properties.ramp_t)} opacity={0.9} />
            ))}
            {outline.map((d, k) => <path key={`o${k}`} d={d} fill="none" stroke="#5b7766" strokeWidth={0.35} />)}
          </svg>
          <div className="mt-1 max-w-[520px]">
            <div className="h-2.5 rounded" style={{ background: rampCss(ramp) }} />
            <div className="mt-0.5 flex justify-between font-mono text-[10px] text-muted">
              <span>{fmt(md.legend.min)}</span>
              <span>{md.unit} · p2–p98 of this month</span>
              <span>{fmt(md.legend.max)}</span>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function OverviewView({ list }: { list: PollutantStatus[] }) {
  const ops = list.filter((p) => p.readiness.startsWith('OPERATIONAL')).length
  return (
    <>
      <p className="mb-3 max-w-[760px] text-[12px] text-muted">
        {ops} of {list.length} pollutant pipelines are operational. Each pollutant has its own satellite product, quality filter, preprocessing, baseline and method. Only methane has an independent labelled
        dataset (Carbon Mapper / reference plume detections), so it is the only pollutant with a supervised model; the others use a statistical seasonal-baseline detector and say so.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="pollutant-cards">
        {list.map((p) => (
          <div key={p.code} className="card p-3" data-pollutant={p.code}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[15px] font-semibold text-ink">{p.name} <span className="font-mono text-[12px] text-muted">{p.formula}</span></div>
                <div className="text-[11px] text-muted">{p.measures}</div>
              </div>
              <span className={`max-w-[55%] rounded-md border px-1.5 py-0.5 text-right text-[10px] font-semibold uppercase leading-tight ${readinessTone(p.readiness)}`} data-testid="readiness">{p.readiness}</span>
            </div>
            <div className="mt-2 h-1.5 rounded" style={{ background: rampCss(RAMP_OF[p.code]) }} />
            <div className="mt-2">
              <Kv k="Historical rows" v={<span data-testid="hist-rows">{p.historical_rows.toLocaleString('en-IN')}</span>} />
              <Kv k="Archive period" v={<span data-testid="hist-period">{p.historical_period?.[0] ? `${p.historical_period[0]} → ${p.historical_period[1]}` : '—'}</span>} />
              <Kv k="Newest live observation" v={<span className="text-[11px]">{p.latest_live_observation ? p.latest_live_observation.replace('T', ' ').slice(0, 16) + ' UTC' : 'none yet'}</span>} hint="Newest satellite overpass used by any stored live investigation of this pollutant" />
              <Kv k="Method" v={<span className="text-[11px]">{p.model ?? 'none registered'}</span>} hint={p.detection_method} />
              <Kv k="Validation" v={<span className="text-[11px]" data-testid="validation">{p.validation_status}</span>} />
              <Kv k="Supervised training" v={<span className="text-[11px]">{p.supervised_training}</span>} />
              <Kv k="Live product" v={<span className="text-[10.5px]">{p.product_live}</span>} hint={p.latency} />
              <Kv k="Unit · resolution" v={<span className="text-[11px]">{p.unit} · {p.resolution}</span>} />
              <Kv k="Map rendering" v={<span className="text-[11px]">{p.visual}</span>} />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
              {p.live_investigation_available ? (
                <Link className="rounded bg-emerald-600 px-2 py-1 font-semibold text-white hover:bg-emerald-500" to={`/live?pollutant=${p.code}`}>Live investigation</Link>
              ) : (
                <span className="rounded border border-line px-2 py-1 text-muted" title="Needs a registered historical baseline first">Live: not available yet</span>
              )}
              <Link className="rounded border border-line px-2 py-1 hover:bg-slate-50" to={`/pollutants/data?p=${p.code}`}>Data &amp; preprocessing</Link>
              <Link className="rounded border border-line px-2 py-1 hover:bg-slate-50" to={`/pollutants/models?p=${p.code}`}>Model</Link>
            </div>
            <p className="mt-2 text-[10.5px] leading-snug text-muted">{p.notes}</p>
          </div>
        ))}
      </div>
    </>
  )
}

function DataView({ code }: { code: string }) {
  const { data: r, loading, error } = useApi<Report>(`/pollutants/${code}/report`)
  if (loading) return <Loading label="Loading preprocessing report" />
  if (error || !r) return <ErrorState message={error ?? 'No report'} />
  if (r.source_table)
    return (
      <div className="card max-w-[640px] p-3" data-testid="pollutant-report">
        <Kv k="Source table" v={r.source_table} />
        <Kv k="Valid rows" v={r.valid_rows.toLocaleString('en-IN')} />
        <Kv k="Grid cells" v={r.cells ?? '—'} />
        <Kv k="Period" v={r.periods ? `${r.periods[0]} → ${r.periods[1]} (${r.months} months)` : '—'} />
        <Kv k="Preprocessing" v={r.preprocessing_version} />
        <p className="mt-2 text-[11px] text-muted">Methane QC, features and the supervised model are documented in the <Link className="underline" to="/ml">ML Research Lab</Link>.</p>
      </div>
    )
  const maxValid = Math.max(1, ...(r.per_month ?? []).map((m) => m.valid_rows ?? 0))
  return (
    <div className="grid gap-3 lg:grid-cols-2" data-testid="pollutant-report">
      <div className="card p-3">
        <div className="eyebrow mb-1">Ingestion &amp; quality control</div>
        <Kv k="Product · band" v={<span className="text-[10.5px]">{r.product} · {r.band}</span>} />
        <Kv k="Months ingested" v={<span data-testid="months-ingested">{r.months_ingested} / {r.months_expected}</span>} />
        {(r.months_failed?.length ?? 0) > 0 && <Kv k="Months failed" v={r.months_failed!.join(', ')} />}
        {(r.months_missing?.length ?? 0) > 0 && <Kv k="Months not yet ingested" v={<span className="text-[10.5px]">{r.months_missing!.length > 6 ? `${r.months_missing!.slice(0, 6).join(', ')} … (${r.months_missing!.length})` : r.months_missing!.join(', ')}</span>} />}
        <Kv k="Exported rows" v={(r.exported_rows ?? 0).toLocaleString('en-IN')} />
        <Kv k="Valid rows" v={<span data-testid="valid-rows">{r.valid_rows.toLocaleString('en-IN')}</span>} />
        <Kv k="Rejected rows" v={(r.rejected_rows ?? 0).toLocaleString('en-IN')} />
        <Kv k="Duplicate rows" v={(r.duplicate_rows ?? 0).toLocaleString('en-IN')} />
        <Kv k="Grid cells" v={r.grid_cells?.toLocaleString('en-IN') ?? '—'} />
        <Kv k="Quality rule" v={<span className="text-[10.5px]">{r.quality_rule}</span>} />
        <Kv k="Physical range (raw)" v={r.physical_range_raw ? `${r.physical_range_raw[0]} … ${r.physical_range_raw[1]} ${r.raw_unit}` : '—'} />
        <Kv k="Unit conversion" v={<span className="text-[10.5px]">{r.unit_conversion} → {r.unit}</span>} />
        <Kv k="Aggregation" v={<span className="text-[10.5px]">{r.aggregation}</span>} />
        <Kv k="Mean valid passes / cell-month" v={r.mean_valid_overpasses_per_cell_month ?? '—'} />
        <Kv k="Versions" v={<span className="text-[10.5px]">{r.preprocessing_version} · {r.feature_version} · {r.dataset_version ?? 'no dataset'}</span>} />
        <Kv k="Raw files kept" v={<span className="text-[10.5px]">{r.raw_files}</span>} />
        {r.rejection_reasons && r.rejection_reasons.length > 0 && (
          <div className="mt-2">
            <div className="eyebrow mb-0.5">Rejection reasons</div>
            {r.rejection_reasons.map((x) => <Kv key={x.reason} k={x.reason} v={x.n.toLocaleString('en-IN')} />)}
          </div>
        )}
        {r.value_distribution && (
          <div className="mt-2">
            <div className="eyebrow mb-0.5">Value distribution ({r.unit})</div>
            <div className="grid grid-cols-4 gap-x-3 font-mono text-[11px]">
              {Object.entries(r.value_distribution).map(([k, v]) => <div key={k}><span className="text-muted">{k}</span> {fmt(v)}</div>)}
            </div>
          </div>
        )}
      </div>
      <div className="space-y-3">
        <div className="card p-3">
          <div className="eyebrow mb-1">Monthly map</div>
          <MonthMap code={code} />
        </div>
        <div className="card p-3">
          <div className="eyebrow mb-1">Per-month coverage</div>
          <div className="max-h-[340px] overflow-y-auto">
            <table className="w-full text-[11px]" data-testid="per-month">
              <thead className="text-left text-muted"><tr><th>Month</th><th>Status</th><th className="text-right">Images</th><th className="text-right">Valid</th><th className="text-right">Rejected</th><th className="w-[30%]" /></tr></thead>
              <tbody>
                {(r.per_month ?? []).map((m) => (
                  <tr key={m.period} className="border-t border-line">
                    <td className="font-mono">{m.period}</td>
                    <td className={m.status === 'ok' ? 'text-emerald-700' : 'text-rose-700'}>{m.status}</td>
                    <td className="text-right font-mono">{m.images ?? '—'}</td>
                    <td className="text-right font-mono">{m.valid_rows?.toLocaleString('en-IN') ?? '—'}</td>
                    <td className="text-right font-mono">{m.rejected_rows ?? '—'}</td>
                    <td><div className="h-1.5 rounded bg-emerald-500/70" style={{ width: `${((m.valid_rows ?? 0) / maxValid) * 100}%` }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}

interface Validation {
  pollutant: string
  status: string
  created_at?: string
  model?: { name: string; version: string }
  holdout?: { cell_months: number; periods: [string, string]; min_baseline_years: number }
  checks: { reference: string; dataset: string; independence: string; quantity: string; test: string; result: Record<string, unknown>; verdict: string; caveat: string; kind?: 'measurement' | 'detector' }[]
  what_this_is_not?: string
  not_available?: Record<string, string>
}

const RESULT_KEYS = ['n', 'n_cell_months', 'n_flagged', 'p_exposed_given_flagged', 'p_exposed_given_unflagged', 'odds_ratio_mh', 'ci95', 'pearson_r', 'spearman_rho',
  'mean_bias_du_s5p_minus_omi', 'rmse_du', 'relative_bias_pct', 'median_column_ratio_near_vs_none', 'mann_whitney_p_greater', 'cells_with_>=1000MW_nearby']

function ValidationCard({ code }: { code: string }) {
  const { data } = useApi<Validation>(`/pollutants/${code}/validation`)
  if (!data) return null
  const tone = (v: string) => (v.startsWith('consistent') ? 'text-emerald-700' : v.startsWith('inconsistent') ? 'text-rose-700' : 'text-amber-700')
  return (
    <div className="card p-3" data-testid="validation-card">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="eyebrow">Independent-reference validation</span>
        <span className={`font-mono text-[11px] ${tone(data.status)}`} data-testid="validation-status">{data.status}</span>
        {data.model && <span className="font-mono text-[10.5px] text-muted">{data.model.name} {data.model.version} · {data.created_at?.slice(0, 10)}</span>}
      </div>
      {data.holdout && <p className="mb-1 text-[11px] text-muted">{data.holdout.cell_months.toLocaleString('en-IN')} holdout cell-months ({data.holdout.periods[0]} → {data.holdout.periods[1]}) with ≥ {data.holdout.min_baseline_years} baseline years.</p>}
      {data.checks.length === 0 && <p className="text-[12px] text-muted">Not yet validated for the active method.</p>}
      <div className="grid gap-2 lg:grid-cols-2">
        {data.checks.map((c, i) => (
          <div key={i} className="rounded border border-line p-2" data-check={c.reference}>
            <div className="flex items-start justify-between gap-2"><div className="text-[12px] font-semibold text-ink">{c.dataset}</div>{c.kind && <span className="shrink-0 rounded border border-line px-1 font-mono text-[9.5px] uppercase text-muted" title={c.kind === 'detector' ? 'Tests whether the flags coincide with independent evidence' : 'Tests the retrieved field itself, not the anomaly detector'}>{c.kind} check</span>}</div>
            <div className="text-[10.5px] text-muted">{c.independence} · {c.quantity}</div>
            <div className="mt-1 text-[11px]">{c.test}</div>
            <div className="mt-1 grid grid-cols-2 gap-x-3 font-mono text-[10.5px]">
              {RESULT_KEYS.filter((k) => c.result[k] !== undefined && c.result[k] !== null).map((k) => (
                <div key={k}><span className="text-muted">{k}</span> {Array.isArray(c.result[k]) ? `[${(c.result[k] as unknown[]).join(', ')}]` : String(c.result[k])}</div>
              ))}
            </div>
            <div className={`mt-1 text-[11px] ${tone(c.verdict)}`}>{c.verdict}</div>
            <div className="text-[10.5px] text-muted">{c.caveat}</div>
          </div>
        ))}
      </div>
      {data.what_this_is_not && <p className="mt-2 text-[10.5px] text-muted">{data.what_this_is_not}</p>}
    </div>
  )
}

function ModelsView({ code }: { code: string }) {
  const { data, loading, error } = useApi<ModelResp>(`/pollutants/${code}/model`)
  if (loading) return <Loading label="Loading registry" />
  if (error || !data) return <ErrorState message={error ?? 'No registry entry'} />
  if (data.see)
    return (
      <div className="card max-w-[640px] p-3" data-testid="pollutant-models">
        <p className="text-[12px]">Methane has a supervised XGBoost plume classifier (primary, experimental) and an Isolation Forest anomaly detector (supplementary). Their training data, test metrics and
          promotion criteria are in the <Link className="underline" to="/ml">ML Research Lab</Link>.</p>
      </div>
    )
  if (!data.models?.length)
    return <div className="card max-w-[640px] p-3 text-[12px] text-muted" data-testid="pollutant-models">No method is registered for {code} yet: the historical archive must be ingested first, then the baseline is built and evaluated on a 2025 holdout. Live investigation stays disabled until then.</div>
  return (
    <div className="space-y-3" data-testid="pollutant-models">
      <ValidationCard code={code} />
      {[...data.models].reverse().map((m) => {
        const md = m.metadata
        const maxF = Math.max(1, ...(md?.evaluation.monthly ?? []).map((x) => x.flagged))
        return (
          <div key={m.id} className="card p-3" data-model={`${m.name}-${m.version}`}>
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold text-ink">{m.name} {m.version}</span>
              <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${m.active ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-slate-300 text-slate-600'}`}>{m.active ? 'active' : 'inactive'}</span>
              <span className="font-mono text-[11px] text-muted">{m.algorithm} · {m.created_at.slice(0, 16).replace('T', ' ')} UTC</span>
            </div>
            {md && (
              <div className="grid gap-3 lg:grid-cols-2">
                <div>
                  <Kv k="Kind" v={<span className="text-[11px]">{md.kind}</span>} />
                  <Kv k="Supervised training" v={<span className="text-[11px]">{md.supervised_training}</span>} />
                  <Kv k="Rule" v={<span className="text-[10.5px]">{md.rule}</span>} />
                  <Kv k="Features" v={<span className="text-[10.5px]">{md.features.join(' · ')}</span>} />
                  <Kv k="Baseline cells" v={md.baseline_cells.toLocaleString('en-IN')} />
                  <Kv k="Versions" v={<span className="text-[10.5px]">{md.preprocessing_version} · {md.feature_version} · {md.dataset_version}</span>} />
                  <p className="mt-2 text-[11px] leading-snug text-muted">{md.limitations}</p>
                </div>
                <div>
                  <div className="eyebrow mb-0.5">Holdout evaluation</div>
                  <p className="mb-1 text-[11px] text-muted">{md.evaluation.design}</p>
                  <Kv k="Cells scored (2025)" v={md.evaluation.holdout_cells_scored.toLocaleString('en-IN')} />
                  <Kv k="With a 2024 baseline" v={md.evaluation.holdout_with_baseline.toLocaleString('en-IN')} />
                  <Kv k="Flagged" v={<span data-testid="holdout-flagged">{md.evaluation.holdout_flagged.toLocaleString('en-IN')} ({md.evaluation.holdout_flag_rate != null ? `${(md.evaluation.holdout_flag_rate * 100).toFixed(2)}%` : '—'})</span>} />
                  <div className="mt-2 flex h-16 items-end gap-[2px]" title="Flagged cells per 2025 month">
                    {md.evaluation.monthly.map((x) => (
                      <div key={x.period} className="flex-1 rounded-t bg-amber-500/70" style={{ height: `${(x.flagged / maxF) * 100}%`, minHeight: 1 }} title={`${x.period}: ${x.flagged} flagged of ${x.cells}`} />
                    ))}
                  </div>
                  <div className="flex justify-between font-mono text-[9.5px] text-muted"><span>{md.evaluation.monthly[0]?.period}</span><span>flagged / month</span><span>{md.evaluation.monthly.at(-1)?.period}</span></div>
                  <p className="mt-1 text-[10.5px] text-muted">No precision or recall is reported: there are no independent labels to compute them against.</p>
                  {md.z_threshold != null && (
                    <div className="mt-2" data-testid="calibration">
                      <div className="eyebrow mb-0.5">Threshold calibration</div>
                      <Kv k="Calibrated z threshold" v={<span data-testid="z-threshold">{md.z_threshold}</span>} hint={md.target_alert_rate ? `Smallest z ≥ 3 giving ≤ ${(md.target_alert_rate * 100).toFixed(1)} % alerts on the calibration year` : 'fixed'} />
                      <Kv k="Minimum archive years" v={md.min_baseline_years ?? '—'} hint="Cell-months with fewer years are scored but never flagged" />
                      {md.archive_period && <Kv k="Archive" v={`${md.archive_period[0]} → ${md.archive_period[1]}`} />}
                      {md.calibration?.flag_rate_at_fixed_z && (
                        <Kv k="Calibration-year alert rate" v={<span className="text-[10.5px]">{Object.entries(md.calibration.flag_rate_at_fixed_z).map(([k, v]) => `${k}: ${(v * 100).toFixed(2)}%`).join(' · ')}</span>} />
                      )}
                      {md.evaluation.baseline_confidence && (
                        <Kv k="Baseline confidence (test)" v={<span className="text-[10.5px]">{Object.entries(md.evaluation.baseline_confidence).map(([k, v]) => `${k} ${v.toLocaleString('en-IN')}`).join(' · ')}</span>} hint="high ≥ 4 years, medium 3, low ≤ 2, insufficient < minimum" />
                      )}
                      {md.calibration?.note && <p className="text-[10.5px] text-amber-700">{md.calibration.note}</p>}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export default function PollutantsPage() {
  const { view } = useParams<{ view?: string }>()
  const { data, loading, error } = useApi<{ pollutants: PollutantStatus[]; note: string }>('/pollutants')
  const [qp] = useSearchParams()
  const list = data?.pollutants ?? []
  const fallback = list.find((p) => p.code !== 'CH4' && p.historical_rows > 0)?.code ?? 'NO2'
  const code = (qp.get('p') ?? fallback).toUpperCase()
  const mode = view === 'data' ? 'data' : view === 'models' ? 'models' : 'overview'
  const title = mode === 'data' ? 'Data & Preprocessing' : mode === 'models' ? 'Model Registry' : 'Atmospheric intelligence'
  return (
    <div data-testid="pollutants-page" data-view={mode}>
      <div className="mb-3">
        <div className="eyebrow mb-1">Multi-pollutant pipelines · India</div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink">{title}</h1>
        <div className="seg mt-2 text-[12px]">
          {([['/pollutants', 'Overview'], ['/pollutants/data', 'Data & Preprocessing'], ['/pollutants/models', 'Model Registry']] as const).map(([to, label]) => (
            <NavLink key={to} end to={to + (to === '/pollutants' ? '' : `?p=${code}`)} className={({ isActive }) => `seg-item no-underline hover:no-underline ${isActive ? 'seg-item-active' : ''}`}>
              {label}
            </NavLink>
          ))}
        </div>
      </div>
      {loading && <Loading label="Loading pollutant registry" />}
      {error && <ErrorState message={error} />}
      {data && mode === 'overview' && <OverviewView list={list} />}
      {data && mode !== 'overview' && (
        <>
          <PollutantTabs list={list} code={code} base={mode === 'data' ? '/pollutants/data' : '/pollutants/models'} />
          {mode === 'data' ? <DataView key={code} code={code} /> : <ModelsView key={code} code={code} />}
        </>
      )}
    </div>
  )
}
