import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useApi, type Overview, type OverviewCard } from '../api'
import { useMeta } from '../components/Shell'
import {
  Card,
  CardHead,
  Delta,
  ErrorState,
  Loading,
  PageHeader,
  StatusBadge,
  chartColors,
  tooltipStyle,
} from '../components/ui'
import { fmtCompact, fmtInt, fmtPct, periodShort } from '../format'

type Metric = 'png' | 'cng' | 'inch_km'
const METRICS: { key: Metric; label: string }[] = [
  { key: 'png', label: 'PNG connections' },
  { key: 'cng', label: 'CNG stations' },
  { key: 'inch_km', label: 'Inch-km' },
]

function Kpi({ card }: { card: OverviewCard }) {
  const compact = fmtCompact(card.value)
  const pct = card.prorata_target && card.prorata_target > 0 ? (card.value / card.prorata_target) * 100 : null
  const attained = pct !== null && pct >= 100
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <span className="eyebrow">{card.label}</span>
        <span className="chip border-line bg-paper text-muted">{card.unit}</span>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span className="text-[32px] font-semibold leading-none tracking-[-0.02em] text-ink">{compact.value}</span>
        <span className="text-[12px] text-muted">{compact.unit || card.unit}</span>
      </div>
      <div className="mt-1.5 font-mono text-[10.5px] text-muted">{fmtInt(card.value)} exact</div>
      <div className="mt-3.5 flex flex-wrap gap-x-4 gap-y-1">
        <Delta value={card.mom} label="MoM" />
        <Delta value={card.yoy} label="YoY" />
      </div>
      <div className="mt-4 border-t border-line pt-3">
        <div className="flex items-baseline justify-between text-[11px]">
          <span className="text-muted">FY pro-rata target</span>
          <span className="tabular-nums font-medium text-ink">{fmtInt(card.prorata_target)}</span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-paper">
          <div
            className={`h-full rounded-full ${attained ? 'bg-forest-600' : 'bg-amber-500'}`}
            style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }}
          />
        </div>
        <div className={`mt-1.5 text-[11px] ${attained ? 'text-forest-700' : 'text-amber-700'}`}>
          {pct === null ? 'Target unavailable' : `${fmtPct(pct)} of pro-rata target`}
        </div>
      </div>
    </Card>
  )
}

