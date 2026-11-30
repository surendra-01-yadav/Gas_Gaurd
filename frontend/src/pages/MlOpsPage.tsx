import { useMemo } from 'react'
import { useApi } from '../api'
import { ErrorState, Loading } from '../components/ui'

// Model governance: registry lifecycle, experiments (with their real results), ground-truth connectors, drift and the
// background-job audit trail. Every value is read from the backend; nothing here is estimated in the browser.

interface Model {
  id: number; name: string; version: string; pipeline: string; algorithm: string; status: string; active: number; created_at: string
  training_start: string | null; training_end: string | null; test_start: string | null; test_end: string | null; n_train: number | null; n_test: number | null
  label_definition: string | null; validation_methodology: string | null; limitations: string | null
  metrics: Record<string, unknown> | null
}
interface Experiment { id: number; study: string; created_at: string; dataset_version: string | null; code_sha256: string | null; outcome: string | null; summary: Record<string, unknown> }
interface RunRow { status: string; started_at: string; inserted: number; duplicates: number; error: string | null }
interface Connector { source: string; kind: string; description: string; licence: string; credential: { env: string; configured: boolean } | null; records: number; time_coverage: [string | null, string | null]; distinct_locations: number; last_run: RunRow | null; last_successful_run?: RunRow | null }
interface Job { id: number; job_key: string; kind: string; started_at: string; finished_at: string | null; status: string; attempt: number; error: string | null }
interface Drift { created_at?: string; methane?: { model: string; status: string; live_rows: number; reference: string; features: Record<string, { psi: number | null; band: string; median_live: number | null; median_reference: number }>; note: string }; pollutants?: Record<string, { recent_periods: string[]; psi_vs_same_months_earlier_years: number | null; band: string; median_recent: number; median_reference: number | null; completeness_drop: boolean; live_processor_versions: Record<string, number> }>; principle?: string }

const STATUS_TONE: Record<string, string> = {
  ACTIVE: 'border-emerald-300 bg-emerald-50 text-emerald-800', CANDIDATE: 'border-sky-300 bg-sky-50 text-sky-800',
  EXPERIMENTAL: 'border-slate-300 bg-slate-50 text-slate-600', RETIRED: 'border-stone-300 bg-stone-50 text-stone-500',
}
const BAND_TONE: Record<string, string> = { stable: 'text-emerald-700', 'moderate shift': 'text-amber-700', 'major shift': 'text-rose-700', 'insufficient data': 'text-muted' }

function Card({ title, children, testid }: { title: string; children: React.ReactNode; testid?: string }) {
  return (
    <section className="card min-w-0 overflow-hidden p-3" data-testid={testid}>
      <div className="eyebrow mb-1.5">{title}</div>
      {children}
    </section>
  )
}

function testOf(m: Model): { auc?: number; ap?: number; precision?: number; recall?: number } {
  const t = ((m.metrics ?? {}) as { test?: Record<string, number> }).test ?? (m.metrics as Record<string, number> | null) ?? {}
  return { auc: t.auc ?? t.roc_auc, ap: t.ap ?? t.average_precision, precision: t.precision, recall: t.recall }
}

