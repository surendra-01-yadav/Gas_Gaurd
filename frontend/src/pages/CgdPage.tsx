import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { api, useApi, type CgdResponse, type CgdRow, type GaDetail } from '../api'
import { useMeta } from '../components/Shell'
import {
  Card,
  CardHead,
  EmptyState,
  ErrorState,
  InfoNote,
  Loading,
  PageHeader,
  SourceLink,
  chartColors,
  tooltipStyle,
} from '../components/ui'
import { downloadCsv, fmtDec, fmtInt, fmtPct, periodShort } from '../format'

type SortKey = 'ga_id' | 'name' | 'entity' | 'state' | 'png_achieved' | 'cng_achieved' | 'inchkm_achieved'
const LIMIT = 25

function attainmentTone(v: number | null): string {
  if (v === null) return 'border-line bg-paper text-muted'
  if (v >= 100) return 'border-forest-200 bg-forest-50 text-forest-700'
  if (v >= 50) return 'border-teal-200 bg-teal-100 text-teal-700'
  return 'border-line bg-paper text-muted'
}

export default function CgdPage() {
  const meta = useMeta()
  const [params, setParams] = useSearchParams()
  const urlQ = params.get('q') ?? ''
  const urlState = params.get('state') ?? ''

  const [period, setPeriod] = useState(params.get('period') ?? meta.latest_period)
  const [rawQ, setRawQ] = useState(urlQ)
  const [q, setQ] = useState(urlQ)
  const [state, setState] = useState(urlState)
  const [entity, setEntity] = useState('')
  const [sort, setSort] = useState<SortKey>('png_achieved')
  const [order, setOrder] = useState<'asc' | 'desc'>('desc')
  const [page, setPage] = useState(0)
  const [selectedGa, setSelectedGa] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  useEffect(() => {
    setRawQ(urlQ)
    setQ(urlQ)
  }, [urlQ])
  useEffect(() => {
    setState(urlState)
  }, [urlState])
  useEffect(() => {
    const t = setTimeout(() => setQ(rawQ.trim()), 280)
    return () => clearTimeout(t)
  }, [rawQ])
  useEffect(() => {
    setPage(0)
  }, [period, q, state, entity, sort, order])

  const buildPath = (limit = LIMIT, offset = page * LIMIT) => {
    const p = new URLSearchParams({
      period,
      sort,
      order,
      limit: String(limit),
      offset: String(offset),
    })
    if (q) p.set('q', q)
    if (state) p.set('state', state)
    if (entity) p.set('entity', entity)
    return `/cgd?${p.toString()}`
  }

  const { data, loading, error, reload } = useApi<CgdResponse>(buildPath())
  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / LIMIT))

  const toggleSort = (key: SortKey) => {
    if (sort === key) setOrder((o) => (o === 'asc' ? 'desc' : 'asc'))
    else {
      setSort(key)
      setOrder(key === 'ga_id' || key === 'name' || key === 'entity' || key === 'state' ? 'asc' : 'desc')
    }
  }

  const clearFilters = () => {
    setRawQ('')
    setQ('')
    setState('')
    setEntity('')
    const next = new URLSearchParams(params)
    next.delete('q')
    next.delete('state')
    setParams(next, { replace: true })
  }

  const exportCsv = async () => {
    setExporting(true)
    setExportError(null)
    try {
      const all = await api<CgdResponse>(buildPath(500, 0))
      downloadCsv(`cgd_${period}${state ? '_' + state.replace(/\s+/g, '_') : ''}.csv`, [
        [
          'period',
          'ga_id',
          'ga_name',
          'entity',
          'primary_state',
          'states',
          'authorised_on',
          'png_achieved',
          'png_prorata',
          'cng_achieved',
          'cng_prorata',
          'inchkm_achieved',
          'inchkm_prorata',
          'source_page',
        ],
        ...all.rows.map((r) => [
          period,
          r.ga_id,
          r.name,
          r.entity,
          r.primary_state,
          r.states.join('; '),
          r.authorised_on,
          r.png_achieved,
          r.png_prorata,
          r.cng_achieved,
          r.cng_prorata,
          r.inchkm_achieved,
          r.inchkm_prorata,
          r.page,
        ]),
      ])
    } catch (e) {
      setExportError((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow={`CGD intelligence · ${data?.period_label ?? meta.latest_label}`}
        title="City gas distribution performance"
        subtitle="Every GA in the PNGRB monthly CGD progress report. Compare achieved against printed pro-rata targets; open a GA for its 30-month record."
        actions={
          <>
            <button className="btn" onClick={exportCsv} disabled={exporting || rows.length === 0}>
              {exporting ? 'Preparing…' : 'Export CSV'}
            </button>
            <Link to="/data" className="btn">
              Source reports
            </Link>
          </>
        }
      />

      <Card>
        <CardHead
          title="GA-month records"
          hint={data?.attribution_note ?? 'State filter includes every GA touching that state.'}
          right={<span className="chip border-line bg-paper text-muted">{fmtInt(total)} GAs</span>}
        />

        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <div className="relative min-w-[230px] flex-1">
            <input
              className="input"
              placeholder="Search GA name, entity or GA ID…"
              value={rawQ}
              onChange={(e) => setRawQ(e.target.value)}
              aria-label="Search geographical areas"
            />
          </div>
          <select className="select" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Reporting period">
            {meta.periods.map((p) => (
              <option key={p.period} value={p.period}>
                {p.label}
              </option>
            ))}
          </select>
          <select className="select" value={state} onChange={(e) => setState(e.target.value)} aria-label="Filter state">
            <option value="">All states</option>
            {(data?.facets.states ?? []).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select className="select max-w-full" value={entity} onChange={(e) => setEntity(e.target.value)} aria-label="Filter entity">
            <option value="">All entities</option>
            {(data?.facets.entities ?? []).map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
          {(q || state || entity) && (
            <button className="btn" onClick={clearFilters}>
              Reset filters
            </button>
          )}
        </div>

        {exportError && (
          <div className="border-b border-line px-4 py-2 text-[11px] text-critical">Export failed: {exportError}</div>
        )}

        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No geographical area matches"
            body="Try another period, clear the state or entity filter, or search by GA ID (for example 1.01)."
          />
        ) : (
          <>
            <div className="overflow-x-auto scroll-thin">
              <table className="w-full min-w-[1060px] border-collapse">
                <thead className="table-head">
                  <tr>
                    <Th label="GA" sortKey="ga_id" sort={sort} order={order} onSort={toggleSort} />
                    <Th label="Entity" sortKey="entity" sort={sort} order={order} onSort={toggleSort} />
                    <Th label="Primary state" sortKey="state" sort={sort} order={order} onSort={toggleSort} />
                    <th className="th">Authorised</th>
                    <Th label="PNG achieved" sortKey="png_achieved" sort={sort} order={order} onSort={toggleSort} numeric />
                    <th className="th num">PNG vs target</th>
                    <Th label="CNG achieved" sortKey="cng_achieved" sort={sort} order={order} onSort={toggleSort} numeric />
                    <Th
                      label="Inch-km achieved"
                      sortKey="inchkm_achieved"
                      sort={sort}
                      order={order}
                      onSort={toggleSort}
                      numeric
                    />
                    <th className="th num">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.ga_id}
                      className="cursor-pointer border-b border-line/70 transition-colors last:border-0 hover:bg-forest-50"
                      onClick={() => setSelectedGa(r.ga_id)}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') setSelectedGa(r.ga_id)
                      }}
                    >
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10.5px] text-muted">{r.ga_id}</span>
                          <span className="max-w-[220px] truncate text-[12.5px] font-medium text-ink">{r.name}</span>
                        </div>
                        {r.states.length > 1 && (
                          <div className="mt-0.5 text-[10px] text-amber-700">multi-state GA ({r.states.length})</div>
                        )}
                      </td>
                      <td className="td max-w-[180px] truncate text-[12px]">{r.entity}</td>
                      <td className="td text-[12px]">{r.primary_state ?? '—'}</td>
                      <td className="td text-[11px] text-muted">{r.authorised_on ?? '—'}</td>
                      <td className="td num text-[12.5px]">{fmtInt(r.png_achieved)}</td>
                      <td className="td num">
                        <span className={`chip ${attainmentTone(r.png_pct)}`}>
                          {r.png_pct === null ? 'no target' : fmtPct(r.png_pct)}
                        </span>
                      </td>
                      <td className="td num text-[12.5px]">{fmtInt(r.cng_achieved)}</td>
                      <td className="td num text-[12.5px]">{fmtInt(r.inchkm_achieved)}</td>
                      <td className="td num text-[11px] text-muted">p. {r.page}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-3 border-t border-line px-4 py-3 text-[11.5px] text-muted sm:flex-row sm:items-center sm:justify-between">
              <span>
                Showing {page * LIMIT + 1}–{Math.min(total, page * LIMIT + LIMIT)} of {fmtInt(total)} · sorted by{' '}
                {sort.replace(/_/g, ' ')} {order}
              </span>
              <div className="flex items-center gap-2">
                <button className="btn" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                  ← Previous
                </button>
                <span className="min-w-[90px] text-center font-mono text-[10.5px]">
                  {page + 1} / {pages}
                </span>
                <button
                  className="btn"
                  disabled={page + 1 >= pages}
                  onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
                >
                  Next →
                </button>
              </div>
            </div>
          </>
        )}
      </Card>

      <div className="mt-4">
        <InfoNote>
          Achieved figures are cumulative as printed. The pro-rata target is the printed annual target scaled to the
          reporting month. Percentages above 100% indicate the GA is ahead of its pro-rata trajectory, not that the
          annual target has been audited.
        </InfoNote>
      </div>

      {selectedGa && <GaDrawer gaId={selectedGa} onClose={() => setSelectedGa(null)} />}
    </div>
  )
}

