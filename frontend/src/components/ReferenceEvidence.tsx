/**
 * Reference evidence for one finding, in five categories that are never presented as equivalent:
 * independent methane-plume observations, surface-pollutant context, thermal surface temperature,
 * authoritative confirmation, and what is missing. Data: GET /api/evidence/reference (stored data only).
 */
import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw, Thermometer } from 'lucide-react'

type State = 'MATCHED' | 'NOT_MATCHED' | 'DUPLICATE' | 'INSUFFICIENT_EVIDENCE' | 'SOURCE_UNAVAILABLE' | 'INCOMPATIBLE_MEASUREMENT' | 'CONFIRMATION_AVAILABLE'

interface PlumeRecord {
  source: string
  source_id: string
  observed_at?: string
  distance_km?: number
  dt_days?: number | null
  instrument?: string | null
  acquisition_id?: string | null
  acquisition_group?: string
  state: State
}
interface Category {
  label: string
  state: State
  family?: string
  contribution?: string
  records?: PlumeRecord[] | { kind: string; source: string; reference: string }[]
  independent_acquisitions?: number
  duplicate_records?: number
  uncertain_grouping?: boolean
  limitations?: string
  validation?: string
  stations?: { station: string; distance_km: number; mean_ugm3: number; ratio_to_baseline: number | null; readings: number }[]
  baseline?: { scope: string; stations: number; median_ugm3: number } | null
  rejected_groups?: Record<string, string> | null
  stage?: string
  stages?: { stage: string; status: string; detail?: string }[]
  value_c?: number
  valid_pixels?: number
  granule_id?: string
  acquired_at?: string
}
interface Reference {
  time: string
  pollutant: string
  thresholds: { plume_km: number; plume_days: number; rules: string }
  categories: { independent_plume: Category; surface_context: Category; thermal: Category; confirmation: Category }
  missing: string[]
}

const STATE_STYLE: Record<State, string> = {
  MATCHED: 'border-teal-200 bg-teal-50 text-teal-700',
  CONFIRMATION_AVAILABLE: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  NOT_MATCHED: 'border-line bg-mist text-muted',
  DUPLICATE: 'border-violet-200 bg-violet-50 text-violet-700',
  INSUFFICIENT_EVIDENCE: 'border-amber-200 bg-amber-50 text-amber-700',
  SOURCE_UNAVAILABLE: 'border-amber-200 bg-amber-50 text-amber-700',
  INCOMPATIBLE_MEASUREMENT: 'border-slate-200 bg-slate-50 text-slate-600',
}