export default function MlOpsPage() {
  const reg = useApi<{ models: Model[]; rule: string }>('/ml/registry')
  const exps = useApi<{ experiments: Experiment[] }>('/ml/experiments?limit=20')
  const gt = useApi<{ connectors: Connector[]; note: string }>('/ground-truth/status')
  const drift = useApi<Drift>('/monitoring/drift')
  const jobs = useApi<{ jobs: Job[] }>('/jobs?limit=30')
  const h2h = exps.data?.experiments.find((e) => e.study === 'methane_v3_head_to_head')
  const h2hFull = useApi<{ candidate: Record<string, unknown>; active: Record<string, unknown>; outcome: string; rows: number; positives: number; prevalence: number }>(h2h ? `/ml/experiments/${h2h.id}` : null)
  const byPipeline = useMemo(() => {
    const m: Record<string, Model[]> = {}
    for (const x of reg.data?.models ?? []) (m[x.pipeline] ??= []).push(x)
    return m
  }, [reg.data])
  if (reg.loading) return <Loading label="Loading model registry" />
  if (reg.error) return <ErrorState message={reg.error} />
  const fmt = (v: unknown, d = 3) => (typeof v === 'number' ? v.toFixed(d) : '—')
  return (
    <div data-testid="mlops-page">
      <div className="mb-3">
        <div className="eyebrow mb-1">Machine-learning lifecycle</div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink">Model governance</h1>
        <p className="mt-0.5 max-w-[820px] text-[12px] text-muted">{reg.data?.rule} Statuses: EXPERIMENTAL → CANDIDATE → ACTIVE → RETIRED. Data drift is reported, never acted on automatically.</p>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <Card title="Methane supervised model — independent test head-to-head" testid="h2h">
          {!h2hFull.data && <p className="text-[12px] text-muted">No head-to-head evaluation recorded yet.</p>}
          {h2hFull.data && (
            <>
              <p className="mb-1 text-[11.5px] text-muted">Test period 2025-07 → 2025-12 · {h2hFull.data.rows.toLocaleString('en-IN')} cell-months · {h2hFull.data.positives} verified plume cell-months · prevalence {(h2hFull.data.prevalence * 100).toFixed(1)}% (= PR-AUC of random ranking). 95% CIs from a grid-cell bootstrap.</p>
              <table className="w-full text-[12px]">
                <thead className="text-left text-muted"><tr><th>Model</th><th className="text-right">PR-AUC</th><th className="text-right">95% CI</th><th className="text-right">ROC-AUC</th><th className="text-right">95% CI</th></tr></thead>
                <tbody>
                  {(['active', 'candidate'] as const).map((k) => {
                    const r = h2hFull.data![k] as { model: string; ap: number; auc: number; pr_auc_ci95: number[]; roc_auc_ci95: number[] }
                    return (
                      <tr key={k} className="border-t border-line" data-row={k}>
                        <td>{r.model} <span className="text-muted">({k})</span></td>
                        <td className="text-right font-mono">{fmt(r.ap)}</td><td className="text-right font-mono">[{fmt(r.pr_auc_ci95[0])}, {fmt(r.pr_auc_ci95[1])}]</td>
                        <td className="text-right font-mono">{fmt(r.auc)}</td><td className="text-right font-mono">[{fmt(r.roc_auc_ci95[0])}, {fmt(r.roc_auc_ci95[1])}]</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <p className="mt-1 text-[11.5px] font-medium text-ink" data-testid="h2h-outcome">{h2hFull.data.outcome}.</p>
              <p className="text-[10.5px] text-muted">Both models are weak: verified plume labels are geographically clustered (a coordinates-only model ranks them 6.7× better than random under spatial CV), so the physical features carry limited transferable skill.</p>
            </>
          )}
        </Card>
        <Card title="Ground-truth and independent-reference connectors" testid="gt-connectors">
          <table className="w-full text-[11.5px]">
            <thead className="text-left text-muted"><tr><th>Source</th><th>Kind</th><th className="text-right">Records</th><th>Coverage</th><th>Last run</th></tr></thead>
            <tbody>
              {(gt.data?.connectors ?? []).map((c) => (
                <tr key={c.source} className="border-t border-line align-top" data-source={c.source}>
                  <td className="font-mono">{c.source}</td>
                  <td>{c.kind.replace(/_/g, ' ')}</td>
                  <td className="text-right font-mono">{c.records.toLocaleString('en-IN')}</td>
                  <td className="font-mono text-[10.5px]">{c.time_coverage[0] ? `${c.time_coverage[0].slice(0, 10)} → ${c.time_coverage[1]?.slice(0, 10)}` : '—'}</td>
                  <td className="text-[10.5px]">
                    {c.credential && !c.credential.configured ? <span className="text-amber-700">needs {c.credential.env}</span> : c.last_successful_run ? <span className="text-emerald-700">completed · {c.last_successful_run.started_at.slice(0, 16).replace('T', ' ')}</span> : c.last_run ? <span className="text-rose-700">{c.last_run.status.toLowerCase()} · {c.last_run.started_at.slice(0, 16).replace('T', ' ')}</span> : 'never run'}
                    {c.last_run && c.last_successful_run && c.last_run.status !== 'COMPLETED' && <div className="text-rose-700">latest attempt {c.last_run.status.toLowerCase()}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[10.5px] text-muted">{gt.data?.note}</p>
        </Card>
      </div>
      <div className="mt-3">
        <Card title="Model registry" testid="registry-table">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-[11.5px]">
              <thead className="text-left text-muted"><tr><th>Pipeline</th><th>Model</th><th>Algorithm</th><th>Status</th><th>Train → test</th><th className="text-right">Test ROC-AUC</th><th className="text-right">Test PR-AUC / precision · recall</th></tr></thead>
              <tbody>
                {Object.entries(byPipeline).map(([pipe, ms]) => ms.map((m, i) => {
                  const t = testOf(m)
                  return (
                    <tr key={m.id} className="border-t border-line" data-model={`${m.name}-${m.version}`} data-status={m.status}>
                      <td className="font-mono text-[10.5px] text-muted">{i === 0 ? pipe : ''}</td>
                      <td>{m.name} <span className="font-mono">{m.version}</span></td>
                      <td>{m.algorithm}</td>
                      <td><span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${STATUS_TONE[m.status] ?? ''}`}>{m.status}</span></td>
                      <td className="font-mono text-[10.5px]">{m.training_start ?? '—'} – {m.training_end ?? '—'} → {m.test_start ?? '—'} – {m.test_end ?? '—'}</td>
                      <td className="text-right font-mono">{fmt(t.auc)}</td>
                      <td className="text-right font-mono">{t.ap != null ? fmt(t.ap) : t.precision != null ? `${fmt(t.precision)} · ${fmt(t.recall)}` : '—'}</td>
                    </tr>
                  )
                }))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[10.5px] text-muted">Statistical pollutant detectors have no labels, so no ROC/PR is shown for them (see each pollutant's validation).</p>
        </Card>
      </div>
      <div className="mt-3 grid gap-3 xl:grid-cols-2">
        <Card title="Drift and data-quality monitoring" testid="drift">
          {!drift.data?.methane && <p className="text-[12px] text-muted">No report yet.</p>}
          {drift.data?.methane && (
            <>
              <p className="text-[11.5px] text-muted">Report {drift.data.created_at?.replace('T', ' ').slice(0, 16)} UTC · {drift.data.principle}</p>
              <div className="mt-1 text-[12px]"><b>Methane ({drift.data.methane.model}):</b> {drift.data.methane.status} · {drift.data.methane.live_rows.toLocaleString('en-IN')} live cell-windows vs {drift.data.methane.reference}</div>
              <div className="mt-1 grid grid-cols-2 gap-x-3 font-mono text-[10.5px] sm:grid-cols-3">
                {Object.entries(drift.data.methane.features).map(([f, v]) => (
                  <div key={f} className={BAND_TONE[v.band]} title={`median live ${v.median_live} vs reference ${v.median_reference}`}>{f}: PSI {v.psi ?? '—'}</div>
                ))}
              </div>
              <p className="mt-1 text-[10.5px] text-muted">{drift.data.methane.note}</p>
              <table className="mt-2 w-full text-[11px]">
                <thead className="text-left text-muted"><tr><th>Pollutant</th><th>Recent months</th><th className="text-right">PSI vs same months</th><th>Shift</th><th>Live processor versions</th></tr></thead>
                <tbody>
                  {Object.entries(drift.data.pollutants ?? {}).map(([k, v]) => (
                    <tr key={k} className="border-t border-line"><td>{k}</td><td className="font-mono text-[10px]">{v.recent_periods.join(', ')}</td><td className="text-right font-mono">{v.psi_vs_same_months_earlier_years ?? '—'}</td>
                      <td className={BAND_TONE[v.band]}>{v.band}{v.completeness_drop ? ' · completeness drop' : ''}</td><td className="font-mono text-[10px]">{Object.keys(v.live_processor_versions).join(', ') || '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Card>
        <Card title="Experiments and background jobs" testid="jobs">
          <ul className="space-y-1 text-[11.5px]">
            {(exps.data?.experiments ?? []).slice(0, 6).map((e) => (
              <li key={e.id}><span className="font-mono text-[10.5px] text-muted">{e.created_at.slice(0, 16).replace('T', ' ')} · {e.study} · code {e.code_sha256?.slice(0, 8) ?? '—'}</span><br />{e.outcome}</li>
            ))}
          </ul>
          <table className="mt-2 w-full text-[11px]">
            <thead className="text-left text-muted"><tr><th>Job</th><th>Started</th><th>Status</th><th>Attempt</th></tr></thead>
            <tbody>
              {(jobs.data?.jobs ?? []).slice(0, 10).map((j) => (
                <tr key={j.id} className="border-t border-line" title={j.error ?? ''}><td className="font-mono text-[10.5px]">{j.job_key}</td><td className="font-mono text-[10.5px]">{j.started_at.slice(0, 16).replace('T', ' ')}</td>
                  <td className={j.status === 'completed' ? 'text-emerald-700' : j.status === 'running' ? 'text-sky-700' : 'text-rose-700'}>{j.status}</td><td className="font-mono">{j.attempt}</td></tr>
              ))}
            </tbody>
          </table>
          {(jobs.data?.jobs.length ?? 0) === 0 && <p className="text-[11px] text-muted">No background jobs recorded since the audit trail started.</p>}
        </Card>
      </div>
    </div>
  )
}
