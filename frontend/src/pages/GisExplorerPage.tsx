import { useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { GeoJSON, MapContainer, TileLayer } from 'react-leaflet'
import type { Feature, Geometry } from 'geojson'
import type { Map as LeafletMap, PathOptions } from 'leaflet'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useApi, type StateDetail, type StateRow, type StatesResponse } from '../api'
import {
  Card,
  CardHead,
  EmptyState,
  ErrorState,
  InfoNote,
  Loading,
  PageHeader,
  chartColors,
  tooltipStyle,
} from '../components/ui'
import { fmtCompact, fmtDec, fmtInt, periodShort } from '../format'

type MetricKey = 'png' | 'cng' | 'inch_km' | 'ga_count' | 'ngpl_km'

const METRICS: {
  key: MetricKey
  label: string
  short: string
  unit: string
  get: (s: StateRow) => number
}[] = [
  { key: 'png', label: 'PNG connections', short: 'PNG', unit: 'connections', get: (s) => s.cgd.png },
  { key: 'cng', label: 'CNG stations', short: 'CNG', unit: 'stations', get: (s) => s.cgd.cng },
  { key: 'inch_km', label: 'CGD steel pipeline', short: 'inch-km', unit: 'inch-km', get: (s) => s.cgd.inch_km },
  { key: 'ga_count', label: 'Geographical areas', short: 'GAs', unit: 'GAs', get: (s) => s.cgd.ga_count },
  {
    key: 'ngpl_km',
    label: 'NGPL authorised length',
    short: 'NGPL km',
    unit: 'km (touching)',
    get: (s) => s.ngpl.authorised_km_touching,
  },
]

const SCALE = ['#e9f1eb', '#d1e4d7', '#aed0b8', '#82b493', '#539169', '#2c6a45']

type GeoProps = { state: string; code: string }
type GeoData = {
  type: 'FeatureCollection'
  metadata: { source: string; licence: string; note: string }
  features: Feature<Geometry, GeoProps>[]
}

function fillFor(value: number, max: number, selected: boolean): string {
  if (selected) return '#1d47d1'
  if (!value || value <= 0) return '#f1f2ee'
  const t = Math.sqrt(value / max)
  return SCALE[Math.min(SCALE.length - 1, Math.floor(t * SCALE.length))]
}

