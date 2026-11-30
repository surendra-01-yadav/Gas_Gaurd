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
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts'
import { useApi, type Analytics } from '../api'
import {
  Card,
  CardHead,
  ErrorState,
  InfoNote,
  Loading,
  PageHeader,
  chartColors,
  tooltipStyle,
} from '../components/ui'
import { fmtCompact, fmtDec, fmtInt, fmtPct, periodShort, sectionLabel, sectionTone } from '../format'

type Metric = 'png' | 'cng' | 'inch_km'
const METRICS: { key: Metric; label: string; added: 'png_added' | 'cng_added' | 'inch_added' }[] = [
  { key: 'png', label: 'PNG connections', added: 'png_added' },
  { key: 'cng', label: 'CNG stations', added: 'cng_added' },
  { key: 'inch_km', label: 'Inch-km', added: 'inch_added' },
]

type ScatterPoint = Analytics['ga_target_scatter'][number]

function ScatterTip({ active, payload }: { active?: boolean; payload?: { payload: ScatterPoint }[] }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return (
    <div className="rounded-lg border border-line bg-white px-3 py-2 text-[11px] shadow-lg">
      <div className="font-medium text-ink">
        {p.name} <span className="font-mono text-[10px] text-muted">{p.ga_id}</span>
      </div>
      <div className="mt-0.5 text-muted">{p.entity}</div>
      <div className="mt-0.5 text-muted">{p.state}</div>
      <div className="mt-1.5 space-y-0.5 tabular-nums">
        <div className="flex justify-between gap-4">
          <span className="text-muted">Pro-rata target</span>
          <span className="text-ink">{fmtInt(p.target)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted">Achieved</span>
          <span className="text-ink">{fmtInt(p.achieved)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted">Attainment</span>
          <span className={p.pct >= 100 ? 'font-medium text-forest-700' : 'font-medium text-amber-700'}>
            {fmtPct(p.pct)}
          </span>
        </div>
      </div>
    </div>
  )
}

export default function AnalyticsPage() {
  const { data, loading, error, reload } = useApi<Analytics>('/analytics')
  const [metric, setMetric] = useState<Metric>('png')
  const [mode, setMode] = useState<'cumulative' | 'monthly'>('cumulative')

  const trend = useMemo(() => {
    if (!data) return []
    return data.series.map((s, i) => ({
      label: periodShort(s.period),
      period: s.period,
      value:
        mode === 'cumulative'
          ? s[metric]
          : i === 0
            ? null
            : s[metric] - data.series[i - 1][metric],
    }))
  }, [data, metric, mode])

  const growth = useMemo(() => {
    if (!data) return []
    return [...data.state_growth]
      .map((s) => ({ ...s, added: s.png - s.png_prior }))
      .filter((s) => s.png_prior > 0)
      .sort((a, b) => b.added - a.added)
      .slice(0, 10)
  }, [data])

  const scatter = useMemo(() => {
    if (!data) return { points: [] as ScatterPoint[], min: 1, max: 10 }
    const points = data.ga_target_scatter.filter((p) => p.target > 0 && p.achieved > 0)
    if (points.length === 0) return { points, min: 1, max: 10 }
    const values = points.flatMap((p) => [p.target, p.achieved])
    const min = Math.max(1, Math.floor(Math.min(...values) * 0.7))
    const max = Math.max(min + 1, Math.ceil(Math.max(...values) * 1.15))
    return { points, min, max }
  }, [data])

  if (loading) return <Loading />
  if (error || !data) return <ErrorState message={error ?? 'Analytics unavailable'} onRetry={reload} />

  const series = data.series
  const latest = series[series.length - 1]
  const priorYear = series.length > 12 ? series[series.length - 13] : null
  const pipeTotal = data.ngpl_sections.reduce((s, x) => s + x.pipelines, 0)
  const metricDef = METRICS.find((m) => m.key === metric) ?? METRICS[0]
  const snapshot = [
    {
      label: 'PNG connections',
      value: latest.png,
      added: latest.png_added,
      yoy: priorYear && priorYear.png ? ((latest.png / priorYear.png - 1) * 100) : null,
      link: '/cgd',
    },
    {
      label: 'CNG stations',
      value: latest.cng,
      added: latest.cng_added,
      yoy: priorYear && priorYear.cng ? ((latest.cng / priorYear.cng - 1) * 100) : null,
      link: '/cgd',
    },
    {
      label: 'CGD steel pipeline',
      value: latest.inch_km,
      added: latest.inch_added,
      yoy: priorYear && priorYear.inch_km ? ((latest.inch_km / priorYear.inch_km - 1) * 100) : null,
      link: '/gis',
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow={`Infrastructure analytics · ${data.period_label}`}
        title="Growth, delivery and utilisation"
        subtitle="Descriptive analytics on 30 months of CGD reporting and the August 2026 NGPL register. No modelled or imputed values."
        actions={
          <>
            <Link to="/ml" className="btn">
              ML research lab
            </Link>
            <Link to="/data" className="btn btn-primary">
              Data provenance
            </Link>
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHead
            title="National growth series"
            hint={`${metricDef.label} · ${mode === 'cumulative' ? 'cumulative total as printed' : 'monthly additions between reports'}`}
            right={
              <div className="flex flex-col items-end gap-2">
                <div className="flex rounded-md border border-line p-0.5">
                  {METRICS.map((m) => (
                    <button
                      key={m.key}
                      onClick={() => setMetric(m.key)}
                      className={`rounded px-2 py-1 text-[11px] font-medium ${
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
                      className={`rounded px-2 py-1 text-[11px] font-medium capitalize ${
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
            <ResponsiveContainer width="100%" height={315}>
              <AreaChart data={trend} margin={{ top: 4, right: 18, left: 4, bottom: 0 }}>
                <defs>
                  <linearGradient id="analyticsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={chartColors.forest} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={chartColors.forest} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={chartColors.grid} vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} interval={3} tick={{ fontSize: 10.5 }} />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={62}
                  tick={{ fontSize: 10.5 }}
                  tickFormatter={(v: number) => {
                    const c = fmtCompact(v)
                    return c.unit ? `${c.value}${c.unit === 'crore' ? 'Cr' : 'L'}` : c.value
                  }}
                />
                <Tooltip
                  {...tooltipStyle}
                  formatter={(v: number | string) => [fmtInt(Number(v)), metricDef.label]}
                  labelFormatter={(l: string) => String(l)}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke={chartColors.forest}
                  strokeWidth={2}
                  fill="url(#analyticsFill)"
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, fill: '#fff' }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="border-t border-line px-5 py-3 text-[11px] text-muted">
            Month-on-month additions are differences between consecutive published cumulative totals. Revisions at GA
            level are included in the difference. Fractional additions reflect rounding in the source.
          </div>
        </Card>

        <Card>
          <CardHead title="Latest national snapshot" hint={latest.period_label} />
          <div className="divide-y divide-line">
            {snapshot.map((s) => (
              <div key={s.label} className="px-5 py-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-muted">{s.label}</span>
                  <Link to={s.link} className="text-[10.5px] font-medium text-forest-700">
                    open →
                  </Link>
                </div>
                <div className="mt-1 text-[23px] font-semibold leading-none tabular-nums text-ink">{fmtInt(s.value)}</div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-muted">
                  <span>
                    latest addition{' '}
                    <span className="font-medium text-ink">{fmtInt(s.added)}</span>
                  </span>
                  <span>
                    YoY{' '}
                    <span className={`font-medium ${s.yoy !== null && s.yoy >= 0 ? 'text-forest-700' : 'text-critical'}`}>
                      {fmtPct(s.yoy)}
                    </span>
                  </span>
                </div>
              </div>
            ))}
            <div className="px-5 py-3 text-[11px] text-muted">
              <div className="flex justify-between">
                <span>Geographical areas</span>
                <span className="font-medium text-ink">{fmtInt(latest.ga_count)}</span>
              </div>
              <div className="mt-1 flex justify-between">
                <span>Reporting months</span>
                <span className="font-medium text-ink">{series.length}</span>
              </div>
            </div>
          </div>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHead
            title="Largest state-level PNG additions"
            hint="Change in cumulative connections vs the same month one year earlier"
            right={<Link to="/gis" className="text-[11.5px] font-medium text-forest-700">Open GIS →</Link>}
          />
          <div className="px-2 pb-2 pt-4">
            <ResponsiveContainer width="100%" height={330}>
              <BarChart data={growth} layout="vertical" margin={{ top: 0, right: 26, left: 4, bottom: 0 }}>
                <CartesianGrid stroke={chartColors.grid} horizontal={false} />
                <XAxis
                  type="number"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 10.5 }}
                  tickFormatter={(v: number) => fmtCompact(v).value + (fmtCompact(v).unit ? fmtCompact(v).unit[0].toUpperCase() : '')}
                />
                <YAxis type="category" dataKey="state" width={128} tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
                <Tooltip
                  {...tooltipStyle}
                  formatter={(v: number | string) => [fmtInt(Number(v)) + ' added', 'PNG connections']}
                  cursor={{ fill: 'rgba(36,89,232,0.04)' }}
                />
                <Bar dataKey="added" fill={chartColors.teal} radius={[0, 4, 4, 0]} barSize={15} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="border-t border-line px-5 py-3 text-[11px] text-muted">
            States are ranked by absolute additions, not percentage growth, so small bases do not dominate.
          </div>
        </Card>

        <Card>
          <CardHead title="Entity delivery" hint="Latest month · pro-rata attainment on PNG connections" />
          <div className="max-h-[382px] overflow-auto scroll-thin">
            <table className="w-full min-w-[600px] border-collapse">
              <thead className="table-head sticky top-0 z-10">
                <tr>
                  <th className="th">Entity</th>
                  <th className="th num">GAs</th>
                  <th className="th num">PNG</th>
                  <th className="th">PNG target</th>
                  <th className="th num">CNG</th>
                  <th className="th num">inch-km</th>
                </tr>
              </thead>
              <tbody>
                {[...data.entities]
                  .sort((a, b) => b.png - a.png)
                  .map((e) => (
                    <tr key={e.entity} className="border-b border-line/70 last:border-0">
                      <td className="td max-w-[220px] truncate text-[12px]">{e.entity}</td>
                      <td className="td num text-[12px]">{e.ga_count}</td>
                      <td className="td num text-[12px]">{fmtInt(e.png)}</td>
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-paper">
                            <div
                              className={`h-full rounded-full ${e.png_pct !== null && e.png_pct >= 100 ? 'bg-forest-600' : 'bg-amber-500'}`}
                              style={{ width: `${Math.min(100, e.png_pct ?? 0)}%` }}
                            />
                          </div>
                          <span className="text-[10.5px] tabular-nums text-muted">{fmtPct(e.png_pct)}</span>
                        </div>
                      </td>
                      <td className="td num text-[12px]">{fmtInt(e.cng)}</td>
                      <td className="td num text-[12px]">{fmtInt(e.inch_km)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-5 py-3 text-[11px] text-muted">
            {data.entities.length} reporting entities. Attainment compares cumulative achievement with the printed
            pro-rata target, aggregated by entity.
          </div>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHead
            title="GA delivery vs pro-rata target"
            hint={`${scatter.points.length} GAs with usable PNG targets · square-root scale`}
          />
          <div className="px-2 pb-2 pt-4">
            <ResponsiveContainer width="100%" height={360}>
              <ScatterChart margin={{ top: 8, right: 20, left: 4, bottom: 4 }}>
                <CartesianGrid stroke={chartColors.grid} />
                <XAxis
                  type="number"
                  dataKey="target"
                  scale="sqrt"
                  domain={[0, scatter.max]}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v: number) => fmtCompact(v).value + (fmtCompact(v).unit ? fmtCompact(v).unit[0].toUpperCase() : '')}
                  label={{ value: 'Pro-rata PNG target', position: 'insideBottom', offset: -2, fontSize: 10, fill: '#6b7890' }}
                />
                <YAxis
                  type="number"
                  dataKey="achieved"
                  scale="sqrt"
                  domain={[0, scatter.max]}
                  tickLine={false}
                  axisLine={false}
                  width={58}
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v: number) => fmtCompact(v).value + (fmtCompact(v).unit ? fmtCompact(v).unit[0].toUpperCase() : '')}
                  label={{ value: 'Achieved', angle: -90, position: 'insideLeft', fontSize: 10, fill: '#6b7890' }}
                />
                <ZAxis type="number" dataKey="achieved" range={[24, 160]} />
                <Tooltip content={<ScatterTip />} cursor={{ strokeDasharray: '3 3' }} />
                <Scatter data={scatter.points} fillOpacity={0.7}>
                  {scatter.points.map((p) => (
                    <Cell key={p.ga_id} fill={p.pct >= 100 ? chartColors.forest : chartColors.amber} />
                  ))}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-wrap gap-4 border-t border-line px-5 py-3 text-[10.5px] text-muted">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-forest-600" /> At or above pro-rata target
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500" /> Below pro-rata target
            </span>
            <span>Point area is proportional to achieved connections.</span>
          </div>
        </Card>

        <Card>
          <CardHead
            title="NGPL capacity utilisation"
            hint="Monthly gas supplied as a share of authorised capacity"
            right={<Link to="/ngpl" className="text-[11.5px] font-medium text-forest-700">Open register →</Link>}
          />
          <div className="max-h-[430px] overflow-auto scroll-thin">
            <table className="w-full min-w-[520px] border-collapse">
              <thead className="table-head sticky top-0 z-10">
                <tr>
                  <th className="th">Pipeline</th>
                  <th className="th">Section</th>
                  <th className="th num">Capacity</th>
                  <th className="th num">Supplied</th>
                  <th className="th">Utilisation</th>
                </tr>
              </thead>
              <tbody>
                {[...data.ngpl_utilisation]
                  .sort((a, b) => b.utilisation - a.utilisation)
                  .map((p) => (
                    <tr key={`${p.section}-${p.sno}`} className="border-b border-line/70 last:border-0">
                      <td className="td max-w-[190px] truncate text-[11.5px]" title={p.name}>
                        {p.name}
                      </td>
                      <td className="td">
                        <span className={`chip ${sectionTone(p.section)}`}>{sectionLabel(p.section)}</span>
                      </td>
                      <td className="td num text-[11px]">{fmtDec(p.capacity, 2)}</td>
                      <td className="td num text-[11px]">{fmtDec(p.supplied, 2)}</td>
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-paper">
                            <div
                              className={`h-full rounded-full ${p.utilisation >= 70 ? 'bg-forest-600' : p.utilisation >= 35 ? 'bg-teal-500' : 'bg-amber-500'}`}
                              style={{ width: `${Math.min(100, p.utilisation)}%` }}
                            />
                          </div>
                          <span className="text-[10.5px] tabular-nums text-muted">{fmtPct(p.utilisation)}</span>
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-5 py-3 text-[11px] text-muted">
            Capacity and supplied gas are MMSCMD. Utilisation is displayed only where both values are published;{' '}
            {pipeTotal - data.ngpl_utilisation.length} of {pipeTotal} pipelines lack a usable utilisation figure.
          </div>
        </Card>
      </div>

      <div className="mt-5">
        <div className="mb-3 flex items-end justify-between gap-4">
          <div>
            <div className="eyebrow mb-1">NGPL section breakdown</div>
            <h2 className="text-[15px] font-semibold text-ink">Register rows by commissioning status</h2>
          </div>
          <Link to="/data#ngpl-gap" className="text-[11.5px] font-medium text-forest-700">
            Cross-document check →
          </Link>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {data.ngpl_sections.map((s) => (
            <Card key={s.section} className="p-5">
              <span className={`chip ${sectionTone(s.section)}`}>{sectionLabel(s.section)}</span>
              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="text-[27px] font-semibold leading-none tabular-nums text-ink">{s.pipelines}</span>
                <span className="text-[11px] text-muted">pipelines</span>
              </div>
              <div className="mt-4 space-y-1.5 text-[11.5px]">
                <div className="flex justify-between">
                  <span className="text-muted">Authorised</span>
                  <span className="tabular-nums text-ink">{fmtInt(s.authorised_km)} km</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Operating</span>
                  <span className="tabular-nums text-ink">{fmtInt(s.operating_km)} km</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Under construction</span>
                  <span className="tabular-nums text-ink">{fmtInt(s.under_construction_km)} km</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Authorised capacity</span>
                  <span className="tabular-nums text-ink">{fmtDec(s.authorised_capacity, 1)} MMSCMD</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Monthly supplied</span>
                  <span className="tabular-nums text-ink">{fmtDec(s.monthly_supplied, 1)} MMSCMD</span>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </div>

      <div className="mt-5">
        <InfoNote>
          <span className="font-medium text-ink">Interpretation.</span> These are descriptive statistics computed from
          published cumulative totals. They do not model demand, infer missing months, or assess pipeline integrity.
          State figures use primary-state attribution for national totals; the GIS Explorer counts every state touched.
        </InfoNote>
      </div>
    </div>
  )
}
