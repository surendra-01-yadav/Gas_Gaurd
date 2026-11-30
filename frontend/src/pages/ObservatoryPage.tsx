import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useApi, type DocumentsResponse, type Overview } from '../api'
import {
  Card,
  CardHead,
  ErrorState,
  InfoNote,
  Loading,
  PageHeader,
  SourceLink,
  StatusBadge,
} from '../components/ui'
import { downloadCsv, fmtInt } from '../format'

type Doc = DocumentsResponse['documents'][number]
type Check = DocumentsResponse['validation'][number]

const DOC_TYPES: Record<string, { label: string; tone: string }> = {
  cgd_monthly: { label: 'CGD monthly', tone: 'border-forest-200 bg-forest-50 text-forest-700' },
  ngpl_monthly: { label: 'NGPL MIS', tone: 'border-teal-200 bg-teal-100 text-teal-700' },
  ngpl_network: { label: 'NGPL network', tone: 'border-amber-200 bg-amber-50 text-amber-700' },
  boundaries: { label: 'Boundaries', tone: 'border-line bg-paper text-muted' },
}

const GAP_LABELS: Record<string, string> = {
  ga_months_missing_png_target: 'GA-months without a printed PNG target',
  ga_months_missing_cng_target: 'GA-months without a printed CNG target',
  ga_months_missing_inchkm_target: 'GA-months without a printed inch-km target',
  gas_without_new_start_date: 'GAs without a new-start date',
  pipeline_capacity_unavailable: 'Pipelines without authorised capacity',
  pipeline_utilisation_unavailable: 'Pipelines without a usable utilisation figure',
  unparsed_state_cell: 'Pipeline rows with an unresolved state cell',
  multi_state_ga_months: 'GA-months covering more than one state',
}

function docTone(status: string): string {
  if (status === 'match' || status === 'parsed' || status === 'normalised' || status === 'normalized')
    return 'border-forest-200 bg-forest-50 text-forest-700'
  if (status === 'discrepancy' || status === 'contains_source_discrepancy')
    return 'border-amber-200 bg-amber-50 text-amber-700'
  return 'border-line bg-paper text-muted'
}

