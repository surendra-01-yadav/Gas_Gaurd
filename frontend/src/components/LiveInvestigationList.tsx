import { Link } from 'react-router-dom'
import { useApi } from '../api'
import { fmtUtc, type LiveListItem } from '../live/types'

const STATUS_LABEL: Record<string, string> = {
  ENHANCEMENT_DETECTED: 'Enhancement detected',
  MODEL_ANOMALY_NO_ENHANCEMENT: 'Model anomaly · no enhancement',
  NO_ENHANCEMENT_DETECTED: 'No anomaly detected',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
  LIVE_DATA_UNAVAILABLE: 'Insufficient evidence · data unavailable',
}

/** Live (Pipeline B) investigations, shown beside — never merged with — historical ones. */
export default function LiveInvestigationList({ reports = false, limit = 12 }: { reports?: boolean; limit?: number }) {
  const { data, error } = useApi<{ investigations: LiveListItem[] }>(`/live/investigations?limit=${limit}`)
  const items = data?.investigations ?? []
  return (
    <section className="card mb-5 overflow-hidden" data-testid="live-investigation-list">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="chip border-emerald-300 bg-emerald-50 font-mono text-[9px] uppercase text-emerald-800">Live</span>
          <span className="text-[13px] font-semibold text-ink">{reports ? 'Live investigation reports' : 'Live investigations'}</span>
          <span className="text-[10.5px] text-muted">newest satellite observations · Pipeline B</span>
        </div>
        <Link to="/live" className="btn h-7 px-2.5 text-[10.5px]">Open live investigation</Link>
      </div>
      {error && <div className="px-4 py-3 text-[11.5px] text-critical">{error}</div>}
      {!error && items.length === 0 && <div className="px-4 py-3 text-[11.5px] text-muted">No live investigations yet.</div>}
      <ul className="divide-y divide-line">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[11.5px]">
            <div className="min-w-0">
              <Link to={`/live?id=${encodeURIComponent(i.id)}`} className="font-medium text-ink hover:underline">{i.aoi_label}</Link>
              <div className="font-mono text-[9.5px] text-muted">
                {i.id} · {STATUS_LABEL[i.status] ?? i.status} · {i.freshness} · acquired {fmtUtc(i.observation_time)}
              </div>
            </div>
            {reports && (
              <a className="btn h-7 px-2.5 text-[10.5px]" href={`/api/live/investigations/${encodeURIComponent(i.id)}/report`} target="_blank" rel="noreferrer">
                LIVE PDF
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
