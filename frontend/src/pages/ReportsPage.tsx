import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Download, Eye, FileText, Radar, History as HistoryIcon, ExternalLink } from 'lucide-react'
import { useApi, type InvestigationListResponse, type ReportsResponse } from '../api'
import { ModeBadge, formatWhen } from '../components/investigation'
import { EmptyState } from '../components/ui'
import { Modal, SearchField, Segmented, Skeleton, StatusPill, type StatusTone } from '../components/glass'
import { fmtUtc, type LiveListItem } from '../live/types'

const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  ENHANCEMENT_DETECTED: { label: 'Higher-than-normal gas found', tone: 'warn' },
  MODEL_ANOMALY_NO_ENHANCEMENT: { label: 'Computer flag only · gas not higher', tone: 'info' },
  NO_ENHANCEMENT_DETECTED: { label: 'Nothing unusual found', tone: 'ok' },
  INSUFFICIENT_EVIDENCE: { label: 'Not enough data to tell', tone: 'idle' },
  LIVE_DATA_UNAVAILABLE: { label: 'No new satellite data', tone: 'error' },
}

type Preview = { title: string; url: string } | null

/** The API serves reports as attachments; the preview loads the bytes and shows them from a local blob URL. */
function PdfPreview({ url, title }: { url: string; title: string }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    let made: string | null = null
    setBlobUrl(null)
    setErr(null)
    fetch(url)
      .then(async (r) => {
        if (!r.ok) throw new Error(`Report request failed (HTTP ${r.status})`)
        const b = await r.blob()
        if (!alive) return
        made = URL.createObjectURL(new Blob([b], { type: 'application/pdf' }))
        setBlobUrl(made)
      })
      .catch((e) => alive && setErr(String(e?.message ?? e)))
    return () => {
      alive = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [url])
  if (err) return <div className="flex h-[68vh] items-center justify-center rounded-lg border border-line text-[12.5px] text-critical">{err}</div>
  if (!blobUrl) return <Skeleton className="h-[68vh] w-full rounded-lg" />
  return <iframe title={`Report preview: ${title}`} src={blobUrl} className="h-[68vh] w-full rounded-lg border border-line bg-white" />
}

function TableSkeleton() {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  )
}