export default function GisExplorerPage() {
  const [params, setParams] = useSearchParams()
  const selected = params.get('state')
  const [metric, setMetric] = useState<MetricKey>('png')
  const mapRef = useRef<LeafletMap | null>(null)

  const statesApi = useApi<StatesResponse>('/states')
  const geoApi = useApi<GeoData>('/geo')
  const detailApi = useApi<StateDetail>(selected ? `/states/${encodeURIComponent(selected)}` : null)

  const select = (state: string | null) => {
    const next = new URLSearchParams(params)
    if (state) next.set('state', state)
    else next.delete('state')
    setParams(next, { replace: true })
  }

  const states = statesApi.data?.states ?? []
  const metricDef = METRICS.find((m) => m.key === metric) ?? METRICS[0]
  const values = useMemo(() => states.map(metricDef.get), [states, metricDef])
  const max = useMemo(() => Math.max(1, ...values), [values])

  const stateByName = useMemo(() => {
    const map = new Map<string, StateRow>()
    states.forEach((s) => map.set(s.state, s))
    return map
  }, [states])

  const topStates = useMemo(
    () => [...states].filter((s) => s.has_cgd).sort((a, b) => b.cgd.png - a.cgd.png).slice(0, 6),
    [states],
  )

  const styleFor = (feature?: Feature): PathOptions => {
    const name = (feature?.properties as GeoProps | null)?.state ?? ''
    const row = stateByName.get(name)
    const v = row ? metricDef.get(row) : 0
    const isSel = name === selected
    return {
      color: isSel ? '#b45309' : '#ffffff',
      weight: isSel ? 2.6 : 0.8,
      fillColor: fillFor(v, max, isSel),
      fillOpacity: 0.95,
    }
  }

  const tooltipHtml = (row: StateRow | undefined, name: string) => {
    if (!row) {
      return `<div style="font-weight:600;margin-bottom:4px">${name}</div><div style="color:#5b6880;font-size:11px">No reported CGD or NGPL data</div>`
    }
    const lines = METRICS.map((m) => {
      const value = m.get(row)
      return `<div style="display:flex;justify-content:space-between;gap:18px;line-height:1.6"><span style="color:#5b6880">${m.label}</span><span style="font-weight:500;font-variant-numeric:tabular-nums">${m.key === 'ngpl_km' ? fmtInt(value) + ' km' : fmtInt(value)}</span></div>`
    }).join('')
    return `<div style="font-weight:600;margin-bottom:3px">${name}</div>${lines}`
  }

  if (statesApi.loading || geoApi.loading) return <Loading label="Loading state boundaries and CGD totals…" />
  if (statesApi.error || !statesApi.data) {
    return <ErrorState message={statesApi.error ?? 'State data unavailable'} onRetry={statesApi.reload} />
  }
  if (geoApi.error || !geoApi.data) {
    return <ErrorState message={geoApi.error ?? 'Boundary data unavailable'} onRetry={geoApi.reload} />
  }

  const data = statesApi.data

  return (
    <div>
      <PageHeader
        eyebrow={`India GIS explorer · ${data.period_label}`}
        title="State-level gas infrastructure"
        subtitle="PNG, CNG, CGD pipeline length, GA counts and NGPL authorised length by state. No underground route geometry is drawn."
        actions={
          <>
            <span className="chip border-line bg-white text-muted">{states.length} units</span>
            {selected && (
              <button className="btn" onClick={() => select(null)}>
                Clear selection
              </button>
            )}
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="overflow-hidden">
          <CardHead
            title="Reported infrastructure footprint"
            hint={`${metricDef.label} · ${data.period_label} · state fill uses square-root scaling`}
            right={
              <div className="hidden flex-wrap justify-end gap-1 md:flex">
                {METRICS.map((m) => (
                  <button
                    key={m.key}
                    onClick={() => setMetric(m.key)}
                    className={`rounded-md border px-2 py-1 text-[10.5px] font-medium transition-colors ${
                      metric === m.key
                        ? 'border-forest-700 bg-forest-700 text-white'
                        : 'border-line bg-white text-muted hover:border-forest-300 hover:text-ink'
                    }`}
                  >
                    {m.short}
                  </button>
                ))}
              </div>
            }
          />

          <div className="flex flex-wrap gap-1 border-b border-line px-4 py-2 md:hidden">
            {METRICS.map((m) => (
              <button
                key={m.key}
                onClick={() => setMetric(m.key)}
                className={`rounded-md border px-2 py-1 text-[10.5px] font-medium ${
                  metric === m.key ? 'border-forest-700 bg-forest-700 text-white' : 'border-line bg-white text-muted'
                }`}
              >
                {m.short}
              </button>
            ))}
          </div>

          <div className="relative h-[480px] w-full md:h-[600px]">
            <MapContainer
              ref={mapRef}
              center={[22.6, 80.5]}
              zoom={4}
              minZoom={3}
              maxZoom={9}
              scrollWheelZoom
              className="h-full w-full"
            >
              <TileLayer
                attribution='Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, DeLorme, NAVTEQ'
                url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
                maxZoom={16}
              />
              <GeoJSON
                key={`${metric}-${selected ?? 'none'}`}
                data={geoApi.data}
                style={styleFor}
                onEachFeature={(feature, layer) => {
                  const name = (feature.properties as GeoProps | null)?.state ?? ''
                  layer.bindTooltip(tooltipHtml(stateByName.get(name), name), {
                    className: 'state-tooltip',
                    sticky: true,
                    direction: 'auto',
                  })
                  layer.on('click', () => select(name))
                  layer.on('mouseover', () => {
                    const el = (layer as unknown as { getElement?: () => HTMLElement | null }).getElement?.()
                    if (el) el.style.cursor = 'pointer'
                  })
                }}
              />
            </MapContainer>

            <button
              className="absolute right-3 top-3 z-[500] rounded-md border border-line bg-white/95 px-2.5 py-1.5 text-[11px] font-medium text-ink shadow-card hover:bg-white"
              onClick={() => mapRef.current?.flyTo([22.6, 80.5], 4, { duration: 0.6 })}
            >
              Reset view
            </button>

            <div className="pointer-events-none absolute bottom-6 left-3 z-[500] rounded-lg border border-line bg-white/95 px-3 py-2 shadow-card">
              <div className="eyebrow mb-1.5">{metricDef.short} scale</div>
              <div className="flex items-center gap-1">
                {SCALE.map((c, i) => (
                  <span key={c} className="h-2.5 w-6 rounded-sm" style={{ background: c }} title={SCALE[i]} />
                ))}
              </div>
              <div className="mt-1 flex justify-between font-mono text-[9px] text-muted">
                <span>0</span>
                <span>
                  {fmtCompact(max).value}
                  {fmtCompact(max).unit === 'lakh' ? ' lakh' : fmtCompact(max).unit === 'crore' ? ' crore' : ''}
                </span>
              </div>
            </div>
          </div>

          <div className="px-4 py-3">
            <InfoNote>
              <span className="font-medium text-ink">Boundaries:</span> geoBoundaries ADM1 (CC BY 2.5 IN), generalised
              for web display. Not a survey-accurate depiction of India's borders. No underground pipeline geometry or
              indicative route is represented.
            </InfoNote>
          </div>
        </Card>

        <Card className="flex flex-col lg:h-[706px]">
          {!selected ? (
            <div className="flex h-full flex-col">
              <CardHead title="State detail" hint="Select any state on the map or from the list" />
              <div className="p-5">
                <p className="text-[12.5px] leading-relaxed text-muted">
                  State totals count every GA touching the state, so multi-state GAs appear in more than one state.
                  National totals use primary-state attribution. NGPL lengths are not apportioned between states.
                </p>
                <div className="mt-5 eyebrow mb-2">Largest by PNG connections</div>
                <div className="space-y-1.5">
                  {topStates.map((s) => (
                    <button
                      key={s.state}
                      onClick={() => select(s.state)}
                      className="flex w-full items-center justify-between gap-3 rounded-md border border-line bg-white px-3 py-2 text-left transition-colors hover:border-forest-300 hover:bg-forest-50"
                    >
                      <span className="truncate text-[12.5px] text-ink">{s.state}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted">{fmtInt(s.cgd.png)}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-5">
                  <EmptyState
                    title="No state selected"
                    body="Click a boundary to load its CGD totals, 30-month trend, GA list and NGPL pipelines."
                  />
                </div>
              </div>
            </div>
          ) : detailApi.loading ? (
            <Loading label="Loading state detail…" />
          ) : detailApi.error || !detailApi.data ? (
            <ErrorState message={detailApi.error ?? 'State detail unavailable'} onRetry={detailApi.reload} />
          ) : (
            <StatePanel detail={detailApi.data} onClear={() => select(null)} />
          )}
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2">
          <CardHead
            title="State coverage"
            hint="Click a row to load it on the map"
            right={<span className="text-[11px] text-muted">{states.filter((s) => s.has_cgd).length} states with CGD data</span>}
          />
          <div className="max-h-[360px] overflow-auto scroll-thin">
            <table className="w-full min-w-[560px] border-collapse">
              <thead className="table-head sticky top-0 z-10">
                <tr>
                  <th className="th">State / UT</th>
                  <th className="th num">GAs</th>
                  <th className="th num">PNG</th>
                  <th className="th num">CNG</th>
                  <th className="th num">Inch-km</th>
                  <th className="th num">NGPL km</th>
                </tr>
              </thead>
              <tbody>
                {[...states]
                  .sort((a, b) => b.cgd.png - a.cgd.png)
                  .map((s) => (
                    <tr
                      key={s.state}
                      className={`cursor-pointer border-b border-line/70 transition-colors last:border-0 hover:bg-forest-50 ${
                        selected === s.state ? 'bg-forest-50' : ''
                      }`}
                      onClick={() => select(s.state)}
                    >
                      <td className="td text-[12.5px]">
                        {s.state}
                        {!s.has_cgd && <span className="ml-2 text-[10px] text-muted">no CGD</span>}
                      </td>
                      <td className="td num text-[12.5px]">{s.cgd.ga_count}</td>
                      <td className="td num text-[12.5px]">{fmtInt(s.cgd.png)}</td>
                      <td className="td num text-[12.5px]">{fmtInt(s.cgd.cng)}</td>
                      <td className="td num text-[12.5px]">{fmtInt(s.cgd.inch_km)}</td>
                      <td className="td num text-[12.5px]">{fmtInt(s.ngpl.authorised_km_touching)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <CardHead title="Metric definitions" hint="What each layer measures, exactly as extracted" />
          <div className="space-y-3 p-5 text-[11.5px] leading-relaxed text-muted">
            <p>
              <span className="font-medium text-ink">PNG connections</span> — cumulative domestic piped natural gas
              connections reported per GA, summed by attributed state.
            </p>
            <p>
              <span className="font-medium text-ink">CNG stations</span> — cumulative CNG stations reported per GA.
            </p>
            <p>
              <span className="font-medium text-ink">Inch-km</span> — cumulative CGD steel pipeline length in inch-km,
              as printed by PNGRB.
            </p>
            <p>
              <span className="font-medium text-ink">GAs</span> — geographical areas whose primary state is this state.
              Touching-state totals are shown in the detail panel.
            </p>
            <p>
              <span className="font-medium text-ink">NGPL km</span> — sum of authorised pipeline lengths for every
              register row listing this state. Lengths are not split between states, so multi-state pipelines are
              counted in full in each state they touch.
            </p>
          </div>
        </Card>
      </div>
    </div>
  )
}

function StatePanel({ detail, onClear }: { detail: StateDetail; onClear: () => void }) {
  const t = detail.totals
  const gas = [...detail.gas].sort((a, b) => b.png_achieved - a.png_achieved)
  const pipes = [...detail.pipelines].sort(
    (a, b) => (b.authorised_length_km ?? 0) - (a.authorised_length_km ?? 0),
  )
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <div className="eyebrow mb-1">State / UT · {detail.period_label}</div>
          <h2 className="text-[17px] font-semibold leading-tight text-ink">{detail.state}</h2>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {detail.gas.length > 0 && <span className="chip border-forest-200 bg-forest-50 text-forest-700">CGD</span>}
            {detail.pipelines.length > 0 && <span className="chip border-teal-200 bg-teal-100 text-teal-700">NGPL</span>}
          </div>
        </div>
        <button className="btn px-2" onClick={onClear} aria-label="Clear state selection">
          ✕
        </button>
      </div>

      <div className="flex-1 overflow-y-auto scroll-thin">
        <div className="grid grid-cols-2 gap-px border-b border-line bg-line">
          {[
            { label: 'PNG connections', value: fmtInt(t.png) },
            { label: 'CNG stations', value: fmtInt(t.cng) },
            { label: 'CGD steel inch-km', value: fmtInt(t.inch_km) },
            { label: 'GAs touching', value: fmtInt(t.ga_count) },
          ].map((m) => (
            <div key={m.label} className="bg-white px-4 py-3">
              <div className="text-[10.5px] text-muted">{m.label}</div>
              <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-ink">{m.value}</div>
            </div>
          ))}
        </div>

        <div className="border-b border-line px-4 pb-3 pt-4">
          <div className="mb-1 flex items-baseline justify-between">
            <span className="eyebrow">PNG connections trend</span>
            <span className="text-[10px] text-muted">touching-state basis</span>
          </div>
          <ResponsiveContainer width="100%" height={112}>
            <AreaChart data={detail.series} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="stateFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chartColors.teal} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={chartColors.teal} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={chartColors.grid} vertical={false} />
              <XAxis dataKey="period" hide />
              <YAxis hide domain={['auto', 'auto']} />
              <Tooltip
                {...tooltipStyle}
                labelFormatter={(l: string) => periodShort(String(l))}
                formatter={(v: number | string) => [fmtInt(Number(v)), 'PNG connections']}
              />
              <Area type="monotone" dataKey="png" stroke={chartColors.teal} strokeWidth={1.8} fill="url(#stateFill)" dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div className="border-b border-line px-4 py-4">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="eyebrow">Geographical areas ({gas.length})</span>
            <Link to={`/cgd?state=${encodeURIComponent(detail.state)}`} className="text-[10.5px] font-medium text-forest-700">
              Open list →
            </Link>
          </div>
          {gas.length === 0 ? (
            <p className="text-[11.5px] text-muted">No CGD geographical area reports this state.</p>
          ) : (
            <div className="space-y-1">
              {gas.slice(0, 7).map((g) => (
                <Link
                  key={g.ga_id}
                  to={`/cgd?q=${encodeURIComponent(g.ga_id)}`}
                  className="flex items-center justify-between gap-2 rounded px-1.5 py-1.5 no-underline hover:bg-paper"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[11.5px] text-ink">{g.name}</span>
                    <span className="block truncate text-[10px] text-muted">{g.entity}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted">{fmtInt(g.png_achieved)}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="px-4 py-4">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="eyebrow">NGPL pipelines ({pipes.length})</span>
            <Link to={`/ngpl?state=${encodeURIComponent(detail.state)}`} className="text-[10.5px] font-medium text-forest-700">
              Open register →
            </Link>
          </div>
          {pipes.length === 0 ? (
            <p className="text-[11.5px] text-muted">No NGPL register row lists this state.</p>
          ) : (
            <div className="space-y-1">
              {pipes.slice(0, 6).map((p) => (
                <Link
                  key={`${p.section}-${p.sno}`}
                  to={`/ngpl?q=${encodeURIComponent(p.name)}`}
                  className="flex items-center justify-between gap-2 rounded px-1.5 py-1.5 no-underline hover:bg-paper"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[11.5px] text-ink">{p.name}</span>
                    <span className="block truncate text-[10px] text-muted">
                      {p.entity ?? 'Entity unavailable'} · {p.section.replace(/_/g, ' ')}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted">
                    {fmtDec(p.authorised_length_km, 1)} km
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-line bg-[#f3f6fa] px-4 py-3 text-[10.5px] leading-relaxed text-muted">
          {detail.note}
        </div>
      </div>
    </div>
  )
}
