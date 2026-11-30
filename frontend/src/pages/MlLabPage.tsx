import { Link } from 'react-router-dom'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useApi, type MlTrend } from '../api'
import {
  Card,
  CardHead,
  ErrorState,
  InfoNote,
  Loading,
  PageHeader,
  chartColors,
} from '../components/ui'
import { fmtInt, fmtPct, periodShort } from '../format'

type ChartRow = {
  period: string
  label: string
  actual?: number
  predicted?: number
  lower?: number
  upper?: number
  base?: number
  band?: number
}

function TrendTip({ active, payload }: { active?: boolean; payload?: { payload: ChartRow }[] }) {
  if (!active || !payload?.length) return null
  const r = payload[0].payload
  return (
    <div className="rounded-lg border border-line bg-white px-3 py-2 text-[11px] shadow-lg">
      <div className="font-medium text-ink">{periodShort(r.period)}</div>
      <div className="mt-1.5 space-y-0.5 tabular-nums">
        {r.actual !== undefined && (
          <div className="flex justify-between gap-5">
            <span className="text-muted">Reported additions</span>
            <span className="font-medium text-ink">{fmtInt(r.actual)}</span>
          </div>
        )}
        {r.predicted !== undefined && (
          <div className="flex justify-between gap-5">
            <span className="text-muted">Baseline prediction</span>
            <span className="font-medium text-amber-700">{fmtInt(r.predicted)}</span>
          </div>
        )}
        {r.lower !== undefined && r.upper !== undefined && (
          <div className="flex justify-between gap-5">
            <span className="text-muted">80% interval</span>
            <span className="text-ink">
              {fmtInt(r.lower)} – {fmtInt(r.upper)}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}

export default function MlLabPage() {
  const { data, loading, error, reload } = useApi<MlTrend>('/ml/trend')

  if (loading) return <Loading label="Loading experimental baseline…" />
  if (error || !data) return <ErrorState message={error ?? 'Model output unavailable'} onRetry={reload} />

  if (!data.available) {
    return (
      <div>
        <PageHeader
          eyebrow="ML research lab"
          title="Infrastructure trend baseline"
          subtitle="Descriptive trend baseline over genuine monthly history; not a leak or accident predictor."
          actions={
            <Link to="/data" className="btn btn-primary">
              Evidence base
            </Link>
          }
        />
        <Card className="p-8">
          <div className="eyebrow mb-2">Unavailable</div>
          <h2 className="text-[17px] font-semibold text-ink">The baseline could not be fitted</h2>
          <p className="mt-2 max-w-xl text-[12.5px] leading-relaxed text-muted">
            {data.reason ?? 'Insufficient genuine monthly history is present in the database.'}
          </p>
        </Card>
      </div>
    )
  }

  const bt = data.backtest
  const lastTraining = data.training_series[data.training_series.length - 1]
  const rows: ChartRow[] = [
    ...data.training_series.map((t) => ({
      period: t.period,
      label: periodShort(t.period),
      actual: t.added,
    })),
    ...data.forecast.map((f) => ({
      period: f.period,
      label: periodShort(f.period),
      predicted: f.predicted_added,
      lower: f.lower_80,
      upper: f.upper_80,
      base: f.lower_80,
      band: f.upper_80 - f.lower_80,
    })),
  ]

  const improvement = bt.naive_mae > 0 ? (1 - bt.mae / bt.naive_mae) * 100 : null

  return (
    <div>
      <PageHeader
        eyebrow="ML research lab · experimental"
        title="Monthly PNG additions baseline"
        subtitle={
          <>
            A straight-line trend fitted to genuine month-on-month changes in reported PNG domestic connections. It is
            a research baseline with a six-month holdout, not a safety, leak, accident or demand model.
          </>
        }
        actions={
          <>
            <span className="chip border-amber-200 bg-amber-50 text-amber-700">Experimental</span>
            <Link to="/data" className="btn">
              Evidence base
            </Link>
          </>
        }
      />

      <InfoNote tone="warn">
        <span className="font-semibold">Not a safety system.</span> {data.disclaimer} The PNGRB CGD reports used here
        contain no incident, leak, integrity or safety observations.
      </InfoNote>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Holdout MAE', value: fmtInt(bt.mae), note: 'connections per month', tone: 'text-ink' },
          { label: 'Holdout RMSE', value: fmtInt(bt.rmse), note: 'connections per month', tone: 'text-ink' },
          { label: 'Holdout MAPE', value: fmtPct(bt.mape_pct), note: `${bt.holdout_points} unseen months`, tone: 'text-ink' },
          {
            label: 'Vs naive baseline',
            value: bt.beats_naive ? 'Better' : 'Not better',
            note: `naive MAE ${fmtInt(bt.naive_mae)}`,
            tone: bt.beats_naive ? 'text-forest-700' : 'text-amber-700',
          },
        ].map((m) => (
          <Card key={m.label} className="p-5">
            <div className="eyebrow">{m.label}</div>
            <div className={`mt-2 text-[27px] font-semibold leading-none tabular-nums ${m.tone}`}>{m.value}</div>
            <div className="mt-1.5 text-[10.5px] text-muted">{m.note}</div>
          </Card>
        ))}
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2">
          <CardHead
            title="Reported additions and six-month baseline"
            hint="Actual monthly change in cumulative PNG connections; forecast starts after August 2026"
            right={<span className="chip border-amber-200 bg-amber-50 text-amber-700">80% interval</span>}
          />
          <div className="px-2 pb-2 pt-5">
            <ResponsiveContainer width="100%" height={340}>
              <ComposedChart data={rows} margin={{ top: 8, right: 18, left: 4, bottom: 0 }}>
                <CartesianGrid stroke={chartColors.grid} vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} interval={2} tick={{ fontSize: 10 }} />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={62}
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v: number) => fmtInt(v)}
                />
                <Tooltip content={<TrendTip />} cursor={{ stroke: '#e2e8f1', strokeWidth: 1 }} />
                <ReferenceLine
                  x={periodShort(lastTraining.period)}
                  stroke={chartColors.slate}
                  strokeDasharray="4 4"
                  label={{ value: 'forecast →', position: 'insideTopRight', fontSize: 10, fill: '#6b7890' }}
                />
                <Area dataKey="base" stackId="band" stroke="none" fill="transparent" isAnimationActive={false} />
                <Area
                  dataKey="band"
                  stackId="band"
                  stroke="none"
                  fill={chartColors.forest}
                  fillOpacity={0.16}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="actual"
                  stroke={chartColors.forest}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="predicted"
                  stroke={chartColors.amber}
                  strokeWidth={1.8}
                  strokeDasharray="5 4"
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-wrap gap-4 border-t border-line px-5 py-3 text-[10.5px] text-muted">
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-5 bg-forest-600" /> Reported monthly additions
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-5 border-t border-dashed border-amber-500" /> Baseline prediction
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-3 rounded-sm bg-forest-600/20" /> 80% interval
            </span>
          </div>
        </Card>

        <Card>
          <CardHead title="Model card" hint="Ordinary least squares on monthly additions" />
          <div className="divide-y divide-line text-[11.5px]">
            <div className="px-5 py-4">
              <div className="text-[10px] uppercase tracking-[0.1em] text-muted">Target</div>
              <div className="mt-1 leading-relaxed text-ink">{data.target}</div>
              <div className="mt-0.5 text-[10.5px] text-muted">{data.unit}</div>
            </div>
            <div className="px-5 py-4">
              <div className="flex justify-between py-0.5">
                <span className="text-muted">Slope</span>
                <span className="tabular-nums text-ink">≈ {fmtInt(bt.slope_connections_per_month)} / month</span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted">Intercept</span>
                <span className="tabular-nums text-ink">{fmtInt(bt.intercept)}</span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted">Residual σ</span>
                <span className="tabular-nums text-ink">{fmtInt(bt.residual_sigma)}</span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted">Train / holdout</span>
                <span className="tabular-nums text-ink">
                  {bt.train_points} / {bt.holdout_points}
                </span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted">Naive comparison</span>
                <span className={bt.beats_naive ? 'font-medium text-forest-700' : 'font-medium text-amber-700'}>
                  {bt.beats_naive ? 'beats naive' : 'does not beat naive'}
                  {improvement !== null && bt.beats_naive ? ` (${fmtPct(improvement)})` : ''}
                </span>
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="text-[10px] uppercase tracking-[0.1em] text-muted">Holdout months</div>
              <div className="mt-2 flex flex-wrap gap-1">
                {bt.holdout_periods.map((p) => (
                  <span key={p} className="chip border-line bg-paper text-muted">
                    {p}
                  </span>
                ))}
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="text-[10px] uppercase tracking-[0.1em] text-muted">Interval</div>
              <p className="mt-1 leading-relaxed text-muted">
                Forecast band is ±1.28 × residual σ under a normal-error assumption. It describes model uncertainty,
                not policy or commissioning risk.
              </p>
            </div>
          </div>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHead title="What this model is not" hint="Explicit exclusions" />
          <div className="space-y-3 p-5">
            {[
              ['Not a safety or integrity model', 'No accident, leak, corrosion, pressure or incident data exists in the source reports. No safety prediction is made.'],
              ['Not a demand forecast', 'It models reported connection additions, not gas demand, consumption or revenue.'],
              ['Not causal', 'The slope describes association over 29 monthly observations. It does not identify why additions changed.'],
              ['Not a commissioning plan', 'Pipeline and GA commissioning schedules are not represented in the feature set.'],
            ].map(([title, body]) => (
              <div key={title} className="rounded-lg border border-line bg-[#f3f6fa] px-4 py-3">
                <div className="text-[11.5px] font-semibold text-ink">{title}</div>
                <div className="mt-1 text-[11px] leading-relaxed text-muted">{body}</div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardHead title="Limitations" hint="Reproduced from the API response" />
          <ol className="space-y-3 p-5">
            {data.limitations.map((l, i) => (
              <li key={l} className="flex gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-50 font-mono text-[9.5px] text-amber-700">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span className="text-[11.5px] leading-relaxed text-muted">{l}</span>
              </li>
            ))}
          </ol>
          <div className="border-t border-line px-5 py-3">
            <div className="text-[10.5px] leading-relaxed text-muted">
              Training observations: {data.training_series.length}. Forecast horizon: {data.forecast.length} months.
              Slope is reported as connections per month; the model is refitted only at database build time.
            </div>
          </div>
        </Card>
      </div>

      <div className="mt-5">
        <InfoNote>
          <span className="font-medium text-ink">Governance.</span> This experimental baseline is clearly labelled and
          never presented as a safety prediction. It is excluded from every operational KPI and cannot be used for
          emergency response, maintenance prioritisation or leak detection. See the{' '}
          <Link to="/data" className="font-medium">
            Data Observatory
          </Link>{' '}
          for the underlying monthly reports.
        </InfoNote>
      </div>
    </div>
  )
}
