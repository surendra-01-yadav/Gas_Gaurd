import { useState } from 'react'
import { useApi } from '../api'
import { Skeleton } from './glass'

/* ------------------------------------------------------------------ types (backend: app/intelligence.py) */
interface Contribution {
  feature: string
  definition: string
  value: number | null
  missing: boolean
  contribution_log_odds: number
  direction: string
  global_permutation_ap_drop: number | null
}
export interface Explanation {
  grid_cell?: string | null
  available: boolean
  reason?: string
  classification?: string
  classification_on_finding?: string
  model: { name?: string; version?: string; algorithm?: string; registry_status?: string; active_now?: boolean; meets_promotion_criteria?: boolean; training_period?: string[] }
  model_probability?: { value: number; stored_value: number | null; threshold: number; reproduced: boolean; reproduction_note: string; meaning: string; input_source: string }
  shap?: { method: string; base_value_log_odds: number; output_log_odds: number; uncalibrated_probability: number; contributions: Contribution[]; waterfall: { feature: string; start: number; end: number; delta: number }[] }
  decision_explanation?: string
  missing_features?: string[]
  validation?: { test: Record<string, number | null>; spatial_cv: Record<string, number | null>; note: string }
  limitations?: string[]
  data_quality: { evidence_quality?: string; n_overpass?: number; uncertainty_ppb?: number; aerosol_optical_depth?: number; freshness?: string; missing_features?: string[] }
  evidence_strength: { verification?: string | null; label?: string | null; why?: string | null }
  scientific_uncertainty: string[]
}
interface FusionSource {
  source: string
  role: string
  independent: boolean
  kind: string
  observed: boolean | null
  supports: boolean | null
  detections?: { source?: string; source_code?: string; observed_at?: string; detected_at_utc?: string; distance_km?: number; inside_cell?: boolean; instrument?: string }[]
  coverage?: { known: boolean; reason?: string; granules?: { granule: string; time: string }[] }
  note?: string | null
}
interface Fusion {
  classification: string
  why: string
  acquisition_utc?: string
  match_km?: number
  match_days?: number
  independent_acquisitions?: number
  sources: FusionSource[]
  timeline?: { time: string | null; source: string; event: string }[]
  caveats?: string[]
}

const LABEL: Record<string, string> = {
  local_enhancement_ppb: 'Above neighbouring cells', neighbour_std_ppb: 'Neighbour variability', spatial_deviation_ppb: 'Above India-wide median',
  temporal_delta_ppb: 'Change vs prior windows', temporal_z: 'Change vs prior windows (z)', xch4_ppb: 'Methane column (XCH₄)',
  wind_speed_ms: 'Wind speed', wind_u_ms: 'East–west wind', wind_v_ms: 'North–south wind', temperature_2m_k: 'Temperature',
  precipitation_m: 'Rainfall', aod: 'Aerosol optical depth', uncertainty_ppb: 'Retrieval uncertainty', neighbour_count: 'Neighbour coverage',
  quality_limited: 'Quality flag',
}
const FUSION_STYLE: Record<string, string> = {
  'MULTIPLE SOURCES SUPPORTING': 'border-forest-300 bg-forest-50 text-forest-700',
  'SINGLE SOURCE SUPPORTING': 'border-forest-200 bg-forest-50 text-forest-700',
  'CONFLICTING EVIDENCE': 'border-amber-300 bg-amber-50 text-amber-700',
  'NO INDEPENDENT EVIDENCE': 'border-line bg-mist text-muted',
  'INSUFFICIENT COVERAGE': 'border-line bg-mist text-muted',
}
/** Replace feature codes in backend text with their plain-language labels (longest codes first). */
const humanise = (text: string) =>
  Object.keys(LABEL).sort((a, b) => b.length - a.length).reduce((t, k) => t.split(k).join(LABEL[k].toLowerCase()), text)
const num = (v: number | null | undefined, d = 3) => (v == null ? '—' : v.toFixed(d))