export default function ReportsPage() {
  const [tab, setTab] = useState<'live' | 'archive'>('live')
  const [q, setQ] = useState('')
  const [preview, setPreview] = useState<Preview>(null)
  const liveApi = useApi<{ investigations: LiveListItem[] }>('/live/investigations?limit=100')
  const reportsApi = useApi<ReportsResponse>('/reports')
  const invApi = useApi<InvestigationListResponse>('/investigations?limit=100')

  const needle = q.trim().toLowerCase()
  const live = useMemo(
    () =>
      (liveApi.data?.investigations ?? []).filter(
        (i) => !needle || `${i.aoi_label} ${i.id} ${i.pollutant ?? 'CH4'} ${STATUS[i.status]?.label ?? i.status}`.toLowerCase().includes(needle),
      ),
    [liveApi.data, needle],
  )
  const reports = reportsApi.data?.reports ?? []
  const archive = reports.filter(
    (r) => !needle || `${r.report_ref} ${r.location_label} ${r.gas_name ?? ''} ${r.investigation_id}`.toLowerCase().includes(needle),
  )
  const reportInvIds = new Set(reports.map((r) => r.investigation_id))
  const missing = (invApi.data?.investigations ?? []).filter((inv) => !reportInvIds.has(inv.id))

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Reports</h1>
          <p className="mt-1 text-[12.5px] text-muted">PDF records of live and archive investigations. Preview in place or download.</p>
        </div>
        <Link to="/investigations" className="btn btn-primary no-underline hover:no-underline">
          <Radar size={15} aria-hidden /> New investigation
        </Link>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          ariaLabel="Report type"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'live', label: <span className="flex items-center gap-1.5"><Radar size={13} aria-hidden />Live <span className="text-muted">{liveApi.data ? liveApi.data.investigations.length : ''}</span></span> },
            { value: 'archive', label: <span className="flex items-center gap-1.5"><HistoryIcon size={13} aria-hidden />Archive <span className="text-muted">{reports.length || ''}</span></span> },
          ]}
        />
        <SearchField value={q} onChange={setQ} placeholder="Filter by area, ID or status" className="w-full max-w-[320px]" />
      </div>

      {tab === 'live' ? (
        <section className="card overflow-hidden" data-testid="live-investigation-list">
          {liveApi.loading && !liveApi.data ? (
            <TableSkeleton />
          ) : liveApi.error ? (
            <div className="px-4 py-3 text-[12.5px] text-critical">{liveApi.error}</div>
          ) : live.length === 0 ? (
            <EmptyState title={needle ? 'No reports match' : 'No live investigations yet'} body={needle ? 'Change the filter.' : 'Run an investigation to generate its report.'} />
          ) : (
            <div className="relative overflow-x-auto scroll-thin">
              <table className="w-full min-w-[720px]">
                <thead className="table-head">
                  <tr>
                    <th className="th">Area</th>
                    <th className="th">Gas</th>
                    <th className="th">Result</th>
                    <th className="th">Acquired</th>
                    <th className="th text-right">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {live.map((i) => {
                    const st = STATUS[i.status] ?? { label: i.status, tone: 'idle' as StatusTone }
                    const url = `/api/live/investigations/${encodeURIComponent(i.id)}/report`
                    return (
                      <tr key={i.id} className="transition-colors hover:bg-mist/40">
                        <td className="td">
                          <Link to={`/live?id=${encodeURIComponent(i.id)}`} className="font-medium text-ink no-underline hover:text-forest-700">
                            {i.aoi_label}
                          </Link>
                          <div className="font-mono text-[10.5px] text-muted">{i.id}</div>
                        </td>
                        <td className="td text-[12.5px]">{i.pollutant ?? 'CH4'}</td>
                        <td className="td">
                          <StatusPill tone={st.tone}>{st.label}</StatusPill>
                          <span className="ml-1.5 text-[11px] text-muted">{i.freshness}</span>
                        </td>
                        <td className="td whitespace-nowrap text-[12px] text-muted">{fmtUtc(i.observation_time)}</td>
                        <td className="td">
                          <div className="flex items-center justify-end gap-1">
                            <button type="button" className="icon-btn h-8 w-8" aria-label={`Preview report for ${i.aoi_label}`} title="Preview" onClick={() => setPreview({ title: `${i.aoi_label} · ${i.id}`, url })}>
                              <Eye size={16} />
                            </button>
                            <a className="btn relative h-8 px-2.5 text-[12px] no-underline hover:no-underline" href={url} target="_blank" rel="noreferrer">
                              <Download size={14} aria-hidden />
                              PDF<span className="sr-only"> — download LIVE PDF report</span>
                            </a>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <>
          <section className="card overflow-hidden">
            {reportsApi.loading ? (
              <TableSkeleton />
            ) : reportsApi.error ? (
              <div className="p-6 text-[12.5px] text-critical">{reportsApi.error}</div>
            ) : archive.length === 0 ? (
              <EmptyState title={needle ? 'No reports match' : 'No archive reports yet'} body={needle ? 'Change the filter.' : 'Open an archive investigation and generate a PDF report.'} />
            ) : (
              <div className="overflow-x-auto scroll-thin">
                <table className="w-full min-w-[760px]">
                  <thead className="table-head">
                    <tr>
                      <th className="th">Report</th>
                      <th className="th">Investigation</th>
                      <th className="th">Location</th>
                      <th className="th">Generated</th>
                      <th className="th">Mode</th>
                      <th className="th text-right">PDF</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/70">
                    {archive.map((r) => (
                      <tr key={r.id} className="transition-colors hover:bg-mist/40">
                        <td className="td">
                          <div className="flex items-center gap-2">
                            <FileText size={15} className="shrink-0 text-muted" aria-hidden />
                            <div>
                              <div className="font-mono text-[11.5px] text-ink">{r.report_ref}</div>
                              <div className="text-[11px] text-muted">{Math.round(r.size_bytes / 1024)} KB</div>
                            </div>
                          </div>
                        </td>
                        <td className="td">
                          <Link to={`/analysis/${r.investigation_id}`} className="font-medium text-ink no-underline hover:text-forest-700">
                            {r.gas_name ?? '—'} · {r.infrastructure_name} context
                          </Link>
                          <div className="font-mono text-[10.5px] text-muted">{r.investigation_id}</div>
                        </td>
                        <td className="td text-[12px] text-muted">{r.location_label}</td>
                        <td className="td whitespace-nowrap text-[12px] text-muted">{formatWhen(r.generated_at)}</td>
                        <td className="td">
                          <span className="mr-1 inline-flex rounded-md bg-violet-50 px-1.5 py-0.5 text-[10.5px] font-semibold uppercase text-violet-700">Historical</span>
                          <ModeBadge mode={r.is_demo ? 'demo' : 'real'} />
                        </td>
                        <td className="td">
                          <div className="flex items-center justify-end gap-1">
                            <button type="button" className="icon-btn h-8 w-8" aria-label={`Preview ${r.report_ref}`} title="Preview" onClick={() => setPreview({ title: r.report_ref, url: r.download_url })}>
                              <Eye size={16} />
                            </button>
                            <a className="btn h-8 px-2.5 text-[12px] no-underline hover:no-underline" href={r.download_url} target="_blank" rel="noreferrer">
                              <Download size={14} aria-hidden /> PDF
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {missing.length > 0 && (
            <details className="card mt-3 overflow-hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-[12.5px] font-medium text-ink">
                <span>Archive investigations without a report</span>
                <span className="text-[11.5px] text-muted">{missing.length} · expand</span>
              </summary>
              <div className="divide-y divide-line border-t border-line">
                {missing.map((inv) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[10.5px] text-muted">{inv.id}</span>
                        <span className="text-[12px] font-medium text-ink">{inv.infrastructure_name}</span>
                        <ModeBadge mode={inv.evidence_mode} />
                      </div>
                      <div className="truncate text-[11px] text-muted">{inv.location_label}</div>
                    </div>
                    <Link to={`/analysis/${inv.id}`} className="btn h-8 px-2.5 text-[12px] no-underline hover:no-underline">
                      Open
                    </Link>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}

      <p className="mt-3 text-[11px] text-muted">
        Reports are investigation records, not safety certifications. Demonstration reports are watermarked.
      </p>

      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.title ?? ''} width={880}>
        {preview && (
          <div>
            <PdfPreview url={preview.url} title={preview.title} />
            <div className="mt-3 flex justify-end gap-2">
              <a className="btn no-underline hover:no-underline" href={preview.url} target="_blank" rel="noreferrer">
                <ExternalLink size={14} aria-hidden /> Open in new tab
              </a>
              <a className="btn btn-primary no-underline hover:no-underline" href={preview.url} download>
                <Download size={14} aria-hidden /> Download
              </a>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