export function EvidenceState({ state }: { state: State }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold tracking-[0.02em] ${STATE_STYLE[state]}`} data-state={state}>
      {state.replace(/_/g, ' ')}
    </span>
  )
}

function Row({ title, cat, children }: { title: string; cat: Category; children?: React.ReactNode }) {
  return (
    <div className="border-b border-line/60 py-2.5 last:border-0" data-category={title}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-ink">{cat.label}</div>
          {cat.contribution && <div className="text-[11.5px] leading-snug text-muted">{cat.contribution}</div>}
        </div>
        <EvidenceState state={cat.state} />
      </div>
      {children}
    </div>
  )
}

export default function ReferenceEvidence({ lat, lon, at, pollutant = 'CH4', monthly = false }: { lat: number; lon: number; at: string; pollutant?: string; monthly?: boolean }) {
  const [data, setData] = useState<Reference | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)
  const load = useCallback(() => {
    const c = new AbortController()
    setError(null)
    fetch(`/api/evidence/reference?lat=${lat}&lon=${lon}&at=${encodeURIComponent(at)}&pollutant=${pollutant}${monthly ? '&monthly=true' : ''}`, { signal: c.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        setData((await r.json()) as Reference)
      })
      .catch((e: Error) => e.name !== 'AbortError' && setError(e.message))
    return () => c.abort()
  }, [lat, lon, at, pollutant, monthly])
  useEffect(() => load(), [load])

  const processThermal = async () => {
    if (processing) return
    setProcessing(true)
    try {
      await fetch(`/api/context/ecostress?lat=${lat}&lon=${lon}`, { method: 'POST' })
      load()
    } finally {
      setProcessing(false)
    }
  }

  if (error)
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[12px] text-red-700">
        Reference evidence unavailable ({error})
        <button className="btn h-7 px-2 text-[11.5px]" onClick={load}><RefreshCw size={12} aria-hidden /> Retry</button>
      </div>
    )
  if (!data) return <div className="skeleton h-28 w-full rounded-xl" aria-busy="true" />
  const { independent_plume: pl, surface_context: sc, thermal: th, confirmation: cf } = data.categories
  const plumes = (pl.records ?? []) as PlumeRecord[]
  return (
    <div data-testid="reference-evidence">
      <Row title="plume" cat={pl}>
        {plumes.length > 0 && (
          <div className="mt-1.5 overflow-x-auto scroll-thin">
            <table className="w-full min-w-[460px] text-[11.5px]">
              <thead className="text-left text-muted">
                <tr><th className="py-1 pr-2 font-medium">Source</th><th className="pr-2 font-medium">Acquisition</th><th className="pr-2 text-right font-medium">Distance</th><th className="pr-2 text-right font-medium">Δt</th><th className="font-medium">Counted</th></tr>
              </thead>
              <tbody>
                {plumes.map((r) => (
                  <tr key={`${r.source}${r.source_id}`} className="border-t border-line/50" data-record-state={r.state}>
                    <td className="py-1 pr-2" title={r.source_id}>{r.source === 'nasa_emit_plm' ? 'NASA EMIT' : 'Carbon Mapper'}{r.instrument ? ` · ${r.instrument}` : ''}</td>
                    <td className="pr-2 font-mono text-[10.5px]">{r.acquisition_id ?? '—'}</td>
                    <td className="pr-2 text-right tabular-nums">{r.distance_km != null ? `${r.distance_km} km` : '—'}</td>
                    <td className="pr-2 text-right tabular-nums">{r.dt_days != null ? `${r.dt_days > 0 ? '+' : ''}${r.dt_days} d` : '—'}</td>
                    <td>{r.state === 'MATCHED' ? <EvidenceState state="MATCHED" /> : <span title="Same acquisition as a record above (another catalogue or another plume in the same scene): counted once"><EvidenceState state="DUPLICATE" /></span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-[11px] text-muted">
              {pl.independent_acquisitions} independent acquisition(s) from {plumes.length} record(s){pl.duplicate_records ? `; ${pl.duplicate_records} same-acquisition record(s) counted once` : ''}. Window {data.thresholds.plume_km} km · ±{data.thresholds.plume_days} days. {pl.limitations}
            </p>
          </div>
        )}
      </Row>
      <Row title="surface" cat={sc}>
        {sc.stations && sc.stations.length > 0 && (
          <ul className="mt-1 space-y-0.5 text-[11.5px] text-ink/80">
            {sc.stations.slice(0, 3).map((s) => (
              <li key={s.station}>{s.station} · {s.distance_km} km · {s.mean_ugm3} µg/m³ ({s.ratio_to_baseline}× baseline, {s.readings} readings)</li>
            ))}
            {sc.baseline && <li className="text-muted">Baseline: {sc.baseline.scope}, {sc.baseline.stations} stations, median {sc.baseline.median_ugm3} µg/m³</li>}
          </ul>
        )}
        {sc.rejected_groups && Object.keys(sc.rejected_groups).length > 0 && (
          <p className="mt-1 text-[11px] text-muted">Rejected: {Object.entries(sc.rejected_groups).map(([k, v]) => `${k} — ${v}`).join('; ')}</p>
        )}
      </Row>
      <Row title="thermal" cat={th}>
        <div className="mt-1.5 flex flex-wrap items-center gap-1" aria-label="ECOSTRESS processing stages">
          {['GRANULE_DISCOVERED', 'GRANULE_DOWNLOADED', 'GRANULE_VALIDATED', 'PIXELS_PROCESSED', 'VALID_OBSERVATION'].map((stg) => {
            const reached = (th.stages ?? []).some((s) => s.stage === stg && s.status === 'ok')
            return <span key={stg} className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${reached ? 'bg-teal-50 text-teal-700' : 'bg-mist text-muted/80'}`}>{stg.replace(/_/g, ' ').toLowerCase()}</span>
          })}
        </div>
        {th.state === 'MATCHED' && th.value_c != null && (
          <p className="mt-1 text-[12px] text-ink">{th.value_c} °C land surface · {th.valid_pixels} valid 70 m pixel(s) · {th.acquired_at?.slice(0, 16).replace('T', ' ')} UTC</p>
        )}
        {th.state !== 'MATCHED' && (
          <button className="btn mt-1.5 h-7 px-2 text-[11.5px]" onClick={processThermal} disabled={processing} aria-busy={processing} data-testid="ecostress-process">
            {processing ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Thermometer size={12} aria-hidden />}
            {processing ? 'Downloading and screening pixels…' : 'Process newest ECOSTRESS granule'}
          </button>
        )}
      </Row>
      <Row title="confirmation" cat={cf} />
      {data.missing.length > 0 && (
        <p className="pt-1 text-[11px] text-muted">Missing or not matched: {data.missing.join(', ')}. Missing evidence is not evidence of absence.</p>
      )}
    </div>
  )
}