function NationalTrend({ data }: { data: Overview['series'] }) {
  const [metric, setMetric] = useState<Metric>('png')
  const [mode, setMode] = useState<'cumulative' | 'monthly'>('cumulative')
  const rows = useMemo(
    () =>
      data.map((d, i) => ({
        period: d.period,
        label: periodShort(d.period),
        value: mode === 'cumulative' ? d[metric] : i === 0 ? null : d[metric] - data[i - 1][metric],
      })),
    [data, metric, mode],
  )
  const latest = rows[rows.length - 1]?.value
  const label = METRICS.find((m) => m.key === metric)?.label ?? ''
  const isInt = metric !== 'png'

  return (
    <Card className="flex flex-col">
      <CardHead
        title="Reported national growth"
        hint={`${label} · ${mode === 'cumulative' ? 'cumulative total as printed' : 'month-on-month additions between reports'}`}
        right={
          <div className="flex flex-col items-end gap-2">
            <div className="flex rounded-md border border-line p-0.5">
              {METRICS.map((m) => (
                <button
                  key={m.key}
                  onClick={() => setMetric(m.key)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    metric === m.key ? 'bg-forest-700 text-white' : 'text-muted hover:bg-paper'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="flex rounded-md border border-line p-0.5">
              {(['cumulative', 'monthly'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  className={`rounded px-2 py-1 text-[11px] font-medium capitalize transition-colors ${
                    mode === m ? 'bg-forest-50 text-forest-800' : 'text-muted hover:bg-paper'
                  }`}
                >
                  {m === 'monthly' ? 'Monthly additions' : 'Cumulative'}
                </button>
              ))}
            </div>
          </div>
        }
      />
      <div className="px-2 pb-2 pt-5">
        <div className="px-3 pb-2 text-[11px] text-muted">
          Latest {mode === 'cumulative' ? 'total' : 'addition'}:{' '}
          <span className="font-medium text-ink">{isInt ? fmtInt(latest) : fmtInt(latest)}</span>{' '}
          {mode === 'monthly' && metric === 'png' ? 'connections' : metric === 'cng' ? (mode === 'monthly' ? 'stations' : 'stations') : metric === 'inch_km' ? 'inch-km' : 'connections'}
        </div>
        <ResponsiveContainer width="100%" height={286}>
          <AreaChart data={rows} margin={{ top: 4, right: 18, left: 4, bottom: 0 }}>
            <defs>
              <linearGradient id="nationalFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={chartColors.forest} stopOpacity={0.32} />
                <stop offset="100%" stopColor={chartColors.forest} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={chartColors.grid} vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} interval={3} tick={{ fontSize: 10.5 }} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={58}
              tick={{ fontSize: 10.5 }}
              tickFormatter={(v: number) => {
                const c = fmtCompact(v)
                return c.unit ? `${c.value} ${c.unit === 'crore' ? 'Cr' : 'L'}` : c.value
              }}
            />
            <Tooltip
              {...tooltipStyle}
              formatter={(v: number | string) => [fmtInt(Number(v)), label]}
              labelFormatter={(l: string) => String(l)}
            />
            <Area
              type="monotone"
              dataKey="value"
              stroke={chartColors.forest}
              strokeWidth={2}
              fill="url(#nationalFill)"
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, fill: '#fff' }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="border-t border-line px-5 py-3 text-[11px] leading-relaxed text-muted">
        Monthly additions are computed as the difference between consecutive cumulative totals published by PNGRB.
        They include revisions at GA level and are not seasonally adjusted.
      </div>
    </Card>
  )
}

function NgplPanel({ ngpl }: { ngpl: Overview['ngpl'] }) {
  const rows = [
    { label: 'Operational', value: ngpl.operational_km, note: 'register + tie-in + dedicated' },
    { label: 'Tie-in pipelines', value: ngpl.tiein_km, note: 'register category' },
    { label: 'Dedicated pipelines', value: ngpl.dedicated_km, note: 'register category' },
    { label: 'Under construction', value: ngpl.uc_total_km, note: 'all reported sections' },
  ]
  return (
    <Card className="flex flex-col border-forest-100 bg-gradient-to-br from-forest-50 to-teal-50 text-ink">
      <div className="border-b border-forest-200 px-5 py-4">
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">NGPL register · as on June 2026</div>
        <h2 className="mt-1 text-[13.5px] font-semibold text-ink">National gas pipeline ledger</h2>
      </div>
      <div className="px-5 pb-5 pt-4">
        <div className="flex items-baseline gap-2">
          <span className="text-[38px] font-semibold leading-none tracking-[-0.02em]">{fmtInt(ngpl.authorised_km)}</span>
          <span className="text-[13px] text-muted">km authorised</span>
        </div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
          Register common-carrier {fmtInt(ngpl.register_authorised_km)} km + tie-in {fmtInt(ngpl.tiein_km)} km + dedicated{' '}
          {fmtInt(ngpl.dedicated_km)} km.
        </p>
        <div className="mt-4 space-y-2">
          {rows.map((r) => (
            <div key={r.label} className="flex items-baseline justify-between gap-3 border-b border-forest-200 pb-2 last:border-0">
              <div>
                <div className="text-[12px] text-ink">{r.label}</div>
                <div className="text-[10px] text-muted">{r.note}</div>
              </div>
              <div className="font-mono text-[12.5px] tabular-nums text-ink">{fmtInt(r.value)} km</div>
            </div>
          ))}
        </div>
        <Link
          to="/data#ngpl-gap"
          className="mt-4 flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-left no-underline transition-colors hover:bg-amber-500/15"
        >
          <span className="mt-0.5 font-mono text-[16px] leading-none text-amber-300">Δ</span>
          <span>
            <span className="block text-[12px] font-medium text-amber-100">
              {fmtInt(ngpl.gap_km)} km cross-document difference
            </span>
            <span className="mt-0.5 block text-[10.5px] leading-relaxed text-amber-100/70">
              Register header {fmtInt(ngpl.authorised_km)} km vs June 2026 Network report {fmtInt(ngpl.network_total_km)} km.
              Preserved, not reconciled away.
            </span>
          </span>
        </Link>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to="/ngpl"
            className="inline-flex h-8 items-center rounded-md border border-forest-200 px-3 text-[11.5px] font-medium text-forest-700 no-underline hover:bg-white/70"
          >
            Open register →
          </Link>
          <Link
            to="/gis"
            className="inline-flex h-8 items-center rounded-md border border-forest-200 px-3 text-[11.5px] font-medium text-forest-700 no-underline hover:bg-white/70"
          >
            View in GIS
          </Link>
        </div>
      </div>
    </Card>
  )
}

function StateLeaders({ states }: { states: Overview['top_states'] }) {
  const [metric, setMetric] = useState<Metric>('png')
  const data = useMemo(
    () => [...states].sort((a, b) => b[metric] - a[metric]).slice(0, 8),
    [states, metric],
  )
  const label = METRICS.find((m) => m.key === metric)?.label ?? ''
  return (
    <Card>
      <CardHead
        title="State leaders"
        hint="Primary-state attribution for multi-state GAs"
        right={
          <div className="flex rounded-md border border-line p-0.5">
            {METRICS.map((m) => (
              <button
                key={m.key}
                onClick={() => setMetric(m.key)}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  metric === m.key ? 'bg-forest-700 text-white' : 'text-muted hover:bg-paper'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        }
      />
      <div className="px-2 pb-2 pt-4">
        <ResponsiveContainer width="100%" height={292}>
          <BarChart data={data} layout="vertical" margin={{ top: 0, right: 22, left: 6, bottom: 0 }}>
            <CartesianGrid stroke={chartColors.grid} horizontal={false} />
            <XAxis
              type="number"
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 10.5 }}
              tickFormatter={(v: number) => fmtCompact(v).value + (fmtCompact(v).unit ? ' ' + fmtCompact(v).unit[0].toUpperCase() : '')}
            />
            <YAxis type="category" dataKey="state" width={132} tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
            <Tooltip
              {...tooltipStyle}
              formatter={(v: number | string) => [fmtInt(Number(v)), label]}
              cursor={{ fill: 'rgba(36,89,232,0.04)' }}
            />
            <Bar dataKey={metric} fill={chartColors.forest} radius={[0, 4, 4, 0]} barSize={16}>
              {data.map((d) => (
                <Cell key={d.state} fill={d.state === data[0].state ? chartColors.deep : chartColors.forest} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="border-t border-line px-5 py-3">
        <Link to="/gis" className="text-[11.5px] font-medium text-forest-700">
          Explore all 36 states and union territories →
        </Link>
      </div>
    </Card>
  )
}

function TargetPanel({ cards }: { cards: OverviewCard[] }) {
  return (
    <Card>
      <CardHead title="Delivery against FY pro-rata targets" hint="Targets as printed in the latest PNGRB report" />
      <div className="space-y-4 p-5">
        {cards
          .filter((c) => c.metric !== 'cgd_ga_count')
          .map((c) => {
            const pct = c.prorata_target && c.prorata_target > 0 ? (c.value / c.prorata_target) * 100 : null
            const good = pct !== null && pct >= 100
            return (
              <div key={c.metric}>
                <div className="flex items-baseline justify-between gap-3 text-[11.5px]">
                  <span className="text-ink">{c.label}</span>
                  <span className={`font-medium tabular-nums ${good ? 'text-forest-700' : 'text-amber-700'}`}>
                    {fmtPct(pct)}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-paper">
                  <div
                    className={`h-full rounded-full ${good ? 'bg-forest-600' : 'bg-amber-500'}`}
                    style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }}
                  />
                </div>
                <div className="mt-1 text-[10.5px] text-muted">
                  {fmtInt(c.value)} achieved · {fmtInt(c.prorata_target)} pro-rata target
                </div>
              </div>
            )
          })}
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-700">
          PNG and inch-km attainment is measured against the pro-rata share of the financial-year target, not the full
          year target. CNG stations are ahead of the pro-rata trajectory.
        </div>
      </div>
    </Card>
  )
}

export default function OverviewPage() {
  const meta = useMeta()
  const { data, loading, error, reload } = useApi<Overview>('/overview')

  if (loading) return <Loading />
  if (error || !data) return <ErrorState message={error ?? 'No data returned'} onRetry={reload} />

  const docs = meta.documents
  const latestCgd = docs
    .filter((d) => d.doc_type === 'cgd_monthly')
    .sort((a, b) => (b.period ?? '').localeCompare(a.period ?? ''))[0]
  const ngplDoc = docs.find((d) => d.doc_type === 'ngpl_monthly')
  const networkDoc = docs.find((d) => d.doc_type === 'ngpl_network')
  const validation = data.validation.counts
  const disc = validation.find((v) => v.status === 'discrepancy')?.n ?? 0
  const match = validation.find((v) => v.status === 'match')?.n ?? 0

  return (
    <div>
      <PageHeader
        eyebrow={`National picture · ${data.latest_label}`}
        title="India's city gas and pipeline network"
        subtitle="Source-backed PNG, CNG, CGD and NGPL totals reproduced from PNGRB publications, with each figure linked to its report and page."
        actions={
          <>
            <span className="chip border-forest-200 bg-forest-50 text-forest-700">{data.latest_label}</span>
            <Link to="/data" className="btn">
              Evidence base →
            </Link>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.cards.map((c) => (
          <Kpi key={c.metric} card={c} />
        ))}
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3 [&>*]:min-w-0">
        <div className="lg:col-span-2">
          <NationalTrend data={data.series} />
        </div>
        <NgplPanel ngpl={data.ngpl} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3 [&>*]:min-w-0">
        <div className="lg:col-span-2">
          <StateLeaders states={data.top_states} />
        </div>
        <TargetPanel cards={data.cards} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2">
          <CardHead
            title="Entity footprint"
            hint="Latest month · GAs are attributed to the entity named in the source row"
            right={<Link to="/cgd" className="text-[11.5px] font-medium text-forest-700">CGD Intelligence →</Link>}
          />
          <div className="overflow-x-auto scroll-thin">
            <table className="w-full min-w-[620px] border-collapse">
              <thead className="table-head">
                <tr>
                  <th className="th">Entity</th>
                  <th className="th num">GAs</th>
                  <th className="th num">PNG connections</th>
                  <th className="th num">CNG stations</th>
                  <th className="th">Share of PNG</th>
                </tr>
              </thead>
              <tbody>
                {data.entities.slice(0, 8).map((e) => (
                  <tr key={e.entity} className="border-b border-line/70 last:border-0">
                    <td className="td max-w-[260px] truncate text-[12.5px]">{e.entity}</td>
                    <td className="td num text-[12.5px]">{e.ga_count}</td>
                    <td className="td num text-[12.5px]">{fmtInt(e.png)}</td>
                    <td className="td num text-[12.5px]">{fmtInt(e.cng)}</td>
                    <td className="td">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-paper">
                          <div className="h-full rounded-full bg-forest-500" style={{ width: `${Math.min(100, e.share_pct)}%` }} />
                        </div>
                        <span className="text-[11px] tabular-nums text-muted">{fmtPct(e.share_pct)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-5 py-3 text-[11px] text-muted">
            Top 8 of {data.entities.length} reporting entities. Shares use national primary-state totals.
          </div>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHead title="Reconciliation health" hint="Automated checks run at database build time" />
            <div className="p-5">
              <div className="flex items-end gap-4">
                <div>
                  <div className="text-[28px] font-semibold leading-none text-ink">{disc}</div>
                  <div className="mt-1 text-[11px] text-amber-700">discrepancy notes</div>
                </div>
                <div>
                  <div className="text-[28px] font-semibold leading-none text-ink">{match}</div>
                  <div className="mt-1 text-[11px] text-forest-700">clean matches</div>
                </div>
              </div>
              <div className="mt-4 space-y-2">
                {data.validation.discrepancies.slice(0, 2).map((d) => (
                  <div key={d.check_id} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-amber-800">{d.label}</span>
                      <StatusBadge status={d.status} />
                    </div>
                    <div className="mt-1 text-[10.5px] text-amber-700">
                      {fmtInt(d.value_a)} vs {fmtInt(d.value_b)} {d.unit} · Δ {fmtInt(d.difference)}
                    </div>
                  </div>
                ))}
              </div>
              <Link to="/data" className="mt-4 inline-block text-[11.5px] font-medium text-forest-700">
                Inspect all validation results →
              </Link>
            </div>
          </Card>

          <Card>
            <CardHead title="Coverage & method" />
            <div className="p-5">
              <ul className="space-y-2.5 text-[11.5px] leading-relaxed text-muted">
                <li>
                  <span className="font-medium text-ink">30</span> monthly CGD progress reports, March 2024 – August
                  2026, yielding <span className="font-medium text-ink">{fmtInt(meta.counts.cgd_records)}</span>{' '}
                  GA-month records.
                </li>
                <li>
                  <span className="font-medium text-ink">{meta.counts.pipelines}</span> NGPL register rows and a
                  separate June 2026 network report for cross-document checks.
                </li>
                <li>Multi-state GAs are counted once nationally using primary-state attribution; state totals count every state touched.</li>
                <li>No underground pipeline geometry is represented anywhere in this platform.</li>
              </ul>
              <div className="mt-4 space-y-1.5 border-t border-line pt-3 text-[11px]">
                {latestCgd && (
                  <a href={latestCgd.url} target="_blank" rel="noreferrer" className="block text-forest-700">
                    Latest CGD report ↗
                  </a>
                )}
                {ngplDoc && (
                  <a href={ngplDoc.url} target="_blank" rel="noreferrer" className="block text-forest-700">
                    NGPL register (August 2026) ↗
                  </a>
                )}
                {networkDoc && (
                  <a href={networkDoc.url} target="_blank" rel="noreferrer" className="block text-forest-700">
                    NGPL network report (June 2026) ↗
                  </a>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>

      <div className="mt-5 rounded-xl border border-line bg-[#f3f6fa] px-5 py-4 text-[11px] leading-relaxed text-muted">
        <span className="font-medium text-ink">Reading note.</span> All figures are as published by PNGRB. Where the
        publisher's row sum and printed total differ, both are retained and the difference is shown in the Data
        Observatory. This platform does not estimate missing values, infer pipeline routes or make safety predictions.
      </div>
    </div>
  )
}
