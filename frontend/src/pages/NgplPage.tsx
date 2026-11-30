import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useApi, type PipelineResponse, type PipelineRow } from '../api'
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
} from '../components/ui'
import { downloadCsv, fmtDec, fmtInt, fmtPct, sectionLabel, sectionTone } from '../format'

type SortKey =
  | 'sno'
  | 'name'
  | 'entity'
  | 'authorised_length_km'
  | 'operating_length_km'
  | 'under_construction_length_km'
  | 'capacity_utilisation_pct'
  | 'target_completion'

interface PipelineDetail {
  pipeline: PipelineRow
  source: {
    id: number
    title: string
    url: string
    period: string | null
    as_on: string | null
    retrieved_at: string
    page_count: number | null
  }
}

const SECTIONS = [
  { key: '', label: 'All sections' },
  { key: 'operational', label: 'Operational' },
  { key: 'partially_commissioned', label: 'Partially commissioned' },
  { key: 'under_construction', label: 'Under construction' },
]

export default function NgplPage() {
  const meta = useMeta()
  const [params, setParams] = useSearchParams()
  const urlQ = params.get('q') ?? ''
  const urlState = params.get('state') ?? ''

  const [q, setQ] = useState(urlQ)
  const [section, setSection] = useState('')
  const [stateFilter, setStateFilter] = useState(urlState)
  const [entity, setEntity] = useState('')
  const [sort, setSort] = useState<SortKey>('name')
  const [order, setOrder] = useState<'asc' | 'desc'>('asc')
  const [selected, setSelected] = useState<{ section: string; sno: number } | null>(null)

  useEffect(() => setQ(urlQ), [urlQ])
  useEffect(() => setStateFilter(urlState), [urlState])

  const { data, loading, error, reload } = useApi<PipelineResponse>('/pipelines')

  const rows = data?.rows ?? []
  const states = useMemo(() => {
    const set = new Set<string>()
    rows.forEach((r) => r.states.forEach((s) => set.add(s)))
    return [...set].sort()
  }, [rows])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return [...rows].filter((r) => {
      if (section && r.section !== section) return false
      if (entity && r.entity !== entity) return false
      if (stateFilter && !r.states.includes(stateFilter)) return false
      if (!term) return true
      return (
        r.name.toLowerCase().includes(term) ||
        (r.entity ?? '').toLowerCase().includes(term) ||
        r.states_raw.toLowerCase().includes(term) ||
        r.states.join(' ').toLowerCase().includes(term)
      )
    })
  }, [rows, q, section, entity, stateFilter])

  const sorted = useMemo(() => {
    const val = (r: PipelineRow): string | number | null => {
      if (sort === 'sno') return r.sno
      return r[sort] as string | number | null
    }
    return [...filtered].sort((a, b) => {
      const av = val(a)
      const bv = val(b)
      if (av === null || av === undefined) return 1
      if (bv === null || bv === undefined) return -1
      if (typeof av === 'number' && typeof bv === 'number') return order === 'asc' ? av - bv : bv - av
      return order === 'asc' ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av))
    })
  }, [filtered, sort, order])

  const filteredTotals = useMemo(
    () => ({
      authorised: filtered.reduce((s, r) => s + (r.authorised_length_km ?? 0), 0),
      operating: filtered.reduce((s, r) => s + (r.operating_length_km ?? 0), 0),
      uc: filtered.reduce((s, r) => s + (r.under_construction_length_km ?? 0), 0),
    }),
    [filtered],
  )

  const toggleSort = (key: SortKey) => {
    if (sort === key) setOrder((o) => (o === 'asc' ? 'desc' : 'asc'))
    else {
      setSort(key)
      setOrder(key === 'name' || key === 'entity' || key === 'target_completion' ? 'asc' : 'desc')
    }
  }

  const reset = () => {
    setQ('')
    setSection('')
    setEntity('')
    setStateFilter('')
    const next = new URLSearchParams(params)
    next.delete('q')
    next.delete('state')
    setParams(next, { replace: true })
  }

  const exportCsv = () => {
    downloadCsv('ngpl_register_2026-08.csv', [
      [
        'section',
        'sno',
        'name',
        'entity',
        'authorisation_date',
        'states',
        'authorised_length_km',
        'authorised_capacity_mmscmd',
        'design_capacity_mmscmd',
        'monthly_gas_supplied_mmscmd',
        'capacity_utilisation_pct',
        'operating_length_km',
        'under_construction_length_km',
        'target_completion',
        'source_document_id',
        'page',
      ],
      ...sorted.map((r) => [
        r.section,
        r.sno,
        r.name,
        r.entity,
        r.authorisation_date,
        r.states.join('; '),
        r.authorised_length_km,
        r.authorised_capacity_mmscmd,
        r.design_capacity_mmscmd,
        r.monthly_gas_supplied_mmscmd,
        r.capacity_utilisation_pct,
        r.operating_length_km,
        r.under_construction_length_km,
        r.target_completion,
        r.source_document_id,
        r.page,
      ]),
    ])
  }

  const ngplDoc = meta.documents.find((d) => d.doc_type === 'ngpl_monthly')
  const networkDoc = meta.documents.find((d) => d.doc_type === 'ngpl_network')
  const totals = data?.totals

  return (
    <div>
      <PageHeader
        eyebrow="NGPL register · August 2026"
        title="National Gas Pipeline ledger"
        subtitle={`All ${rows.length || 37} pipelines from the PNGRB NGPL MIS register, with lengths, capacities and sources reproduced as published.`}
        actions={
          <>
            <button className="btn" onClick={exportCsv} disabled={sorted.length === 0}>
              Download CSV
            </button>
            <Link to="/data" className="btn btn-primary">
              Evidence base
            </Link>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Register rows', value: fmtInt(totals?.records), unit: 'pipelines', note: 'three sections' },
          {
            label: 'Authorised length',
            value: fmtInt(totals?.authorised_length_km),
            unit: 'km',
            note: 'register common-carrier rows',
          },
          {
            label: 'Operating length',
            value: fmtInt(totals?.operating_length_km),
            unit: 'km',
            note: 'as reported in the register',
          },
          {
            label: 'Under construction',
            value: fmtInt(totals?.under_construction_length_km),
            unit: 'km',
            note: 'partial + construction sections',
          },
        ].map((m) => (
          <Card key={m.label} className="p-5">
            <div className="eyebrow">{m.label}</div>
            <div className="mt-2.5 flex items-baseline gap-1.5">
              <span className="text-[29px] font-semibold leading-none tracking-tight text-ink">{m.value}</span>
              <span className="text-[11.5px] text-muted">{m.unit}</span>
            </div>
            <div className="mt-2 text-[10.5px] text-muted">{m.note}</div>
          </Card>
        ))}
      </div>

      <div className="mt-5">
        <InfoNote tone="warn">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div>
              <span className="font-semibold">175 km cross-document difference.</span> The register header reports{' '}
              <span className="font-medium">34,978 km</span> (33,202 km common carrier + 997 km tie-in + 779 km
              dedicated). The June 2026 network report states <span className="font-medium">34,803 km</span>. Both
              figures are retained; the difference is not allocated to any pipeline.
            </div>
            <Link to="/data#ngpl-gap" className="shrink-0 font-medium text-amber-800">
              Open in Data Observatory →
            </Link>
          </div>
        </InfoNote>
      </div>

      <Card className="mt-5">
        <CardHead
          title="Register rows"
          hint={`${sorted.length} of ${rows.length} rows · filtered totals: ${fmtInt(filteredTotals.authorised)} km authorised, ${fmtInt(filteredTotals.operating)} km operating`}
          right={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <div className="flex rounded-md border border-line p-0.5">
                {SECTIONS.map((s) => {
                  const n = s.key ? rows.filter((r) => r.section === s.key).length : rows.length
                  return (
                    <button
                      key={s.key || 'all'}
                      onClick={() => setSection(s.key)}
                      className={`rounded px-2 py-1 text-[10.5px] font-medium transition-colors ${
                        section === s.key ? 'bg-forest-700 text-white' : 'text-muted hover:bg-paper'
                      }`}
                    >
                      {s.label} <span className="opacity-60">{n}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          }
        />

        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <div className="relative min-w-[220px] flex-1">
            <input
              className="input"
              placeholder="Search pipeline, entity or state code…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search pipelines"
            />
          </div>
          <select className="select" value={entity} onChange={(e) => setEntity(e.target.value)} aria-label="Filter entity">
            <option value="">All entities</option>
            {(data?.facets.entities ?? []).map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
          <select
            className="select"
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
            aria-label="Filter state"
          >
            <option value="">All states</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          {(q || section || entity || stateFilter) && (
            <button className="btn" onClick={reset}>
              Reset filters
            </button>
          )}
        </div>

        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : sorted.length === 0 ? (
          <EmptyState
            title="No pipeline matches these filters"
            body="Clear the search term or filters. The register contains 37 pipelines across three sections."
          />
        ) : (
          <div className="overflow-x-auto scroll-thin">
            <table className="w-full min-w-[1080px] border-collapse">
              <thead className="table-head">
                <tr>
                  <Th label="S.No" sortKey="sno" sort={sort} order={order} onSort={toggleSort} numeric />
                  <Th label="Pipeline" sortKey="name" sort={sort} order={order} onSort={toggleSort} />
                  <Th label="Entity" sortKey="entity" sort={sort} order={order} onSort={toggleSort} />
                  <th className="th">Section</th>
                  <th className="th">States</th>
                  <Th
                    label="Authorised km"
                    sortKey="authorised_length_km"
                    sort={sort}
                    order={order}
                    onSort={toggleSort}
                    numeric
                  />
                  <Th
                    label="Operating km"
                    sortKey="operating_length_km"
                    sort={sort}
                    order={order}
                    onSort={toggleSort}
                    numeric
                  />
                  <Th
                    label="Under constr. km"
                    sortKey="under_construction_length_km"
                    sort={sort}
                    order={order}
                    onSort={toggleSort}
                    numeric
                  />
                  <Th
                    label="Utilisation"
                    sortKey="capacity_utilisation_pct"
                    sort={sort}
                    order={order}
                    onSort={toggleSort}
                    numeric
                  />
                  <Th
                    label="Target completion"
                    sortKey="target_completion"
                    sort={sort}
                    order={order}
                    onSort={toggleSort}
                  />
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr
                    key={`${r.section}-${r.sno}`}
                    className="cursor-pointer border-b border-line/70 transition-colors last:border-0 hover:bg-forest-50"
                    onClick={() => setSelected({ section: r.section, sno: r.sno })}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setSelected({ section: r.section, sno: r.sno })
                    }}
                  >
                    <td className="td num text-[12px] text-muted">{r.sno}</td>
                    <td className="td">
                      <div className="max-w-[260px] text-[12.5px] font-medium leading-snug text-ink">{r.name}</div>
                      {r.merge_note && <div className="mt-0.5 text-[10px] text-amber-700">Jointly reported row</div>}
                    </td>
                    <td className="td max-w-[170px] truncate text-[12px]">{r.entity ?? '—'}</td>
                    <td className="td">
                      <span className={`chip ${sectionTone(r.section)}`}>{sectionLabel(r.section)}</span>
                    </td>
                    <td className="td max-w-[200px]">
                      <div className="truncate text-[11.5px]" title={r.states.join(', ')}>
                        {r.states.join(', ') || r.states_raw}
                      </div>
                    </td>
                    <td className="td num text-[12px]">{fmtDec(r.authorised_length_km, 1)}</td>
                    <td className="td num text-[12px]">{fmtDec(r.operating_length_km, 1)}</td>
                    <td className="td num text-[12px]">{fmtDec(r.under_construction_length_km, 1)}</td>
                    <td className="td num text-[12px]">
                      {r.capacity_utilisation_pct === null ? (
                        <span className="text-[10.5px] text-muted">unavailable</span>
                      ) : (
                        fmtPct(r.capacity_utilisation_pct)
                      )}
                    </td>
                    <td className="td text-[11.5px] text-muted">{r.target_completion ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-col gap-2 border-t border-line px-4 py-3 text-[11px] text-muted md:flex-row md:items-center md:justify-between">
          <span>
            Showing {sorted.length} rows. Click any row for capacities, utilisation, states and the source page.
          </span>
          <span className="flex flex-wrap gap-3">
            {ngplDoc && <SourceLink href={ngplDoc.url}>NGPL MIS report</SourceLink>}
            {networkDoc && <SourceLink href={networkDoc.url}>Network report</SourceLink>}
          </span>
        </div>
      </Card>

      {selected && <PipelineDrawer selected={selected} onClose={() => setSelected(null)} />}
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

function PipelineDrawer({ selected, onClose }: { selected: { section: string; sno: number }; onClose: () => void }) {
  const { data, loading, error, reload } = useApi<PipelineDetail>(`/pipelines/${selected.section}/${selected.sno}`)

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
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-[560px] flex-col border-l border-line bg-white shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <div className="eyebrow mb-1">NGPL register · source detail</div>
            <h2 className="text-[17px] font-semibold leading-tight text-ink">
              {data?.pipeline.name ?? 'Loading pipeline…'}
            </h2>
            {data && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className={`chip ${sectionTone(data.pipeline.section)}`}>{sectionLabel(data.pipeline.section)}</span>
                <span className="chip border-forest-200 bg-forest-50 text-forest-700">Source-backed</span>
              </div>
            )}
          </div>
          <button className="btn px-2" onClick={onClose} aria-label="Close pipeline detail">
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin">
          {loading ? (
            <Loading label="Loading pipeline record…" />
          ) : error || !data ? (
            <ErrorState message={error ?? 'Pipeline unavailable'} onRetry={reload} />
          ) : (
            <PipelineBody detail={data} />
          )}
        </div>
      </aside>
    </div>
  )
}

function PipelineBody({ detail }: { detail: PipelineDetail }) {
  const p = detail.pipeline
  const fields = [
    { label: 'Entity', value: p.entity ?? 'Unavailable' },
    { label: 'Authorisation date', value: p.authorisation_date ?? 'Unavailable' },
    { label: 'Target completion', value: p.target_completion ?? 'Unavailable' },
    { label: 'State codes in source', value: p.states_raw || 'Unavailable' },
  ]
  const numerics = [
    { label: 'Authorised length', value: p.authorised_length_km, unit: 'km', digits: 1 },
    { label: 'Operating length', value: p.operating_length_km, unit: 'km', digits: 1 },
    { label: 'Under construction', value: p.under_construction_length_km, unit: 'km', digits: 1 },
    { label: 'Authorised capacity', value: p.authorised_capacity_mmscmd, unit: 'MMSCMD', digits: 2 },
    { label: 'Design capacity', value: p.design_capacity_mmscmd, unit: 'MMSCMD', digits: 2 },
    { label: 'Monthly gas supplied', value: p.monthly_gas_supplied_mmscmd, unit: 'MMSCMD', digits: 2 },
    { label: 'Capacity utilisation', value: p.capacity_utilisation_pct, unit: '%', digits: 1 },
    { label: 'Lowered length', value: p.lowered_length_km, unit: 'km', digits: 1 },
    { label: 'Welded length', value: p.welded_length_km, unit: 'km', digits: 1 },
    { label: 'Hydrotested length', value: p.hydrotested_length_km, unit: 'km', digits: 1 },
  ]

  return (
    <div>
      <div className="grid grid-cols-2 gap-px border-b border-line bg-line">
        {fields.map((f) => (
          <div key={f.label} className="bg-white px-4 py-3">
            <div className="text-[10px] uppercase tracking-[0.1em] text-muted">{f.label}</div>
            <div className="mt-1 text-[12px] leading-snug text-ink">{f.value}</div>
          </div>
        ))}
      </div>

      <div className="px-4 py-4">
        <div className="eyebrow mb-2">Reported state names</div>
        <div className="flex flex-wrap gap-1.5">
          {p.states.length === 0 ? (
            <span className="text-[12px] text-muted">No state could be resolved from the source cell: {p.states_raw}</span>
          ) : (
            p.states.map((s) => (
              <span key={s} className="chip border-line bg-paper text-muted">
                {s}
              </span>
            ))
          )}
        </div>
      </div>

      <div className="border-y border-line">
        <div className="grid grid-cols-2 gap-px bg-line">
          {numerics.map((n) => (
            <div key={n.label} className="bg-white px-4 py-3">
              <div className="text-[10px] text-muted">{n.label}</div>
              <div className="mt-0.5 text-[13px] font-medium tabular-nums text-ink">
                {n.value === null || n.value === undefined ? (
                  <span className="text-[11px] font-normal text-muted">Unavailable in source</span>
                ) : (
                  <>
                    {fmtDec(n.value, n.digits)} <span className="text-[10px] font-normal text-muted">{n.unit}</span>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {p.merge_note && (
        <div className="border-b border-line px-4 py-4">
          <InfoNote tone="warn">{p.merge_note}</InfoNote>
        </div>
      )}

      <div className="px-4 py-4">
        <div className="eyebrow mb-2">Provenance</div>
        <div className="rounded-lg border border-line bg-[#f3f6fa] p-3.5">
          <div className="text-[12px] font-medium leading-snug text-ink">{detail.source.title}</div>
          <div className="mt-1 text-[11px] text-muted">
            {detail.source.as_on ? `As on ${detail.source.as_on}` : detail.source.period} · page {p.page} ·
            retrieved {detail.source.retrieved_at}
          </div>
          <div className="mt-2.5">
            <SourceLink href={`${detail.source.url}#page=${p.page}`}>
              Open page {p.page} of source PDF
            </SourceLink>
          </div>
        </div>
      </div>

      <div className="border-t border-line bg-[#f3f6fa] px-4 py-3 text-[10.5px] leading-relaxed text-muted">
        Values are reproduced from the PNGRB register without estimation. A dash in the source is stored as unavailable,
        not zero. No route geometry is available in this report and none is inferred.
      </div>
    </div>
  )
}