function DocTable({ docs }: { docs: Doc[] }) {
  return (
    <div className="max-h-[460px] overflow-auto scroll-thin">
      <table className="w-full min-w-[980px] border-collapse">
        <thead className="table-head sticky top-0 z-10">
          <tr>
            <th className="th">Type</th>
            <th className="th">Document</th>
            <th className="th">Period / as on</th>
            <th className="th">Retrieved</th>
            <th className="th num">Pages</th>
            <th className="th">Extraction</th>
            <th className="th">Validation</th>
            <th className="th">Source</th>
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => {
            const t = DOC_TYPES[d.doc_type] ?? { label: d.doc_type, tone: 'border-line bg-paper text-muted' }
            return (
              <tr key={d.id} className="border-b border-line/70 last:border-0">
                <td className="td">
                  <span className={`chip ${t.tone}`}>{t.label}</span>
                </td>
                <td className="td max-w-[360px]">
                  <div className="text-[12px] font-medium leading-snug text-ink">{d.title}</div>
                  <div className="mt-0.5 truncate font-mono text-[9.5px] text-muted" title={d.local_path}>
                    {d.local_path}
                  </div>
                </td>
                <td className="td whitespace-nowrap text-[11px] text-muted">{d.as_on ?? d.period ?? '—'}</td>
                <td className="td whitespace-nowrap text-[11px] text-muted">{d.retrieved_at}</td>
                <td className="td num text-[11px]">{d.page_count ?? '—'}</td>
                <td className="td">
                  <span className={`chip ${docTone(d.extraction_status)}`}>{d.extraction_status.replace(/_/g, ' ')}</span>
                </td>
                <td className="td">
                  <span className={`chip ${docTone(d.validation_status)}`}>{d.validation_status.replace(/_/g, ' ')}</span>
                </td>
                <td className="td whitespace-nowrap">
                  <SourceLink href={d.url}>PDF</SourceLink>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function ValidationTable({ checks }: { checks: Check[] }) {
  if (checks.length === 0) {
    return <div className="p-8 text-center text-[12px] text-muted">No checks in this category.</div>
  }
  return (
    <div className="max-h-[540px] overflow-auto scroll-thin">
      <table className="w-full min-w-[980px] border-collapse">
        <thead className="table-head sticky top-0 z-10">
          <tr>
            <th className="th">Check</th>
            <th className="th num">Value A</th>
            <th className="th num">Value B</th>
            <th className="th num">Difference</th>
            <th className="th">Status</th>
            <th className="th">Sources</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr
              key={c.id}
              className={`border-b border-line/70 last:border-0 ${c.status === 'discrepancy' ? 'bg-amber-50/40' : ''}`}
            >
              <td className="td max-w-[430px]">
                <div className="text-[12px] font-medium leading-snug text-ink">{c.label}</div>
                <div className="mt-1 text-[10.5px] leading-relaxed text-muted">{c.detail}</div>
                <div className="mt-1 font-mono text-[9.5px] text-muted/70">{c.check_id}</div>
              </td>
              <td className="td num text-[11.5px]">{fmtInt(c.value_a)}</td>
              <td className="td num text-[11.5px]">{fmtInt(c.value_b)}</td>
              <td className={`td num text-[11.5px] ${c.difference ? 'font-medium text-amber-700' : 'text-muted'}`}>
                {fmtInt(c.difference)} {c.unit}
              </td>
              <td className="td">
                <StatusBadge status={c.status} />
              </td>
              <td className="td max-w-[220px] text-[10px] leading-relaxed text-muted">
                <div>{c.source_a}</div>
                <div className="mt-0.5 text-muted/70">{c.source_b}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function ObservatoryPage() {
  const { data, loading, error, reload } = useApi<DocumentsResponse>('/documents')
  const overviewApi = useApi<Overview>('/overview')
  const { hash } = useLocation()
  const [docFilter, setDocFilter] = useState<'all' | 'cgd_monthly' | 'ngpl' | 'boundaries'>('all')
  const [checkFilter, setCheckFilter] = useState<'all' | 'discrepancy' | 'match'>('all')

  useEffect(() => {
    if (!hash) return
    const el = document.getElementById(hash.slice(1))
    if (!el) return
    const t = setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
    return () => clearTimeout(t)
  }, [hash, data])

  const counts = useMemo(() => {
    if (!data) return { disc: 0, match: 0, records: 0 }
    return {
      disc: data.validation.filter((v) => v.status === 'discrepancy').length,
      match: data.validation.filter((v) => v.status === 'match').length,
      records: data.parse_summary.reduce((s, p) => s + p.records, 0),
    }
  }, [data])

  const docs = useMemo(() => {
    if (!data) return []
    const order: Record<string, number> = { ngpl_monthly: 0, ngpl_network: 1, cgd_monthly: 2, boundaries: 3 }
    return [...data.documents]
      .filter((d) => {
        if (docFilter === 'all') return true
        if (docFilter === 'ngpl') return d.doc_type === 'ngpl_monthly' || d.doc_type === 'ngpl_network'
        return d.doc_type === docFilter
      })
      .sort((a, b) => {
        const byType = (order[a.doc_type] ?? 9) - (order[b.doc_type] ?? 9)
        if (byType !== 0) return byType
        return (b.period ?? b.retrieved_at).localeCompare(a.period ?? a.retrieved_at)
      })
  }, [data, docFilter])

  const checks = useMemo(() => {
    if (!data) return []
    if (checkFilter === 'all') return data.validation
    return data.validation.filter((v) => v.status === checkFilter)
  }, [data, checkFilter])

  if (loading) return <Loading label="Loading source registry and validation log…" />
  if (error || !data) return <ErrorState message={error ?? 'Documents unavailable'} onRetry={reload} />

  const gap = data.validation.find((v) => v.check_id === 'ngpl_authorised_total_cross_document')
  const ngplDoc = data.documents.find((d) => d.doc_type === 'ngpl_monthly')
  const networkDoc = data.documents.find((d) => d.doc_type === 'ngpl_network')
  const ngpl = overviewApi.data?.ngpl
  const gapDocs = [ngplDoc, networkDoc].filter(Boolean) as Doc[]

  const exportValidation = () => {
    downloadCsv('gasguard_validation_log.csv', [
      ['check_id', 'label', 'value_a', 'value_b', 'difference', 'unit', 'status', 'detail', 'source_a', 'source_b'],
      ...data.validation.map((v) => [
        v.check_id,
        v.label,
        v.value_a,
        v.value_b,
        v.difference,
        v.unit,
        v.status,
        v.detail,
        v.source_a,
        v.source_b,
      ]),
    ])
  }

  return (
    <div>
      <PageHeader
        eyebrow="Data observatory"
        title="Sources, validation and known gaps"
        subtitle={`Full provenance: ${data.documents.length} documents, ${data.parse_summary.length} extraction runs, ${data.validation.length} reconciliation checks and every unresolved discrepancy. Nothing imputed.`}
        actions={
          <>
            <button className="btn" onClick={exportValidation}>
              Download validation log
            </button>
            <Link to="/ml" className="btn btn-primary">
              ML research lab
            </Link>
          </>
        }
      />

      <Card id="ngpl-gap" className="scroll-mt-24 overflow-hidden border-amber-300">
        <div className="flex flex-col gap-1 border-b border-amber-200 bg-amber-50 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-amber-700">Known source discrepancy · preserved</div>
            <h2 className="mt-1 text-[19px] font-semibold leading-tight text-amber-900">
              175 km difference in authorised NGPL length
            </h2>
          </div>
          <span className="chip self-start border-amber-300 bg-white text-amber-800">not reconciled</span>
        </div>

        <div className="grid gap-px bg-line md:grid-cols-3">
          <div className="bg-white px-5 py-5">
            <div className="eyebrow">August 2026 MIS header</div>
            <div className="mt-2 text-[30px] font-semibold leading-none tabular-nums text-ink">
              {fmtInt(gap?.value_a ?? ngpl?.authorised_km)}
            </div>
            <div className="mt-1 text-[11px] text-muted">km authorised · as on June 2026</div>
          </div>
          <div className="bg-white px-5 py-5">
            <div className="eyebrow">June 2026 Network report</div>
            <div className="mt-2 text-[30px] font-semibold leading-none tabular-nums text-ink">
              {fmtInt(gap?.value_b ?? ngpl?.network_total_km)}
            </div>
            <div className="mt-1 text-[11px] text-muted">km authorised · same as-on date</div>
          </div>
          <div className="bg-amber-50 px-5 py-5">
            <div className="eyebrow text-amber-700">Difference</div>
            <div className="mt-2 text-[30px] font-semibold leading-none tabular-nums text-amber-800">
              {fmtInt(gap?.difference ?? 175)} km
            </div>
            <div className="mt-1 text-[11px] text-amber-700">left unresolved by design</div>
          </div>
        </div>

        <div className="grid gap-5 px-5 py-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div>
            <p className="text-[12.5px] leading-relaxed text-muted">
              {gap?.detail ??
                'The August 2026 MIS report and the June 2026 network report state different total authorised pipeline lengths for the same as-on date.'}
            </p>
            {ngpl && (
              <div className="mt-3 grid gap-2 text-[11.5px] text-muted sm:grid-cols-2">
                <div className="rounded-md border border-line bg-[#f3f6fa] px-3 py-2">
                  Register common carrier <span className="font-medium text-ink">{fmtInt(ngpl.register_authorised_km)} km</span>
                </div>
                <div className="rounded-md border border-line bg-[#f3f6fa] px-3 py-2">
                  Tie-in <span className="font-medium text-ink">{fmtInt(ngpl.tiein_km)} km</span> + dedicated{' '}
                  <span className="font-medium text-ink">{fmtInt(ngpl.dedicated_km)} km</span>
                </div>
              </div>
            )}
            <div className="mt-4 rounded-lg border border-forest-200 bg-forest-50 px-4 py-3 text-[11.5px] leading-relaxed text-forest-800">
              <span className="font-semibold">What was not done.</span> Neither total was adjusted, no pipeline was
              reclassified, and the two figures were not averaged. The platform reports 34,978 km where the MIS header
              is the cited source and 34,803 km where the network report is cited.
            </div>
          </div>
          <div>
            <div className="eyebrow mb-2">Primary documents</div>
            <div className="space-y-2">
              {gapDocs.map((d) => (
                <div key={d.id} className="rounded-lg border border-line p-3">
                  <div className="text-[11.5px] font-medium leading-snug text-ink">{d.title}</div>
                  <div className="mt-1 text-[10.5px] text-muted">
                    {d.as_on ?? d.period} · retrieved {d.retrieved_at}
                  </div>
                  <div className="mt-2">
                    <SourceLink href={d.url}>Open source PDF</SourceLink>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Card>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Source documents', value: data.documents.length, note: 'CGD, NGPL and boundaries' },
          { label: 'GA-month records', value: counts.records, note: 'each with a source page' },
          { label: 'Validation checks', value: data.validation.length, note: 'automated at build time' },
          { label: 'Discrepancy notes', value: counts.disc, note: `${counts.match} clean matches` },
        ].map((s) => (
          <Card key={s.label} className="p-5">
            <div className="eyebrow">{s.label}</div>
            <div className="mt-2 text-[28px] font-semibold leading-none tabular-nums text-ink">{fmtInt(s.value)}</div>
            <div className="mt-1.5 text-[10.5px] text-muted">{s.note}</div>
          </Card>
        ))}
      </div>

      <Card className="mt-5">
        <CardHead
          title="Source document registry"
          hint="Every PDF used, its retrieval date, extraction status and live PNGRB link"
          right={
            <div className="flex flex-wrap justify-end gap-1">
              {[
                { key: 'all', label: 'All' },
                { key: 'cgd_monthly', label: 'CGD' },
                { key: 'ngpl', label: 'NGPL' },
                { key: 'boundaries', label: 'Boundaries' },
              ].map((f) => (
                <button
                  key={f.key}
                  onClick={() => setDocFilter(f.key as typeof docFilter)}
                  className={`rounded-md border px-2 py-1 text-[10.5px] font-medium ${
                    docFilter === f.key ? 'border-forest-700 bg-forest-700 text-white' : 'border-line text-muted'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          }
        />
        <DocTable docs={docs} />
        <div className="border-t border-line px-4 py-3 text-[11px] text-muted">
          Showing {docs.length} of {data.documents.length} documents. Local paths are stored with the database but are
          not linked from the browser.
        </div>
      </Card>

      <Card className="mt-5">
        <CardHead
          title="Validation and reconciliation log"
          hint="Printed totals compared with parsed row sums and cross-document checks"
          right={
            <div className="flex flex-wrap justify-end gap-1">
              {[
                { key: 'all', label: `All ${data.validation.length}` },
                { key: 'discrepancy', label: `Discrepancy ${counts.disc}` },
                { key: 'match', label: `Match ${counts.match}` },
              ].map((f) => (
                <button
                  key={f.key}
                  onClick={() => setCheckFilter(f.key as typeof checkFilter)}
                  className={`rounded-md border px-2 py-1 text-[10.5px] font-medium ${
                    checkFilter === f.key ? 'border-forest-700 bg-forest-700 text-white' : 'border-line text-muted'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          }
        />
        <ValidationTable checks={checks} />
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2">
          <CardHead
            title="CGD report reconciliation"
            hint="Published totals versus sums of parsed GA rows, per monthly report"
          />
          <div className="max-h-[420px] overflow-auto scroll-thin">
            <table className="w-full min-w-[900px] border-collapse">
              <thead className="table-head sticky top-0 z-10">
                <tr>
                  <th className="th">Report</th>
                  <th className="th num">Rows</th>
                  <th className="th num">PNG pub.</th>
                  <th className="th num">PNG sum</th>
                  <th className="th num">CNG pub.</th>
                  <th className="th num">CNG sum</th>
                  <th className="th num">Inch-km pub.</th>
                  <th className="th num">Inch-km sum</th>
                  <th className="th num">Δ inch-km</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody>
                {[...data.parse_summary]
                  .sort((a, b) => b.period.localeCompare(a.period))
                  .map((p) => {
                    const diff =
                      p.sums.inchkm_achieved !== undefined && p.published.inchkm_achieved !== null
                        ? p.sums.inchkm_achieved - (p.published.inchkm_achieved as number)
                        : null
                    const clean = diff === 0 && p.errors.length === 0
                    return (
                      <tr key={p.period} className="border-b border-line/70 last:border-0">
                        <td className="td whitespace-nowrap text-[11px] font-medium text-ink">{p.period}</td>
                        <td className="td num text-[11px]">{p.records}</td>
                        <td className="td num text-[11px]">{fmtInt(p.published.png_achieved)}</td>
                        <td className="td num text-[11px]">{fmtInt(p.sums.png_achieved)}</td>
                        <td className="td num text-[11px]">{fmtInt(p.published.cng_achieved)}</td>
                        <td className="td num text-[11px]">{fmtInt(p.sums.cng_achieved)}</td>
                        <td className="td num text-[11px]">{fmtInt(p.published.inchkm_achieved)}</td>
                        <td className="td num text-[11px]">{fmtInt(p.sums.inchkm_achieved)}</td>
                        <td className={`td num text-[11px] ${diff ? 'font-medium text-amber-700' : 'text-muted'}`}>
                          {fmtInt(diff)}
                        </td>
                        <td className="td">
                          <span className={`chip ${clean ? 'border-forest-200 bg-forest-50 text-forest-700' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
                            {clean ? 'match' : 'discrepancy'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-4 py-3 text-[11px] leading-relaxed text-muted">
            PNG and CNG totals reconcile exactly in all 30 reports. The printed inch-km total differs from the sum of GA
            rows by 1–9 inch-km in every report; the printed total is used for headline KPIs and the difference is
            shown here.
          </div>
        </Card>

        <Card>
          <CardHead title="Known data gaps" hint="Unavailable values are labelled, never filled" />
          <div className="grid grid-cols-1 gap-px bg-line sm:grid-cols-2 lg:grid-cols-1">
            {Object.entries(data.gaps).map(([key, value]) => (
              <div key={key} className="bg-white px-4 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[11px] leading-snug text-muted">{GAP_LABELS[key] ?? key.replace(/_/g, ' ')}</span>
                  <span className="shrink-0 font-mono text-[13px] font-medium tabular-nums text-ink">{fmtInt(value)}</span>
                </div>
              </div>
            ))}
          </div>
          <div className="border-t border-line bg-[#f3f6fa] px-4 py-3 text-[10.5px] leading-relaxed text-muted">
            Counts describe source omissions or attribution characteristics, not errors introduced by extraction. Where a
            target is not printed, the dashboard shows “unavailable”.
          </div>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHead title="Methodology" hint="How the tables were read and normalised" />
          <ol className="space-y-3 p-5">
            {data.methodology.map((m, i) => (
              <li key={m} className="flex gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-forest-50 font-mono text-[9.5px] text-forest-700">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span className="text-[11.5px] leading-relaxed text-muted">{m}</span>
              </li>
            ))}
          </ol>
        </Card>

        <Card>
          <CardHead title="Extraction runs" hint="One run per source document, recorded at build time" />
          <div className="max-h-[360px] overflow-auto scroll-thin">
            <table className="w-full min-w-[520px] border-collapse">
              <thead className="table-head sticky top-0 z-10">
                <tr>
                  <th className="th num">Run</th>
                  <th className="th">Script</th>
                  <th className="th num">Doc</th>
                  <th className="th num">Records</th>
                  <th className="th">Run at</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id} className="border-b border-line/70 last:border-0">
                    <td className="td num text-[10.5px] text-muted">{r.id}</td>
                    <td className="td max-w-[180px] truncate text-[10.5px]" title={r.notes}>
                      {r.script}
                    </td>
                    <td className="td num text-[10.5px]">{r.source_document_id}</td>
                    <td className="td num text-[10.5px]">{fmtInt(r.records)}</td>
                    <td className="td whitespace-nowrap text-[10px] text-muted">{r.run_at.replace('T', ' ')}</td>
                    <td className="td">
                      <span className={`chip ${docTone(r.status)}`}>{r.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <div className="mt-5">
        <InfoNote>
          <span className="font-medium text-ink">Provenance rule.</span> Each visible fact traces to a stored source
          document and page. The database keeps the raw extraction run, the parsed row and the validation result
          together, so any discrepancy can be inspected rather than silently smoothed.
        </InfoNote>
      </div>
    </div>
  )
}