/* ------------------------------------------------------------------ SHAP waterfall (log-odds) */
export function Waterfall({ shap, max = 10 }: { shap: NonNullable<Explanation['shap']>; max?: number }) {
  const steps = shap.waterfall.slice(0, max)
  const rest = shap.waterfall.slice(max)
  const restDelta = rest.reduce((a, s) => a + s.delta, 0)
  const points = [shap.base_value_log_odds, shap.output_log_odds, ...steps.flatMap((s) => [s.start, s.end])]
  const lo = Math.min(...points)
  const hi = Math.max(...points)
  const span = hi - lo || 1
  const x = (v: number) => ((v - lo) / span) * 100
  const bar = (start: number, end: number) => ({ left: `${x(Math.min(start, end))}%`, width: `${Math.max(0.6, Math.abs(x(end) - x(start)))}%` })
  return (
    <div className="space-y-1" data-testid="shap-waterfall" role="img" aria-label="SHAP waterfall: each feature's contribution from the base value to the model output, in log-odds">
      <Line label="Base value (average model output)" value={shap.base_value_log_odds} style={bar(lo, shap.base_value_log_odds)} tone="bg-slate-300" />
      {steps.map((s) => (
        <Line key={s.feature} label={LABEL[s.feature] ?? s.feature} value={s.delta} signed style={bar(s.start, s.end)}
          tone={s.delta > 0 ? 'bg-amber-500' : 'bg-forest-600'} />
      ))}
      {rest.length > 0 && <div className="pl-1 text-[10.5px] text-muted">+ {rest.length} smaller contributions, total {restDelta >= 0 ? '+' : ''}{restDelta.toFixed(3)}</div>}
      <Line label="Model output" value={shap.output_log_odds} style={bar(lo, shap.output_log_odds)} tone="bg-slate-500" bold />
      <div className="flex justify-between pl-[42%] font-mono text-[9.5px] text-muted"><span>{lo.toFixed(2)}</span><span>log-odds</span><span>{hi.toFixed(2)}</span></div>
    </div>
  )
}

function Line({ label, value, style, tone, signed = false, bold = false }: { label: string; value: number; style: { left: string; width: string }; tone: string; signed?: boolean; bold?: boolean }) {
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span className={`w-[42%] shrink-0 truncate ${bold ? 'font-semibold text-ink' : 'text-ink/80'}`} title={label}>{label}</span>
      <span className="relative h-3 flex-1 rounded-sm bg-mist">
        <span className={`absolute top-0 h-3 rounded-sm ${tone}`} style={style} />
      </span>
      <span className="w-14 shrink-0 text-right font-mono text-[10.5px] text-ink">{signed && value > 0 ? '+' : ''}{value.toFixed(3)}</span>
    </div>
  )
}

/* ------------------------------------------------------------------ panels */
function Quad({ x }: { x: Explanation }) {
  const p = x.model_probability
  const cells: [string, string, string][] = [
    ['Model score', p ? `${p.value.toFixed(3)} (threshold ${p.threshold.toFixed(3)})` : '—', 'Ranking score of an experimental classifier, not a probability of a plume or leak'],
    ['Evidence strength', x.evidence_strength.label ?? x.evidence_strength.verification ?? 'not assessed', x.evidence_strength.why ?? 'From the verification engine'],
    ['Data quality', `${x.data_quality.evidence_quality ?? '—'} · ${x.data_quality.n_overpass ?? '—'} passes`, `Uncertainty ${num(x.data_quality.uncertainty_ppb, 2)} ppb · AOD ${num(x.data_quality.aerosol_optical_depth, 3)}`],
    ['Scientific uncertainty', 'High', x.scientific_uncertainty[0]],
  ]
  return (
    <div className="grid grid-cols-2 gap-1.5" data-testid="xai-quad">
      {cells.map(([k, v, h]) => (
        <div key={k} className="rounded-lg border border-line/70 bg-white/80 p-2" title={h}>
          <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">{k}</div>
          <div className="mt-0.5 text-[12px] font-medium text-ink">{v}</div>
          <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-muted">{h}</div>
        </div>
      ))}
    </div>
  )
}

