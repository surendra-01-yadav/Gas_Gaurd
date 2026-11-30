import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { postApi } from '../api'
import { EmptyState, ErrorState, Loading } from '../components/ui'
import { formatWhen } from '../components/investigation'
import { KindBadge } from './WorkspacePage'
import { SEVERITY_HEX } from '../live/groundPlume'

interface CompareInv {
  kind: 'live' | 'historical'
  id: string
  pipeline: string
  label: string | null
  created_at: string
  status: string
  freshness: string | null
  centroid: { lat: number; lon: number } | null
  bounds: [number, number, number, number] | null
  observation_time: string | null
  processing_time: string | null
  window: [string | null, string | null]
  window_kind: string
  methane_ppb: number | null
  baseline_ppb: number | null
  baseline_kind: string | null
  deviation_ppb: number | null
  model: string | null
  model_kind: string | null
  model_score: number | null
  score_kind: string
  findings: number | null
  cells_scored: number | null
  evidence_quality: string | null
  wind: { speed_ms: number; from_deg: number; source: string; kind: string } | null
  finding_points: { ref: string; lat: number; lon: number; severity: string; value_ppb: number | null }[]
}
interface CompareResponse {
  investigations: CompareInv[]
  pairs: { a: string; b: string; distance: string; methane_difference_ppb: number | null; same_pipeline_and_model: boolean }[]
  caveats: string[]
}

const COLORS = ['#0891b2', '#7c3aed', '#c2410c', '#1d4ed8']
const fmt = (v: number | null | undefined, unit = '', d = 1) => (v == null ? '—' : `${v.toFixed(d)}${unit}`)

function MiniMap({ invs }: { invs: CompareInv[] }) {
  const pts = invs.flatMap((inv, i) => [
    ...(inv.centroid?.lat != null ? [{ lat: inv.centroid.lat, lon: inv.centroid.lon, i, centre: true, sev: '' }] : []),
    ...inv.finding_points.map((p) => ({ lat: p.lat, lon: p.lon, i, centre: false, sev: p.severity })),
  ])
  if (!pts.length) return <p className="text-[11px] text-muted">No coordinates stored.</p>
  const lats = pts.map((p) => p.lat)
  const lons = pts.map((p) => p.lon)
  const pad = 0.5
  const [w, s, e, n] = [Math.min(...lons) - pad, Math.min(...lats) - pad, Math.max(...lons) + pad, Math.max(...lats) + pad]
  const W = 520
  const H = Math.max(180, Math.min(360, (W * (n - s)) / Math.max(0.01, e - w)))
  const X = (lon: number) => ((lon - w) / (e - w)) * W
  const Y = (lat: number) => H - ((lat - s) / (n - s)) * H
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded border border-line bg-[#f3f6f2]" data-testid="compare-map">
      {invs.map((inv, i) => inv.bounds && (
        <rect key={`b${i}`} x={X(inv.bounds[0])} y={Y(inv.bounds[3])} width={X(inv.bounds[2]) - X(inv.bounds[0])} height={Y(inv.bounds[1]) - Y(inv.bounds[3])}
          fill="none" stroke={COLORS[i]} strokeDasharray="4 3" strokeWidth={1.2} />
      ))}
      {pts.map((p, k) => p.centre
        ? <g key={k}><line x1={X(p.lon) - 6} x2={X(p.lon) + 6} y1={Y(p.lat)} y2={Y(p.lat)} stroke={COLORS[p.i]} strokeWidth={2} /><line y1={Y(p.lat) - 6} y2={Y(p.lat) + 6} x1={X(p.lon)} x2={X(p.lon)} stroke={COLORS[p.i]} strokeWidth={2} /></g>
        : <circle key={k} cx={X(p.lon)} cy={Y(p.lat)} r={4.5} fill={SEVERITY_HEX[p.sev as keyof typeof SEVERITY_HEX] ?? '#64748b'} stroke={COLORS[p.i]} strokeWidth={1.6} />)}
      <text x={6} y={H - 6} fontSize={9} fill="#475569">{w.toFixed(1)}–{e.toFixed(1)}°E · {s.toFixed(1)}–{n.toFixed(1)}°N · + area centre · ● finding (severity colour)</text>
    </svg>
  )
}

