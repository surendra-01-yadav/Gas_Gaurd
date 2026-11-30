/**
 * Scientific analysis building blocks for archive (HISTORICAL) investigations.
 *
 * Every chart is computed only from the stored investigation record (`/api/investigations/{id}`):
 * scored Sentinel-5P monthly observations, their seasonal baselines, Isolation Forest outputs and the
 * reported findings. Nothing is interpolated, simulated or filled in. Empty inputs render an honest empty state.
 */
import { useMemo, type ReactNode } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts'
import type { EvidenceObservation, Finding } from '../api'
import { chartColors, tooltipStyle } from './ui'

const AXIS = { fontSize: 11, fill: chartColors.axis }

export function ChartFrame({
  title,
  kind,
  note,
  children,
  testId,
}: {
  title: string
  kind: 'Observed' | 'Model output' | 'Observed + model' | 'Data quality' | 'Provenance'
  note?: ReactNode
  children: ReactNode
  testId?: string
}) {
  const kindCls =
    kind === 'Observed'
      ? 'bg-teal-50 text-teal-700'
      : kind === 'Model output'
        ? 'bg-violet-50 text-violet-700'
        : kind === 'Observed + model'
          ? 'bg-forest-50 text-forest-700'
          : 'bg-mist text-muted'
  return (
    <figure className="rounded-2xl border border-line/70 bg-white/80 p-4" data-testid={testId}>
      <figcaption className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold text-ink">{title}</span>
        <span className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold ${kindCls}`}>{kind}</span>
      </figcaption>
      {children}
      {note && <p className="mt-2 text-[11.5px] leading-relaxed text-muted">{note}</p>}
    </figure>
  )
}

/** One numbered analysis question. */
export function Question({ n, title, children, aside }: { n: number; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line/70 bg-white/80 p-4 md:p-5" data-question={n}>
      <h2 className="mb-3 flex items-center gap-2.5 text-[15px] font-semibold tracking-tight text-ink">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-forest-50 text-[12px] font-semibold text-forest-700">{n}</span>
        <span className="flex-1">{title}</span>
        {aside}
      </h2>
      {children}
    </section>
  )
}

/** Compact key fact. */
export function Fact({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-line/70 bg-white/80 px-3.5 py-2.5">
      <div className="text-[11.5px] text-muted">{label}</div>
      <div className="mt-0.5 text-[17px] font-semibold tabular-nums tracking-tight text-ink">{value}</div>
      {sub && <div className="text-[11px] text-muted">{sub}</div>}
    </div>
  )
}

/** Key/value row. */
export function KV({ k, v, hint }: { k: string; v: ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 py-1.5 text-[12.5px] last:border-0">
      <span className="shrink-0 text-muted" title={hint}>{k}</span>
      <span className="text-right tabular-nums text-ink">{v}</span>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <div className="flex h-[200px] items-center justify-center rounded-xl bg-mist/50 text-[12px] text-muted">{text}</div>
}

/** Monthly mean observed XCH4 vs the mean seasonal baseline, with reported findings overlaid. */
export function ConcentrationTrend({ observations, findings }: { observations: EvidenceObservation[]; findings: Finding[] }) {
  const unit = observations.find((o) => o.unit)?.unit ?? 'ppb'
  const data = useMemo(() => {
    const by = new Map<string, { v: number[]; b: number[]; f: number[] }>()
    for (const o of observations) {
      if (!Number.isFinite(o.value) || !o.observed_at) continue
      const m = o.observed_at.slice(0, 7)
      const r = by.get(m) ?? { v: [], b: [], f: [] }
      r.v.push(o.value)
      if (o.baseline != null) r.b.push(o.baseline)
      by.set(m, r)
    }
    for (const f of findings) {
      if (f.observed_value == null || !f.observed_at) continue
      const m = f.observed_at.slice(0, 7)
      const r = by.get(m) ?? { v: [], b: [], f: [] }
      r.f.push(f.observed_value)
      by.set(m, r)
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
    return [...by.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, r]) => ({ month, observed: mean(r.v), baseline: mean(r.b), finding: r.f.length ? Math.max(...r.f) : null, n: r.v.length }))
  }, [observations, findings])
  if (data.length < 2) return <Empty text="Fewer than two observed months — no trend to show." />
  return (
    <div className="h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
          <CartesianGrid stroke={chartColors.grid} vertical={false} />
          <XAxis dataKey="month" tick={AXIS} tickLine={false} axisLine={{ stroke: chartColors.grid }} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={52} domain={['auto', 'auto']} label={{ value: unit, angle: -90, position: 'insideLeft', style: AXIS }} />
          <Tooltip
            {...tooltipStyle}
            formatter={(v: number, name: string) => [v == null ? '—' : `${v.toFixed(1)} ${unit}`, name]}
            labelFormatter={(m: string) => {
              const row = data.find((d) => d.month === m)
              return `${m} · ${row?.n ?? 0} observation${row?.n === 1 ? '' : 's'}`
            }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line type="linear" dataKey="baseline" name="Seasonal baseline (mean)" stroke={chartColors.slate} strokeDasharray="4 4" dot={false} strokeWidth={1.5} connectNulls />
          <Line type="linear" dataKey="observed" name="Observed XCH₄ (monthly mean)" stroke={chartColors.teal} strokeWidth={2} dot={{ r: 2.5 }} connectNulls />
          <Scatter dataKey="finding" name="Reported finding (max)" fill="#f97316" />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Isolation Forest output for every stored scored observation: deviation from baseline vs anomaly percentile. */
export function ModelOutputScatter({
  observations,
  findings,
  threshold,
}: {
  observations: EvidenceObservation[]
  findings: Finding[]
  threshold?: number | null
}) {
  const findingKeys = useMemo(
    () => new Set(findings.map((f) => `${f.observed_at?.slice(0, 7)}|${f.lat?.toFixed(3)}|${f.lon?.toFixed(3)}`)),
    [findings],
  )
  const { normal, flagged } = useMemo(() => {
    const normal: { x: number; y: number }[] = []
    const flagged: { x: number; y: number }[] = []
    for (const o of observations) {
      if (o.baseline == null || o.percentile == null) continue
      const pt = { x: +(o.value - o.baseline).toFixed(2), y: +o.percentile.toFixed(3) }
      const key = `${o.observed_at?.slice(0, 7)}|${o.lat?.toFixed(3)}|${o.lon?.toFixed(3)}`
      ;(findingKeys.has(key) ? flagged : normal).push(pt)
    }
    for (const f of findings) {
      const e = f.evidence ?? {}
      if (f.observed_value == null || f.baseline_value == null || e.anomaly_percentile == null) continue
      const key = `${f.observed_at?.slice(0, 7)}|${f.lat?.toFixed(3)}|${f.lon?.toFixed(3)}`
      if (!observations.some((o) => `${o.observed_at?.slice(0, 7)}|${o.lat?.toFixed(3)}|${o.lon?.toFixed(3)}` === key))
        flagged.push({ x: +(f.observed_value - f.baseline_value).toFixed(2), y: +e.anomaly_percentile.toFixed(3) })
    }
    return { normal, flagged }
  }, [observations, findings, findingKeys])
  if (normal.length + flagged.length === 0) return <Empty text="No scored observations are stored with this investigation." />
  return (
    <div className="h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ top: 8, right: 12, bottom: 18, left: 0 }}>
          <CartesianGrid stroke={chartColors.grid} />
          <XAxis type="number" dataKey="x" name="Deviation" unit=" ppb" tick={AXIS} tickLine={false} label={{ value: 'Observed − baseline (ppb)', position: 'insideBottom', offset: -10, style: AXIS }} />
          <YAxis type="number" dataKey="y" name="Anomaly percentile" tick={AXIS} tickLine={false} width={44} label={{ value: 'percentile', angle: -90, position: 'insideLeft', style: AXIS }} />
          <ZAxis range={[28, 28]} />
          <Tooltip {...tooltipStyle} formatter={(v: number, n: string) => [n === 'Deviation' ? `${v} ppb` : `p${v}`, n]} />
          <Legend wrapperStyle={{ fontSize: 11 }} verticalAlign="top" />
          <ReferenceLine x={0} stroke={chartColors.slate} strokeDasharray="3 3" />
          {threshold != null && <ReferenceLine y={threshold} stroke="#f97316" strokeDasharray="4 4" label={{ value: `flag ≤ p${threshold}`, position: 'insideTopRight', style: { fontSize: 10, fill: '#c2410c' } }} />}
          <Scatter name="Scored observation" data={normal} fill={chartColors.slate} fillOpacity={0.55} />
          <Scatter name="Reported finding" data={flagged} fill="#f97316" />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Enhancement of each reported finding above its seasonal baseline (observed − baseline), plotted from zero. */
export function FindingBars({ findings }: { findings: Finding[] }) {
  const data = findings
    .filter((f) => f.observed_value != null && f.baseline_value != null)
    .map((f) => ({ finding: f.finding_ref, delta: +(f.observed_value! - f.baseline_value!).toFixed(1), observed: f.observed_value!, baseline: f.baseline_value! }))
  if (!data.length) return <Empty text="No finding has both an observed value and a baseline." />
  return (
    <div className="h-[220px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
          <CartesianGrid stroke={chartColors.grid} vertical={false} />
          <XAxis dataKey="finding" tick={AXIS} tickLine={false} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} label={{ value: 'ppb', angle: -90, position: 'insideLeft', style: AXIS }} />
          <ReferenceLine y={0} stroke={chartColors.slate} />
          <Tooltip
            {...tooltipStyle}
            formatter={(v: number, _n: string, item: { payload?: { observed: number; baseline: number } }) => [
              `${v > 0 ? '+' : ''}${v} ppb (observed ${item.payload?.observed.toFixed(1)} vs baseline ${item.payload?.baseline.toFixed(1)})`,
              'Above seasonal baseline',
            ]}
          />
          <Bar dataKey="delta" name="Above seasonal baseline" fill={chartColors.teal} radius={[3, 3, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Retrieval uncertainty distribution parsed from each observation's stored QA string. */
export function UncertaintyHistogram({ observations }: { observations: EvidenceObservation[] }) {
  const { data, n, good } = useMemo(() => {
    const vals: number[] = []
    let good = 0
    for (const o of observations) {
      const m = /uncertainty\s+([\d.]+)/i.exec(o.data_quality ?? '')
      if (m) vals.push(Number(m[1]))
      if (/QA flag good/i.test(o.data_quality ?? '')) good += 1
    }
    const bins = new Map<number, number>()
    for (const v of vals) {
      const b = Math.floor(v)
      bins.set(b, (bins.get(b) ?? 0) + 1)
    }
    const data = [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([b, c]) => ({ bin: `${b}–${b + 1}`, count: c }))
    return { data, n: vals.length, good }
  }, [observations])
  if (!n) return <Empty text="No per-observation uncertainty is stored." />
  return (
    <div>
      <div className="mb-1 flex gap-4 text-[12px] text-muted">
        <span><b className="text-ink">{good}</b>/{observations.length} with QA flag “good”</span>
        <span><b className="text-ink">{n}</b> with a stored uncertainty</span>
      </div>
      <div className="h-[170px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 6, right: 12, bottom: 4, left: 0 }}>
            <CartesianGrid stroke={chartColors.grid} vertical={false} />
            <XAxis dataKey="bin" tick={AXIS} tickLine={false} label={{ value: 'retrieval uncertainty (ppb)', position: 'insideBottom', offset: -2, style: AXIS }} height={34} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={32} allowDecimals={false} />
            <Tooltip {...tooltipStyle} formatter={(v: number) => [`${v} observations`, 'Count']} />
            <Bar dataKey="count" fill={chartColors.forest} radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

/** Evidence-source availability for the selection, grouped by status. */
export function SourceAvailability({
  sources,
}: {
  sources: { code: string; name: string; category?: string; provider?: string; status?: string | null }[]
}) {
  const groups = useMemo(() => {
    const g = new Map<string, typeof sources>()
    for (const s of sources) {
      const k = s.status ?? 'unavailable'
      g.set(k, [...(g.get(k) ?? []), s])
    }
    return [...g.entries()].sort((a, b) => (a[0] === 'available' ? -1 : b[0] === 'available' ? 1 : a[0].localeCompare(b[0])))
  }, [sources])
  const tone = (k: string) =>
    k === 'available' ? 'bg-emerald-500' : k === 'limited' || k === 'partial' ? 'bg-amber-500' : 'bg-slate-300'
  if (!sources.length) return <Empty text="No source availability record is stored." />
  return (
    <div className="space-y-2.5">
      <div className="flex h-2.5 overflow-hidden rounded-full bg-mist" aria-hidden>
        {groups.map(([k, xs]) => (
          <div key={k} className={tone(k)} style={{ width: `${(xs.length / sources.length) * 100}%` }} />
        ))}
      </div>
      {groups.map(([k, xs]) => (
        <div key={k}>
          <div className="mb-1 flex items-center gap-1.5 text-[11.5px] font-semibold capitalize text-ink">
            <span className={`h-2 w-2 rounded-full ${tone(k)}`} />
            {k.replace('_', ' ')} · {xs.length}
          </div>
          <div className="flex flex-wrap gap-1">
            {xs.map((s) => (
              <span key={s.code} className="rounded-md border border-line/70 bg-white px-1.5 py-0.5 text-[11px] text-ink/80" title={`${s.category ?? ''} · ${s.provider ?? ''}`}>
                {s.name}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