function Th({
  label,
  sortKey,
  sort,
  order,
  onSort,
  numeric,
}: {
  label: string
  sortKey: SortKey
  sort: SortKey
  order: 'asc' | 'desc'
  onSort: (key: SortKey) => void
  numeric?: boolean
}) {
  const active = sort === sortKey
  return (
    <th className={`th ${numeric ? 'text-right' : ''}`}>
      <button
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 uppercase tracking-[0.12em] ${active ? 'text-ink' : 'text-muted'} hover:text-ink`}
      >
        {label}
        <span className={active ? 'text-forest-700' : 'text-muted/40'}>{active ? (order === 'asc' ? '↑' : '↓') : '↕'}</span>
      </button>
    </th>
  )
}

function GaDrawer({ gaId, onClose }: { gaId: string; onClose: () => void }) {
  const { data, loading, error, reload } = useApi<GaDetail>(`/cgd/${encodeURIComponent(gaId)}`)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-ink/25" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-[620px] flex-col border-l border-line bg-white shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <div className="eyebrow mb-1">CGD source record · {gaId}</div>
            <h2 className="text-[17px] font-semibold leading-tight text-ink">{data?.ga.name ?? 'Loading GA…'}</h2>
          </div>
          <button className="btn px-2" onClick={onClose} aria-label="Close GA detail">
            ✕
          </button>
        </div>
        <div className="flex-1 overflow-y-auto scroll-thin">
          {loading ? (
            <Loading label="Loading 30-month GA history…" />
          ) : error || !data ? (
            <ErrorState message={error ?? 'GA unavailable'} onRetry={reload} />
          ) : (
            <GaBody detail={data} />
          )}
        </div>
      </aside>
    </div>
  )
}

function GaBody({ detail }: { detail: GaDetail }) {
  const [metric, setMetric] = useState<'png' | 'cng' | 'inchkm'>('png')
  const ga = detail.ga
  const history = detail.history
  const latest = history[history.length - 1]
  const prev = history[history.length - 2]

  const values: Record<typeof metric, { label: string; unit: string; prorata: string; target: string }> = {
    png: { label: 'PNG connections', unit: 'connections', prorata: 'png_prorata', target: 'png_target' },
    cng: { label: 'CNG stations', unit: 'stations', prorata: 'cng_prorata', target: 'cng_target' },
    inchkm: { label: 'CGD steel pipeline', unit: 'inch-km', prorata: 'inchkm_prorata', target: 'inchkm_target' },
  }
  const def = values[metric]
  const chartData = history.map((h) => ({
    label: periodShort(h.period),
    period: h.period,
    achieved: h[`${metric}_achieved` as keyof typeof h] as number | null,
    prorata: h[def.prorata as keyof typeof h] as number | null,
    target: h[def.target as keyof typeof h] as number | null,
  }))
  const hasTarget = chartData.some((d) => d.target !== null)
  const achieved = latest ? (latest[`${metric}_achieved` as keyof typeof latest] as number | null) : null
  const prorata = latest ? (latest[def.prorata as keyof typeof latest] as number | null) : null
  const delta =
    achieved !== null && prev
      ? achieved - ((prev[`${metric}_achieved` as keyof typeof prev] as number | null) ?? 0)
      : null

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-5 py-3 text-[11px]">
        <span className="chip border-forest-200 bg-forest-50 text-forest-700">{ga.entity}</span>
        {ga.states.map((s) => (
          <span key={s} className="chip border-line bg-paper text-muted">
            {s}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-4">
        {[
          { label: 'Authorised', value: ga.authorised_on ?? 'Unavailable' },
          { label: 'New start', value: ga.new_start_date ?? 'Unavailable' },
          { label: 'First report', value: ga.first_period },
          { label: 'Latest report', value: ga.last_period },
        ].map((f) => (
          <div key={f.label} className="bg-white px-4 py-3">
            <div className="text-[10px] text-muted">{f.label}</div>
            <div className="mt-0.5 text-[11.5px] text-ink">{f.value}</div>
          </div>
        ))}
      </div>

      <div className="px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-md border border-line p-0.5">
            {(Object.keys(values) as (keyof typeof values)[]).map((k) => (
              <button
                key={k}
                onClick={() => setMetric(k)}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  metric === k ? 'bg-forest-700 text-white' : 'text-muted hover:bg-paper'
                }`}
              >
                {values[k].label}
              </button>
            ))}
          </div>
          <Link
            to={ga.primary_state ? `/gis?state=${encodeURIComponent(ga.primary_state)}` : '/gis'}
            className="btn h-8"
          >
            View on map
          </Link>
        </div>

        <div className="mt-4 flex items-baseline gap-3">
          <span className="text-[28px] font-semibold leading-none tabular-nums text-ink">
            {metric === 'png' || metric === 'cng' ? fmtInt(achieved) : fmtDec(achieved, 1)}
          </span>
          <span className="text-[11.5px] text-muted">{def.unit}</span>
        </div>
        <div className="mt-1 text-[11px] text-muted">
          Pro-rata target {prorata === null ? 'unavailable' : fmtInt(prorata)} · month-on-month addition{' '}
          {delta === null ? 'unavailable' : fmtInt(delta)}
        </div>

        <div className="mt-4">
          <ResponsiveContainer width="100%" height={230}>
            <ComposedChart data={chartData} margin={{ top: 4, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="gaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chartColors.forest} stopOpacity={0.25} />
                  <stop offset="100%" stopColor={chartColors.forest} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={chartColors.grid} vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval={3} tick={{ fontSize: 10 }} />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={52}
                tick={{ fontSize: 10 }}
                tickFormatter={(v: number) => fmtInt(v)}
              />
              <Tooltip
                {...tooltipStyle}
                formatter={(v: number | string, name: string) => [
                  metric === 'png' || metric === 'cng' ? fmtInt(Number(v)) : fmtDec(Number(v), 1),
                  name === 'achieved' ? 'Achieved' : name === 'prorata' ? 'Pro-rata target' : 'Annual target',
                ]}
              />
              <Area
                type="monotone"
                dataKey="achieved"
                stroke={chartColors.forest}
                strokeWidth={2}
                fill="url(#gaFill)"
                dot={false}
                connectNulls
              />
              <Line
                type="monotone"
                dataKey="prorata"
                stroke={chartColors.amber}
                strokeWidth={1.5}
                strokeDasharray="5 3"
                dot={false}
                connectNulls
              />
              {hasTarget && (
                <Line
                  type="monotone"
                  dataKey="target"
                  stroke={chartColors.slate}
                  strokeWidth={1.2}
                  strokeDasharray="2 3"
                  dot={false}
                  connectNulls
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-2 flex flex-wrap gap-4 text-[10.5px] text-muted">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-forest-600" /> Achieved
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 border-t border-dashed border-amber-500" /> Pro-rata target
          </span>
          {hasTarget && (
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 border-t border-dotted border-slate-400" /> Annual target
            </span>
          )}
        </div>
      </div>

      <div className="border-t border-line px-5 py-4">
        <div className="eyebrow mb-2">Recent monthly records</div>
        <div className="max-h-[220px] overflow-auto scroll-thin rounded-lg border border-line">
          <table className="w-full border-collapse text-[11px]">
            <thead className="table-head sticky top-0">
              <tr>
                <th className="th">Period</th>
                <th className="th num">Achieved</th>
                <th className="th num">Pro-rata</th>
                <th className="th num">Page</th>
              </tr>
            </thead>
            <tbody>
              {[...history].reverse().slice(0, 12).map((h) => (
                <tr key={h.period} className="border-b border-line/70 last:border-0">
                  <td className="td py-1.5 text-[11px]">{h.period_label}</td>
                  <td className="td num py-1.5 text-[11px]">
                    {fmtInt(h[`${metric}_achieved` as keyof typeof h] as number | null)}
                  </td>
                  <td className="td num py-1.5 text-[11px]">
                    {fmtInt(h[def.prorata as keyof typeof h] as number | null)}
                  </td>
                  <td className="td num py-1.5 text-[11px] text-muted">{h.page}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="border-t border-line px-5 py-4">
        <div className="eyebrow mb-2">Source reports ({detail.sources.length})</div>
        <div className="space-y-1.5">
          {detail.sources.slice(-3).reverse().map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-[11px] text-ink">{s.title}</div>
                <div className="text-[10px] text-muted">
                  {s.period} · retrieved {s.retrieved_at}
                </div>
              </div>
              <SourceLink href={s.url}>PDF</SourceLink>
            </div>
          ))}
          {detail.sources.length > 3 && (
            <details className="rounded-md border border-line px-3 py-2">
              <summary className="cursor-pointer text-[11px] text-forest-700">
                Show all {detail.sources.length} source reports
              </summary>
              <div className="mt-2 space-y-1">
                {detail.sources.map((s) => (
                  <a key={s.id} href={s.url} target="_blank" rel="noreferrer" className="block text-[10.5px]">
                    {s.period} — {s.title} ↗
                  </a>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>

      <div className="border-t border-line bg-[#f3f6fa] px-5 py-3 text-[10.5px] leading-relaxed text-muted">
        History is reproduced from {detail.sources.length} monthly reports. Missing targets are shown as unavailable;
        they are not estimated. Percentages compare cumulative achievement with the printed pro-rata target.
      </div>
    </div>
  )
}
