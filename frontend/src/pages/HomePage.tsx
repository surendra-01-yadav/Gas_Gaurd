import { Link } from 'react-router-dom'
import {
  useApi,
  type InfrastructureTypesResponse,
  type InvestigationListResponse,
  type SourcesResponse,
} from '../api'
import { useMeta } from '../components/Shell'
import { InfraGlyph, ModeBadge, RiskBadge, formatWhen, investigationStatusLabel } from '../components/investigation'
import { EmptyState, Loading } from '../components/ui'
import PlatformOverview from '../components/PlatformOverview'

const GAS_LABELS: Record<string, string> = {
  methane: 'CH4',
  propane: 'C3H8',
  butane: 'C4H10',
  hydrogen_sulphide: 'H2S',
  carbon_monoxide: 'CO',
  oxygen: 'O2',
  hydrogen: 'H2',
  ammonia: 'NH3',
  carbon_dioxide: 'CO2',
}

export default function HomePage() {
  const meta = useMeta()
  const infraApi = useApi<InfrastructureTypesResponse>('/infrastructure/types')
  const recentApi = useApi<InvestigationListResponse>('/investigations?limit=4')
  const sourcesApi = useApi<SourcesResponse>('/sources')

  if (infraApi.loading) return <Loading label="Loading investigation workspace…" />

  const types = infraApi.data?.types ?? []
  const gases = infraApi.data?.gases ?? {}
  const recent = recentApi.data?.investigations ?? []
  const sourceCounts = sourcesApi.data
    ? {
        real: sourcesApi.data.real.length,
        demo: sourcesApi.data.demonstration.length,
        planned: sourcesApi.data.planned.length,
      }
    : null

  return (
    <div>
      <PlatformOverview />
      <section className="overflow-hidden rounded-xl border border-line bg-white">
        <div className="grid gap-6 p-5 lg:grid-cols-[1.35fr_1fr] lg:items-center">
          <div>
            <div className="eyebrow mb-2">Methane · gas infrastructure context</div>
            <h2 className="max-w-[520px] text-[20px] font-semibold leading-[1.15] tracking-[-0.02em] text-ink md:text-[22px]">
              Investigate atmospheric methane anomalies near gas infrastructure.
            </h2>
            <p className="mt-2.5 max-w-[520px] text-[11.5px] leading-relaxed text-muted">
              Multi-infrastructure workspace for natural gas, LPG, sewer, industrial, biogas and landfill systems.
              Findings state source, window, quality and limitations — potential anomalies, never confirmed leaks.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Link to="/investigate" className="btn btn-primary h-9 px-3.5 text-[12px]">
                Start an investigation <span aria-hidden>→</span>
              </Link>
              <Link to="/sources" className="btn h-9 px-3.5 text-[12px]">
                Data sources
              </Link>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-line bg-[#f3f6fa] p-4">
              <div className="eyebrow">Reporting period</div>
              <div className="mt-1.5 text-[19px] font-semibold text-ink">{meta.latest_label}</div>
              <div className="mt-1 text-[11px] text-muted">
                {meta.freshness.days_since_period_end} days since period end
              </div>
            </div>
            <div className="rounded-xl border border-line bg-[#f3f6fa] p-4">
              <div className="eyebrow">GA-month records</div>
              <div className="mt-1.5 text-[19px] font-semibold text-ink">
                {meta.counts.cgd_records.toLocaleString('en-IN')}
              </div>
              <div className="mt-1 text-[11px] text-muted">{meta.counts.gas} geographical areas</div>
            </div>
            <div className="rounded-xl border border-line bg-[#f3f6fa] p-4">
              <div className="eyebrow">Infrastructure categories</div>
              <div className="mt-1.5 text-[19px] font-semibold text-ink">{types.length}</div>
              <div className="mt-1 text-[11px] text-muted">Each with gas-specific logic</div>
            </div>
            <div className="rounded-xl border border-line bg-[#f3f6fa] p-4">
              <div className="eyebrow">Data source registry</div>
              <div className="mt-1.5 text-[19px] font-semibold text-ink">
                {sourceCounts ? `${sourceCounts.real} real · ${sourceCounts.demo} demo` : '—'}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                {sourceCounts ? `${sourceCounts.planned} integrations planned` : 'Source status unavailable'}
              </div>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line bg-[#fbfcfa] px-5 py-2 font-mono text-[9.5px] text-muted">
          <span>No route geometry invented</span>
          <span>No fabricated sensor readings</span>
          <span>No accident or leak prediction</span>
        </div>
      </section>

      <section className="mt-6">
        <div className="mb-2 flex items-end justify-between gap-3">
          <h2 className="text-[14px] font-semibold tracking-tight text-ink">Infrastructure categories</h2>
          <Link to="/investigate" className="text-[11px] font-medium text-forest-700">
            Open workspace
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {types.map((t) => (
            <Link
              key={t.code}
              to={`/investigate?infra=${t.code}`}
              className="group flex flex-col rounded-xl border border-line bg-white p-4 transition-colors hover:border-forest-300 hover:bg-forest-50/40"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-[#f3f6fa] text-forest-700">
                  <InfraGlyph code={t.code} />
                </span>
                <span className="text-muted transition-transform group-hover:translate-x-0.5" aria-hidden>
                  →
                </span>
              </div>
              <div className="mt-3 text-[13.5px] font-semibold text-ink">{t.name}</div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{t.description}</p>
              <div className="mt-3 flex flex-wrap gap-1">
                {t.gases.map((g) => (
                  <span key={g} className="chip border-line bg-white text-[10px] text-muted">
                    {GAS_LABELS[g] ?? gases[g]?.formula ?? g}
                  </span>
                ))}
              </div>
            </Link>
          ))}
        </div>
      </section>

      <div className="mt-6 grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <section className="card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
            <h2 className="text-[13px] font-semibold text-ink">Recent investigations</h2>
            <Link to="/analysis" className="text-[11px] font-medium text-forest-700">
              View all
            </Link>
          </div>
          {recentApi.loading ? (
            <Loading label="Loading investigation records…" />
          ) : recent.length === 0 ? (
            <EmptyState
              title="No investigations recorded yet"
              body="Choose an infrastructure category, select a verified state, GA or map point, and start an investigation. Real selections with no hazard evidence are recorded as evidence gaps."
            />
          ) : (
            <div className="divide-y divide-line">
              {recent.map((inv) => (
                <Link key={inv.id} to={`/analysis/${inv.id}`} className="block px-5 py-3.5 hover:bg-paper/70">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12.5px] font-semibold text-ink">{inv.infrastructure_name}</span>
                    <span className="text-[11px] text-muted">·</span>
                    <span className="truncate text-[12px] text-muted">{inv.location_label}</span>
                    <span className="ml-auto flex items-center gap-1.5">
                      <ModeBadge mode={inv.evidence_mode} />
                      {inv.summary?.max_risk ? (
                        <RiskBadge level={inv.summary.max_risk} />
                      ) : (
                        <span className="chip border-line bg-paper text-muted">Evidence gap</span>
                      )}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-muted">
                    <span className="font-mono">{inv.id}</span>
                    <span>·</span>
                    <span>{formatWhen(inv.created_at)}</span>
                    <span>·</span>
                    <span>{investigationStatusLabel(inv.status)}</span>
                    <span>·</span>
                    <span>{inv.summary?.finding_count ?? 0} findings</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="card overflow-hidden">
          <div className="border-b border-line px-4 py-2.5">
            <h2 className="text-[13px] font-semibold text-ink">PNGRB evidence base</h2>
          </div>
          <div className="divide-y divide-line">
            {[
              { to: '/national', label: 'National Overview', body: 'Reported PNG, CNG and NGPL totals' },
              { to: '/gis', label: 'GIS Explorer', body: 'State-level infrastructure totals' },
              { to: '/cgd', label: 'CGD Intelligence', body: '30 months of GA records' },
              { to: '/ngpl', label: 'NGPL Register', body: '37 pipelines, 175 km gap preserved' },
              { to: '/analytics', label: 'Infrastructure Analytics', body: 'Trends, shares and utilisation' },
              { to: '/data', label: 'Data Observatory', body: 'Sources, validation and parse runs' },
              { to: '/ml', label: 'ML Research Lab', body: 'Experimental trend baseline, clearly limited' },
            ].map((item) => (
              <Link key={item.to} to={item.to} className="flex items-center justify-between gap-3 px-5 py-2.5 hover:bg-paper/70">
                <div>
                  <div className="text-[12.5px] font-medium text-ink">{item.label}</div>
                  <div className="text-[10.5px] text-muted">{item.body}</div>
                </div>
                <span className="text-muted" aria-hidden>
                  →
                </span>
              </Link>
            ))}
          </div>
        </section>
      </div>

      <p className="mt-5 max-w-4xl text-[10px] leading-relaxed text-muted">
        An anomaly is not proof of a leak. Field verification with certified instruments and site emergency procedures
        always take precedence.
      </p>
    </div>
  )
}