export default function ComparePage() {
  const [params] = useSearchParams()
  const items = (params.get('items') ?? '').split(',').filter(Boolean).map((k) => ({ kind: k.split(':')[0], id: k.slice(k.indexOf(':') + 1) }))
  const [data, setData] = useState<CompareResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (items.length < 2) return
    setData(null)
    setError(null)
    postApi<CompareResponse>('/workspace/compare', { items }).then(setData).catch((e) => setError((e as Error).message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.get('items')])

  if (items.length < 2)
    return (
      <div className="card">
        <EmptyState title="Nothing selected to compare" body="Tick 2–4 investigations in History, then choose Compare." />
        <div className="-mt-6 pb-8 text-center">
          <Link to="/investigations/history" className="btn no-underline hover:no-underline">Open history</Link>
        </div>
      </div>
    )
  if (error) return <ErrorState message={error} />
  if (!data) return <Loading label="Loading investigations…" />
  const invs = data.investigations
  const rowsSpec: [string, (i: CompareInv) => React.ReactNode][] = [
    ['Pipeline', (i) => <span className="flex items-center gap-1"><KindBadge kind={i.kind} />{i.pipeline}</span>],
    ['Area', (i) => i.label ?? '—'],
    ['Status', (i) => i.status.replace(/_/g, ' ').toLowerCase()],
    ['Investigation run', (i) => formatWhen(i.created_at)],
    ['Satellite observation', (i) => i.observation_time ? i.observation_time.replace('T', ' ').slice(0, 16) : '—'],
    ['Processing date', (i) => i.processing_time ? i.processing_time.replace('T', ' ').slice(0, 16) : '—'],
    ['Aggregation window', (i) => `${i.window[0]?.slice(0, 10) ?? '?'} → ${i.window[1]?.slice(0, 10) ?? '?'} · ${i.window_kind}`],
    ['Methane (lead cell)', (i) => fmt(i.methane_ppb, ' ppb')],
    ['Baseline', (i) => <>{fmt(i.baseline_ppb, ' ppb')}<div className="text-[10px] text-muted">{i.baseline_kind ?? ''}</div></>],
    ['Deviation', (i) => fmt(i.deviation_ppb, ' ppb')],
    ['Model', (i) => i.model ?? '—'],
    ['Model score', (i) => <>{i.model_score != null ? i.model_score.toFixed(3) : '—'}<div className="text-[10px] text-muted">{i.score_kind}</div></>],
    ['Flagged cells / scored', (i) => `${i.findings ?? '—'} / ${i.cells_scored ?? '—'}`],
    ['Evidence quality', (i) => i.evidence_quality ?? '—'],
    ['Wind at overpass', (i) => i.wind ? `${i.wind.speed_ms} m/s from ${i.wind.from_deg}° (${i.wind.kind}, ${i.wind.source})` : 'not stored / not available'],
    ['Freshness', (i) => i.freshness ?? '—'],
  ]
  return (
    <div data-testid="compare-page">
      <div className="mb-3">
        <Link to="/workspace" className="text-[11px] text-muted hover:text-ink">← Workspace</Link>
        <h1 className="mt-1 text-[22px] font-semibold tracking-[-0.02em] text-ink">Compare investigations</h1>
      </div>
      <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-900" data-testid="compare-caveats">
        <div className="mb-1 font-semibold">Read before comparing</div>
        <ul className="list-disc space-y-0.5 pl-4">{data.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
      </div>
      <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {invs.map((i, k) => (
          <div key={i.id} className="card p-3" style={{ borderTop: `3px solid ${COLORS[k]}` }}>
            <div className="flex items-center gap-1.5"><KindBadge kind={i.kind} /><Link to={i.kind === 'live' ? `/live?id=${i.id}` : `/analysis/${i.id}`} className="truncate text-[12px] font-semibold text-ink hover:underline">{i.label}</Link></div>
            <div className="mt-0.5 font-mono text-[10px] text-muted">{i.id}</div>
            <div className="mt-1.5 text-[18px] font-semibold tabular-nums text-ink">{fmt(i.methane_ppb, ' ppb')}</div>
            <div className="text-[10.5px] text-muted">deviation {fmt(i.deviation_ppb, ' ppb')} · {i.findings ?? 0} flagged</div>
          </div>
        ))}
      </div>
      <div className="card mb-3 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-[11px]" data-testid="compare-table">
          <thead className="bg-paper text-[10px] uppercase tracking-[0.06em] text-muted"><tr><th className="px-3 py-2">Parameter</th>{invs.map((i, k) => <th key={i.id} className="px-3 py-2" style={{ color: COLORS[k] }}>{i.id}</th>)}</tr></thead>
          <tbody>{rowsSpec.map(([name, f]) => <tr key={name} className="border-t border-line align-top"><td className="px-3 py-1.5 font-medium text-ink">{name}</td>{invs.map((i) => <td key={i.id} className="px-3 py-1.5">{f(i)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="card p-3"><div className="mb-2 text-[12px] font-semibold text-ink">Locations and findings</div><MiniMap invs={invs} /></div>
        <div className="card p-3 text-[11px]">
          <div className="mb-2 text-[12px] font-semibold text-ink">Pairwise</div>
          {data.pairs.map((p) => (
            <div key={p.b} className="border-t border-line py-1.5 first:border-t-0">
              <span className="font-mono text-[10px]">{p.a}</span> vs <span className="font-mono text-[10px]">{p.b}</span>
              <div>{p.distance} · methane difference {p.methane_difference_ppb != null ? `${p.methane_difference_ppb > 0 ? '+' : ''}${p.methane_difference_ppb} ppb` : 'not computable'}</div>
              <div className={p.same_pipeline_and_model ? 'text-muted' : 'text-amber-800'}>{p.same_pipeline_and_model ? 'Same pipeline and model.' : 'Different pipeline or model: values are context, not a measured change.'}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