function ExplanationPanel({ invId, ref_ }: { invId: string; ref_: string }) {
  const { data: x, loading, error, reload } = useApi<Explanation>(`/intelligence/findings/${encodeURIComponent(invId)}/${encodeURIComponent(ref_)}/explanation`)
  const [all, setAll] = useState(false)
  if (loading) return <div className="space-y-1.5"><Skeleton className="h-16 w-full" /><Skeleton className="h-28 w-full" /></div>
  if (error || !x) return <Retry message={error ?? 'No explanation'} onRetry={reload} />
  if (!x.available) return <p className="text-[12px] leading-relaxed text-muted" data-testid="xai-unavailable">{x.reason}</p>
  const p = x.model_probability!
  const t = x.validation?.test ?? {}
  const cv = x.validation?.spatial_cv ?? {}
  return (
    <div className="space-y-3" data-testid="xai-panel">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="chip border-amber-300 bg-amber-50 text-amber-700">{x.classification}</span>
        <span className="chip border-line bg-mist text-muted">{x.model.name} {x.model.version} · {x.model.registry_status}{x.model.active_now ? ' · active' : ''}</span>
        {!x.model.meets_promotion_criteria && <span className="chip border-amber-200 bg-amber-50 text-amber-700">experimental · weak skill</span>}
      </div>
      <Quad x={x} />
      <p className="text-[12px] leading-relaxed text-ink" data-testid="xai-decision">{humanise(x.decision_explanation ?? '')}</p>
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[11.5px] font-semibold text-ink">SHAP waterfall</span>
          <span className="flex items-center gap-2 text-[10.5px] text-muted">
            <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-amber-500" />towards plume class</span>
            <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-forest-600" />away</span>
          </span>
        </div>
        <Waterfall shap={x.shap!} max={all ? 99 : 8} />
        <button className="mt-1 text-[11px] text-forest-700 underline-offset-2 hover:underline" onClick={() => setAll((v) => !v)}>{all ? 'Show top 8' : 'Show all features'}</button>
      </div>
      <details className="rounded-lg border border-line/70 bg-white/70 p-2">
        <summary className="cursor-pointer text-[11.5px] font-semibold text-ink">Feature values and contributions</summary>
        <table className="mt-1.5 w-full text-[11px]" data-testid="xai-table">
          <thead><tr className="text-left text-[10px] uppercase tracking-[0.08em] text-muted"><th className="py-1">Feature</th><th>Value</th><th className="text-right">SHAP</th><th className="text-right" title="Drop in test average precision when the feature is shuffled (global importance)">Global</th></tr></thead>
          <tbody>
            {x.shap!.contributions.map((c) => (
              <tr key={c.feature} className="border-t border-line/60" title={c.definition}>
                <td className="py-1 pr-2 text-ink">{LABEL[c.feature] ?? c.feature}</td>
                <td className="font-mono text-ink/80">{c.missing ? <span className="text-amber-700">missing</span> : c.value}</td>
                <td className={`text-right font-mono ${c.contribution_log_odds > 0 ? 'text-amber-700' : 'text-forest-700'}`}>{c.contribution_log_odds > 0 ? '+' : ''}{c.contribution_log_odds.toFixed(3)}</td>
                <td className="text-right font-mono text-muted">{num(c.global_permutation_ap_drop, 4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <div className="rounded-lg border border-line/70 bg-mist/60 p-2 text-[11px] leading-relaxed text-ink/80">
        <div><b>Validation.</b> Test ROC-AUC {num(t.roc_auc, 2)}, PR-AUC {num(t.average_precision, 3)} (prevalence {num(t.prevalence, 3)}); unseen-region ROC-AUC {num(cv.roc_auc_mean, 2)}. {x.validation?.note}</div>
        <div className="mt-1"><b>Score check.</b> {p.reproduction_note} <span className="text-muted">Inputs: {p.input_source}.</span></div>
        <div className="mt-1 text-muted">{x.shap!.method}</div>
      </div>
      <details className="text-[11px]">
        <summary className="cursor-pointer font-semibold text-ink">Limitations</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink/80">
          {[...x.scientific_uncertainty, ...(x.limitations ?? [])].map((l, i) => <li key={i}>{l}</li>)}
        </ul>
      </details>
    </div>
  )
}

function FusionPanel({ invId, ref_ }: { invId: string; ref_: string }) {
  const { data: e, loading, error, reload } = useApi<Fusion>(`/intelligence/findings/${encodeURIComponent(invId)}/${encodeURIComponent(ref_)}/evidence`)
  if (loading) return <Skeleton className="h-24 w-full" />
  if (error || !e) return <Retry message={error ?? 'No evidence'} onRetry={reload} />
  const state = (s: FusionSource) =>
    s.supports ? ['supports', 'text-forest-700'] : s.observed === true ? ['observed · no detection', 'text-amber-700'] : s.observed === false ? ['not observed', 'text-muted'] : ['coverage unknown', 'text-muted']
  return (
    <div className="space-y-2.5" data-testid="fusion-panel">
      <div>
        <span className={`chip ${FUSION_STYLE[e.classification] ?? 'border-line bg-mist text-muted'}`} data-testid="fusion-class">{e.classification}</span>
        <p className="mt-1.5 text-[12px] leading-relaxed text-ink">{e.why}</p>
        {e.match_km != null && <p className="text-[10.5px] text-muted">Search: within {e.match_km} km and ±{e.match_days} days of the overpass {e.acquisition_utc?.slice(0, 10)}.</p>}
      </div>
      <ul className="divide-y divide-line/60 rounded-lg border border-line/70 bg-white/80">
        {e.sources.map((s) => {
          const [txt, cls] = state(s)
          return (
            <li key={s.source} className="p-2 text-[11.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">{s.source}</span>
                <span className={`shrink-0 text-[10.5px] font-semibold ${cls}`}>{s.kind === 'modelled' ? 'context' : txt}</span>
              </div>
              <div className="text-[10.5px] text-muted">{s.role}{s.independent ? ' · independent instrument' : ''}</div>
              {(s.detections?.length ?? 0) > 0 && (
                <ul className="mt-1 space-y-0.5 text-[10.5px] text-ink/80">
                  {s.detections!.slice(0, 5).map((d, i) => (
                    <li key={i}>{(d.observed_at ?? d.detected_at_utc ?? '').slice(0, 10)} · {d.distance_km} km{d.inside_cell != null ? (d.inside_cell ? ' · inside cell' : ' · outside cell') : ''}{d.instrument ? ` · ${d.instrument}` : ''}</li>
                  ))}
                </ul>
              )}
              {s.coverage && <div className="mt-0.5 text-[10.5px] text-muted">Coverage: {s.coverage.known ? `${s.coverage.granules?.length ?? 0} EMIT scene(s) over the cell` : s.coverage.reason}</div>}
              {s.note && <div className="mt-0.5 text-[10.5px] leading-snug text-muted">{s.note}</div>}
            </li>
          )
        })}
      </ul>
      {(e.timeline?.length ?? 0) > 1 && (
        <details className="text-[11px]">
          <summary className="cursor-pointer font-semibold text-ink">Evidence timeline ({e.timeline!.length})</summary>
          <ol className="mt-1 space-y-0.5 border-l border-line pl-3">
            {e.timeline!.map((t, i) => <li key={i} className="text-ink/80"><span className="font-mono text-[10.5px] text-muted">{(t.time ?? '').slice(0, 10)}</span> · {t.source} · {t.event}</li>)}
          </ol>
        </details>
      )}
      <ul className="list-disc space-y-0.5 pl-4 text-[10.5px] text-muted">{e.caveats?.map((c) => <li key={c}>{c}</li>)}</ul>
    </div>
  )
}

function Retry({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-mist/60 p-2 text-[11.5px] text-muted">
      <span>{message}</span>
      <button className="btn h-7 px-2 text-[11px]" onClick={onRetry}>Retry</button>
    </div>
  )
}

/** Collapsed by default: the explanation and fusion requests run only when a section is opened. */
export default function FindingIntelligence({ invId, findingRef }: { invId: string; findingRef: string }) {
  const [openX, setOpenX] = useState(false)
  const [openE, setOpenE] = useState(false)
  return (
    <>
      <details className="rounded-xl border border-line/70 bg-white/75 p-3" data-testid="finding-xai" onToggle={(ev) => setOpenX((ev.target as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Why did the model flag this? · explainable AI</summary>
        {openX && <div className="mt-2"><ExplanationPanel key={`${invId}-${findingRef}`} invId={invId} ref_={findingRef} /></div>}
      </details>
      <details className="rounded-xl border border-line/70 bg-white/75 p-3" data-testid="finding-fusion" onToggle={(ev) => setOpenE((ev.target as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Multi-satellite evidence · independent observations</summary>
        {openE && <div className="mt-2"><FusionPanel key={`${invId}-${findingRef}`} invId={invId} ref_={findingRef} /></div>}
      </details>
    </>
  )
}
