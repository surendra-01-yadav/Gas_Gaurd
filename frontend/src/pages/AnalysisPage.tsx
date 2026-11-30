import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import LiveInvestigationList from '../components/LiveInvestigationList'
import { useApi, type InvestigationListResponse } from '../api'
import { ModeBadge, RiskBadge, formatWhen, investigationStatusLabel } from '../components/investigation'
import { EmptyState, Loading } from '../components/ui'

type Filter = 'all' | 'real' | 'demo'

export default function AnalysisPage() {
  const [params, setParams] = useSearchParams()
  const filter = (params.get('mode') as Filter) ?? 'all'
  const path = `/investigations?limit=100${filter === 'all' ? '' : `&mode=${filter}`}`
  const api = useApi<InvestigationListResponse>(path)
  const [query, setQuery] = useState('')

  const setFilter = (next: Filter) => {
    const p = new URLSearchParams(params)
    if (next === 'all') p.delete('mode')
    else p.set('mode', next)
    setParams(p, { replace: true })
  }

  const investigations = (api.data?.investigations ?? []).filter((inv) => {
    const term = query.trim().toLowerCase()
    if (!term) return true
    return [inv.id, inv.infrastructure_name, inv.location_label, inv.gas_name, inv.ga_name, inv.state]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(term))
  })

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="eyebrow mb-1">Investigations · Pipeline A</div>
          <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">Stored analyses</h1>
          <p className="mt-1 text-[11px] text-muted">
            <span className="chip mr-1 border-violet-300 bg-violet-50 font-mono text-[9px] uppercase text-violet-800">Historical</span>
            Scored from the stored 2024–2025 archive. These are not live detections — use{' '}
            <Link to="/live" className="underline">Live Investigation</Link> for the newest observations.
          </p>
        </div>
        <div className="flex gap-2">
          <Link to="/workspace" className="btn h-8 px-3 text-[11px]">Search, compare &amp; archive →</Link>
          <Link to="/investigate" className="btn btn-primary h-8 px-3 text-[11px]">
            New investigation
          </Link>
        </div>
      </div>

      <LiveInvestigationList />
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-lg border border-line bg-white p-0.5">
          {(['all', 'real', 'demo'] as const).map((key) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`rounded-md px-2.5 py-1.5 text-[11px] font-medium ${
                filter === key ? 'bg-forest-700 text-white' : 'text-muted hover:text-ink'
              }`}
            >
              {key === 'all' ? 'All' : key === 'real' ? 'Real' : 'Demo'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {api.data && (
            <span className="font-mono text-[10px] text-muted">
              {api.data.counts.total} · {api.data.counts.real} real · {api.data.counts.demo} demo
            </span>
          )}
          <input
            className="input h-8 w-full max-w-[240px] text-[11.5px]"
            placeholder="Filter investigations…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {api.loading ? (
        <Loading label="Loading investigations…" />
      ) : api.error ? (
        <div className="card p-6 text-[12.5px] text-critical">{api.error}</div>
      ) : investigations.length === 0 ? (
        <div className="card">
          <EmptyState
            title={query ? 'No match' : 'No investigations yet'}
            body={query ? 'Clear the filter.' : 'Select an area on the globe to run the first investigation.'}
          />
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="hidden grid-cols-[1fr_1.6fr_0.9fr_0.7fr_0.8fr_0.8fr_28px] gap-3 border-b border-line bg-[#f3f6fa] px-4 py-2 font-mono text-[9px] uppercase tracking-[0.1em] text-muted lg:grid">
            <span>ID</span>
            <span>Infrastructure / location</span>
            <span>Recorded</span>
            <span>Evidence</span>
            <span>Risk</span>
            <span>Findings</span>
            <span />
          </div>
          <div className="divide-y divide-line">
            {investigations.map((inv) => (
              <Link
                key={inv.id}
                to={`/analysis/${inv.id}`}
                className="grid gap-1.5 px-4 py-2.5 hover:bg-paper/70 lg:grid-cols-[1fr_1.6fr_0.9fr_0.7fr_0.8fr_0.8fr_28px] lg:items-center lg:gap-3"
              >
                <div>
                  <div className="font-mono text-[10px] text-ink">{inv.id}</div>
                  <div className="text-[9.5px] text-muted">{investigationStatusLabel(inv.status)}</div>
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-medium text-ink">
                    {inv.gas_name} · {inv.infrastructure_name} context
                  </div>
                  <div className="truncate text-[10px] text-muted">{inv.location_label}</div>
                </div>
                <div className="text-[10.5px] text-muted">{formatWhen(inv.created_at)}</div>
                <div>
                  <ModeBadge mode={inv.evidence_mode} />
                </div>
                <div>
                  {inv.summary?.max_risk ? (
                    <RiskBadge level={inv.summary.max_risk} />
                  ) : (
                    <span className="chip border-line bg-paper text-muted">Gap</span>
                  )}
                </div>
                <div className="font-mono text-[10.5px] text-muted">
                  {inv.summary?.finding_count ?? 0} findings
                  <span className="block text-[9.5px]">{inv.summary?.observation_count ?? 0} obs</span>
                </div>
                <div className="hidden text-right text-muted lg:block" aria-hidden>
                  →
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      <p className="mt-3 text-[10px] text-muted">
        Risk bands are a threshold comparison, not a certified safety limit. No priority is assigned automatically.
      </p>
    </div>
  )
}
