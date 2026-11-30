import { useState } from 'react'
import {
  postApi,
  useApi,
  type ModelMeta,
  type ProviderRow,
  type ProvidersResponse,
  type SourceRow,
  type SourcesResponse,
} from '../api'
import { Loading, PageHeader } from '../components/ui'
import { fmtInt } from '../format'
import { formatWhen } from '../components/investigation'

function SourceCard({ source, tone }: { source: SourceRow; tone: 'real' | 'demo' | 'planned' }) {
  const badge =
    tone === 'real' ? (
      <span className="chip border-forest-200 bg-forest-50 text-forest-700">Available</span>
    ) : tone === 'demo' ? (
      <span className="chip border-violet-200 bg-violet-50 text-violet-700">Demonstration</span>
    ) : (
      <span className="chip border-slate-200 bg-slate-50 text-slate-600">Planned</span>
    )
  return (
    <div className={`rounded-xl border bg-white p-4 ${tone === 'demo' ? 'border-violet-200' : 'border-line'}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold leading-snug text-ink">{source.name}</div>
          <div className="mt-0.5 text-[10.5px] text-muted">
            {source.provider} · {source.category}
          </div>
        </div>
        {badge}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10.5px]">
        <div>
          <dt className="text-muted">Coverage</dt>
          <dd className="leading-snug text-ink">{source.coverage}</dd>
        </div>
        <div>
          <dt className="text-muted">Time coverage</dt>
          <dd className="leading-snug text-ink">{source.time_coverage}</dd>
        </div>
        <div>
          <dt className="text-muted">Last update</dt>
          <dd className="leading-snug text-ink">{source.last_update}</dd>
        </div>
        <div>
          <dt className="text-muted">Records</dt>
          <dd className="leading-snug text-ink">{fmtInt(source.records)}</dd>
        </div>
      </dl>
      <p className="mt-2.5 text-[10px] leading-relaxed text-muted">
        <span className="font-medium text-ink">Quality:</span> {source.quality}
      </p>
      <p className="mt-1 text-[10px] leading-relaxed text-muted">
        <span className="font-medium text-ink">Limitations:</span> {source.limitations}
      </p>
      {source.url && (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-[10.5px] font-medium text-forest-700 link-underline"
        >
          Open source <span aria-hidden>↗</span>
        </a>
      )}
    </div>
  )
}

const ACCESS_TONE: Record<string, string> = {
  available: 'border-forest-200 bg-forest-50 text-forest-700',
  verified: 'border-forest-200 bg-forest-50 text-forest-700',
  public: 'border-forest-200 bg-forest-50 text-forest-700',
  configured: 'border-amber-200 bg-amber-50 text-amber-700',
  invalid: 'border-red-200 bg-red-50 text-critical',
  pending: 'border-slate-200 bg-slate-50 text-slate-600',
}

const SYNCABLE = new Set(['earth_engine', 'carbon_mapper', 'cams', 'nasa_earthdata'])

function ProviderCard({
  provider,
  configured,
  busy,
  onVerify,
  onSync,
}: {
  provider: ProviderRow
  configured: boolean
  busy: string | null
  onVerify: () => void
  onSync: () => void
}) {
  return (
    <div className="flex flex-col rounded-xl border border-line bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold leading-snug text-ink">{provider.name}</div>
          <div className="mt-0.5 text-[10px] text-muted">{provider.role} · {provider.auth_kind}</div>
        </div>
        <span className={`chip shrink-0 capitalize ${ACCESS_TONE[provider.access_state] ?? ACCESS_TONE.pending}`}>
          {provider.access_state}
        </span>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10.5px]">
        <div>
          <dt className="text-muted">Observations</dt>
          <dd className="font-medium tabular-nums text-ink">{fmtInt(provider.observation_count)}</dd>
        </div>
        <div>
          <dt className="text-muted">Periods</dt>
          <dd className="font-medium tabular-nums text-ink">{fmtInt(provider.period_count)}</dd>
        </div>
        <div>
          <dt className="text-muted">Last sync</dt>
          <dd className="leading-snug text-ink">{provider.last_sync_at ? formatWhen(provider.last_sync_at) : '—'}</dd>
        </div>
        <div>
          <dt className="text-muted">Credential</dt>
          <dd className="leading-snug text-ink">
            {provider.code === 'pngrb' ? 'Local documents' : configured ? 'Configured (value hidden)' : 'Not configured'}
          </dd>
        </div>
      </dl>

      <p className="mt-2.5 flex-1 text-[10px] leading-relaxed text-muted">
        <span className="font-medium text-ink">Status:</span> {provider.status_note ?? 'No status note.'}
      </p>
      {provider.limitations && (
        <p className="mt-1 text-[10px] leading-relaxed text-muted">
          <span className="font-medium text-ink">Limitations:</span> {provider.limitations}
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {provider.code !== 'pngrb' && (
          <button className="btn h-7 px-2.5 text-[10.5px]" onClick={onVerify} disabled={busy === `verify:${provider.code}`}>
            {busy === `verify:${provider.code}` ? 'Verifying…' : 'Verify access'}
          </button>
        )}
        {SYNCABLE.has(provider.code) && (
          <button
            className="btn h-7 px-2.5 text-[10.5px]"
            onClick={onSync}
            disabled={busy === `sync:${provider.code}`}
          >
            {busy === `sync:${provider.code}` ? 'Starting…' : 'Sync 2024–2025'}
          </button>
        )}
        {provider.dataset_url && (
          <a
            href={provider.dataset_url}
            target="_blank"
            rel="noreferrer"
            className="btn h-7 px-2.5 text-[10.5px]"
          >
            Dataset <span aria-hidden>↗</span>
          </a>
        )}
      </div>
    </div>
  )
}

function ModelPanel({ model }: { model: ModelMeta }) {
  const metrics = (model.metrics ?? {}) as Record<string, unknown>
  const rates = (metrics.test_anomaly_rate_pct_at_train_threshold ?? {}) as Record<string, unknown>
  const ks = typeof metrics.ks_distance_train_vs_test === 'number' ? metrics.ks_distance_train_vs_test : null
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <div className="eyebrow mb-0.5">Active model</div>
          <h3 className="text-[14px] font-semibold text-ink">
            {model.name} {model.version}
          </h3>
          <p className="mt-0.5 text-[10.5px] text-muted">
            {model.algorithm} · {model.training_dataset}
          </p>
        </div>
        <span className="chip border-forest-200 bg-forest-50 text-forest-700">Unsupervised</span>
      </div>
      <div className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Training rows', value: fmtInt(model.n_train) },
          { label: 'Test rows', value: fmtInt(model.n_test) },
          { label: 'Training period', value: `${model.training_start} → ${model.training_end}` },
          { label: 'Test period', value: `${model.test_start} → ${model.test_end}` },
          {
            label: 'Test anomaly rate @ q1',
            value: typeof rates.q1 === 'number' ? `${rates.q1.toFixed(3)}%` : 'n/a',
          },
          {
            label: 'Test anomaly rate @ q5',
            value: typeof rates.q5 === 'number' ? `${rates.q5.toFixed(3)}%` : 'n/a',
          },
          { label: 'KS drift (2024 vs 2025)', value: ks !== null ? ks.toFixed(4) : 'n/a' },
          { label: 'Created', value: formatWhen(model.created_at) },
        ].map((cell) => (
          <div key={cell.label} className="rounded-lg border border-line bg-[#f3f6fa] px-2.5 py-2">
            <div className="eyebrow">{cell.label}</div>
            <div className="mt-0.5 text-[12px] font-semibold tabular-nums text-ink">{cell.value}</div>
          </div>
        ))}
      </div>
      <div className="space-y-2 border-t border-line px-4 py-3 text-[10.5px] leading-relaxed text-muted">
        <p>
          <span className="font-medium text-ink">Features ({model.features.length}):</span>{' '}
          {model.features.join(', ')}
        </p>
        <p>
          <span className="font-medium text-ink">Evaluation:</span>{' '}
          {String(metrics.evaluation_kind ?? 'Unsupervised score distribution only.')}
        </p>
        <p>
          <span className="font-medium text-ink">Labels:</span> No labelled leak dataset exists. No accuracy, precision
          or recall is reported. Test anomaly rates measure score distribution at fixed training thresholds.
        </p>
        <p>
          <span className="font-medium text-ink">Artifact:</span> {model.artifact} (joblib), loaded without retraining.
        </p>
        {model.limitations && <p className="text-amber-800">{model.limitations}</p>}
      </div>
    </div>
  )
}


interface LiveProviderRow {
  code: string
  name: string
  role: string
  api: string
  auth: string
  coverage: string
  temporal_resolution: string
  latency: string
  spatial_resolution: string
  rate_limits: string
  licence: string
  realtime_class: string
  queried_live: boolean
  blocked: boolean
  last_request: { status: string; requested_at: string; duration_ms: number; message: string | null } | null
  last_successful_retrieval_at: string | null
}

function LiveProvidersTable() {
  const { data, error } = useApi<{ providers: LiveProviderRow[] }>('/live/providers')
  return (
    <section className="mb-6" id="live-providers">
      <div className="mb-2.5">
        <div className="eyebrow mb-1">Pipeline B · live investigation</div>
        <h2 className="text-[16px] font-semibold text-ink">Live provider audit</h2>
        <p className="mt-0.5 text-[11px] text-muted">
          Queried at investigation time. No satellite guarantees a new methane observation for every click; each result reports
          its real observation time and age. Historical data are never substituted when a provider fails.
        </p>
      </div>
      {error && <div className="card p-4 text-[11.5px] text-critical">{error}</div>}
      {data && (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-[11px]">
            <thead className="bg-paper text-[10px] uppercase tracking-[0.06em] text-muted">
              <tr>
                {['Provider', 'Class', 'Latency', 'Temporal', 'Spatial', 'Coverage', 'Auth / limits / licence', 'Last request'].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.providers.map((p) => (
                <tr key={p.code} className="border-t border-line align-top">
                  <td className="px-3 py-2"><div className="font-medium text-ink">{p.name}</div><div className="text-muted">{p.role}</div></td>
                  <td className="px-3 py-2 font-mono text-[10px]">{p.realtime_class.replace(/_/g, ' ')}{p.queried_live ? '' : ' · not queried live'}{p.blocked ? ' · BLOCKED' : ''}</td>
                  <td className="px-3 py-2">{p.latency}</td>
                  <td className="px-3 py-2">{p.temporal_resolution}</td>
                  <td className="px-3 py-2">{p.spatial_resolution}</td>
                  <td className="px-3 py-2">{p.coverage}</td>
                  <td className="px-3 py-2">{p.auth} · {p.rate_limits} · {p.licence}</td>
                  <td className="px-3 py-2 font-mono text-[10px]">
                    {p.last_request ? `${p.last_request.status} · ${p.last_request.requested_at.replace('T', ' ').slice(0, 16)}Z` : '—'}
                    {p.last_request?.message && <div className="text-critical">{p.last_request.message.slice(0, 90)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

interface SupervisedRow {
  id: number
  name: string
  version: string
  algorithm: string
  active: boolean
  selected_as_primary: boolean | null
  dataset_version: string
  test: { accuracy: number; precision: number; recall: number; f1: number; roc_auc: number; average_precision: number; prevalence: number; n: number; positives: number; threshold: number; confusion_matrix: { tn: number; fp: number; fn: number; tp: number } }
  spatial_cv: { roc_auc_mean: number; average_precision_mean: number } | null
  training_time_s: number
  inference_ms_per_cell: number
  meets_promotion_criteria: boolean
  top_features: { feature: string; permutation_ap_drop: number }[]
  protocol?: string
  label_policy?: string
  test_own_policy?: { roc_auc: number; average_precision: number; n: number; positives: number } | null
  spatial_cv_definition?: string
}

interface SupervisedResponse {
  primary: { id: number; name: string; version: string } | null
  models: SupervisedRow[]
  task: string | null
  limitations: string | null
  selection_rule: string
  promotion_criteria: { description: string }
  baselines: Record<string, { roc_auc: number; average_precision: number } | number | null> | null
  dataset: { dataset_version?: string; positives?: number; negatives?: number; unlabelled_excluded?: number; split_counts?: Record<string, { rows: number; positives: number }> }
}

function SupervisedModelsSection() {
  const { data, error } = useApi<SupervisedResponse>('/ml/supervised')
  const f2 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(3))
  const p1 = (v: number | null | undefined) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`)
  const iforest = data?.baselines?.['isolation_forest_v1.0.0'] as { roc_auc: number; average_precision: number } | undefined
  return (
    <section className="mt-7" data-testid="supervised-models">
      <div className="mb-2.5">
        <div className="eyebrow mb-1">Machine learning · primary</div>
        <h2 className="text-[16px] font-semibold text-ink">Supervised methane plume classifier</h2>
        <p className="mt-0.5 text-[11px] text-muted">
          {data?.task ?? 'METHANE PLUME DETECTED / NO VERIFIED PLUME DETECTED'} Labels come from verified Carbon Mapper and NASA EMIT plume
          detections and from EMIT scenes with no reported plume; there are no pipeline-leak labels.
        </p>
      </div>
      {error && <div className="card p-4 text-[11.5px] text-critical">{error}</div>}
      {data && (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-[11px]">
            <thead className="bg-paper text-[10px] uppercase tracking-[0.06em] text-muted">
              <tr>
                {['Model', 'Accuracy', 'Precision', 'Recall', 'F1', 'ROC-AUC', 'Avg precision', 'Spatial CV ROC-AUC', 'Train time', 'Inference / cell', 'Status'].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...data.models].reverse().map((m) => (
                <tr key={m.id} className="border-t border-line align-top" data-testid="supervised-row" data-active={m.active}>
                  <td className="px-3 py-2"><div className="font-medium text-ink">{m.algorithm.replace('Classifier', '')} {m.version}</div><div className="font-mono text-[10px] text-muted">{m.name}</div>{m.test_own_policy && <div className="text-[10px] text-muted" title={`Developed on ${m.label_policy} labels; on its own test labels (${m.test_own_policy.n} rows, ${m.test_own_policy.positives} plumes) ROC-AUC ${f2(m.test_own_policy.roc_auc)}`}>v2.1 protocol · own-label test ROC-AUC {f2(m.test_own_policy.roc_auc)}</div>}</td>
                  <td className="px-3 py-2 tabular-nums">{f2(m.test.accuracy)}</td>
                  <td className="px-3 py-2 tabular-nums">{f2(m.test.precision)}</td>
                  <td className="px-3 py-2 tabular-nums">{f2(m.test.recall)}</td>
                  <td className="px-3 py-2 tabular-nums">{f2(m.test.f1)}</td>
                  <td className="px-3 py-2 tabular-nums">{f2(m.test.roc_auc)}</td>
                  <td className="px-3 py-2 tabular-nums">{f2(m.test.average_precision)}</td>
                  <td className="px-3 py-2 tabular-nums" title={m.spatial_cv_definition}>{f2(m.spatial_cv?.roc_auc_mean)}{m.protocol === 'v2.1' ? '*' : ''}</td>
                  <td className="px-3 py-2 tabular-nums">{m.training_time_s.toFixed(2)} s</td>
                  <td className="px-3 py-2 tabular-nums">{m.inference_ms_per_cell.toFixed(3)} ms</td>
                  <td className="px-3 py-2">
                    {m.active ? <span className="chip">PRIMARY</span> : <span className="text-muted">registered</span>}
                    {!m.meets_promotion_criteria && <div className="text-[10px] text-amber-800">below promotion criteria</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="space-y-1 border-t border-line px-4 py-3 text-[11px] leading-relaxed text-muted">
            <p>
              Independent test: 2025-07 → 2025-12 ({data.dataset.split_counts?.test?.rows ?? '—'} cell-months, {data.dataset.split_counts?.test?.positives ?? '—'} with a verified plume,
              prevalence {p1(data.models[0]?.test.prevalence)}). Dataset {data.dataset.dataset_version}: {data.dataset.positives} plume / {data.dataset.negatives} no-plume cell-months;
              {' '}{data.dataset.unlabelled_excluded?.toLocaleString('en-IN')} unobserved cell-months excluded rather than treated as negatives.
              {iforest && ` For reference, the Isolation Forest ranks the same test labels at ROC-AUC ${f2(iforest.roc_auc)}.`}
            </p>
            <p>All rows are scored on the same independent test labels. * v2.1 spatial CV = mean of 2° and 4° region-blocked CV on
              coverage-matched labels, so it is not directly comparable with the v2.0 column values (2° blocks, original labels).</p>
            <p><span className="font-medium text-ink">Selection:</span> {data.selection_rule} <span className="font-medium text-ink">Promotion:</span> {data.promotion_criteria.description}</p>
            {data.limitations && <p className="text-amber-800">{data.limitations}</p>}
          </div>
        </div>
      )}
    </section>
  )
}

export default function SourcesPage() {
  const api = useApi<SourcesResponse>('/sources')
  const providersApi = useApi<ProvidersResponse>('/providers')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const act = async (key: string, path: string, label: string, background = true) => {
    setBusy(key)
    setNotice(null)
    setActionError(null)
    try {
      await postApi(path, {})
      setNotice(
        background
          ? `${label} started. The backend job will continue after this page is left; refresh status to see progress.`
          : `${label} completed. Provider status refreshes shortly.`,
      )
      window.setTimeout(() => providersApi.reload(), 2500)
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (api.loading) return <Loading label="Loading the evidence registry…" />
  if (api.error || !api.data) {
    return <div className="card p-6 text-[12.5px] text-critical">{api.error ?? 'Source registry unavailable'}</div>
  }
  const { real, demonstration, planned, note } = api.data
  const providers = providersApi.data
  const activeModel = providers?.models?.[0] ?? null
  const jobs = Object.entries(providers?.jobs ?? {})
  const s5p = providers?.bounds.sentinel5p
  const cm = providers?.bounds.carbon_mapper
  const cams = providers?.bounds.cams
  const emit = providers?.bounds.nasa_emit

  return (
    <div>
      <PageHeader
        eyebrow="Data observatory"
        title="Data sources"
        subtitle="Real datasets, demonstration data and planned integrations kept strictly separate. Configured credentials never count as a working integration."
        actions={
          <div className="flex items-center gap-2">
            <span className="chip border-line bg-white text-muted">
              {real.length} real · {demonstration.length} demo · {planned.length} planned
            </span>
            <button className="btn h-8 px-3 text-[11px]" onClick={() => providersApi.reload()} disabled={providersApi.loading}>
              Refresh status
            </button>
          </div>
        }
      />

      {notice && (
        <div className="mb-4 rounded-lg border border-forest-200 bg-forest-50 px-4 py-2.5 text-[11px] leading-relaxed text-forest-800">
          {notice}
        </div>
      )}
      {actionError && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-[11px] leading-relaxed text-critical">
          {actionError}
        </div>
      )}

      <div className="mb-5 grid gap-2.5 sm:grid-cols-3">
        <div className="rounded-xl border border-forest-200 bg-forest-50 px-4 py-3">
          <div className="eyebrow text-forest-700">Real retrieved data</div>
          <div className="mt-1 text-[15px] font-semibold text-forest-800">
            {fmtInt((s5p?.n ?? 0) + (cm?.n ?? 0) + (emit?.n ?? 0))} hazard observations
          </div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-forest-800/80">
            Sentinel-5P monthly methane {s5p?.first_period ?? '—'} to {s5p?.last_period ?? '—'} ({fmtInt(s5p?.n ?? 0)}
            {' '}rows, {fmtInt(s5p?.cells ?? 0)} cells), Carbon Mapper plume records ({fmtInt(cm?.n ?? 0)}) and NASA EMIT
            plume complexes ({fmtInt(emit?.n ?? 0)}).
          </p>
        </div>
        <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3">
          <div className="eyebrow text-violet-700">Demonstration</div>
          <div className="mt-1 text-[15px] font-semibold text-violet-900">Labelled synthetic scenarios</div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-violet-900/80">
            Deterministic readings stored with a demo flag. They never enter the real provider tables or model training.
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="eyebrow text-slate-600">Not integrated</div>
          <div className="mt-1 text-[15px] font-semibold text-slate-800">
            MethaneSAT, ground sensors
          </div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-slate-600">
            MethaneSAT access is pending and ground sensor feeds are not integrated. CAMS is model context, not an
            observation.
          </p>
        </div>
      </div>

      <LiveProvidersTable />

      <section>
        <div className="mb-2.5 flex items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1">Retrieval pipeline</div>
            <h2 className="text-[16px] font-semibold text-ink">Provider access and ingestion</h2>
          </div>
          <span className="text-[10.5px] text-muted">
            {providers ? `${providers.providers.reduce((sum, p) => sum + p.observation_count, 0).toLocaleString('en-IN')} stored records` : 'Loading provider state…'}
          </span>
        </div>
        {providersApi.loading && <div className="card p-5 text-[11.5px] text-muted">Loading provider state…</div>}
        {providersApi.error && (
          <div className="card p-5 text-[11.5px] text-critical">{providersApi.error}</div>
        )}
        {providers && (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {providers.providers.map((p) => (
              <ProviderCard
                key={p.code}
                provider={p}
                configured={Boolean(providers.secrets[p.code]?.configured)}
                busy={busy}
                onVerify={() => act(`verify:${p.code}`, `/providers/${p.code}/verify`, 'Access verification', false)}
                onSync={() => act(`sync:${p.code}`, `/providers/${p.code}/sync?start=2024-01-01&end=2025-12-31`, 'Sync')}
              />
            ))}
          </div>
        )}
        <p className="mt-2 text-[9.5px] leading-relaxed text-muted">
          Credentials stay in backend environment variables or ignored local files. Only booleans are sent to the
          browser. Sync re-fetches the stated window; records are upserted, never synthesised.
        </p>
      </section>

      <SupervisedModelsSection />

      <section className="mt-7">
        <div className="mb-2.5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1">Machine learning · supplementary</div>
            <h2 className="text-[16px] font-semibold text-ink">Isolation Forest anomaly detector</h2>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] text-muted">Time split: 2024 train · 2025 test</span>
            <button
              className="btn h-8 px-3 text-[11px]"
              onClick={() => act('ml:train', '/ml/train', 'Model training')}
              disabled={busy === 'ml:train'}
            >
              {busy === 'ml:train' ? 'Starting…' : 'Retrain model'}
            </button>
          </div>
        </div>
        {activeModel ? (
          <ModelPanel model={activeModel} />
        ) : (
          <div className="card p-5">
            <div className="text-[12.5px] font-semibold text-ink">No active model is registered</div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Retrieve Sentinel-5P observations, then train the unsupervised pipeline. Training never uses demonstration
              rows.
            </p>
          </div>
        )}
        {jobs.length > 0 && (
          <div className="card mt-3 overflow-hidden">
            <div className="border-b border-line px-4 py-2.5 text-[11px] font-semibold text-ink">Background jobs</div>
            <div className="divide-y divide-line">
              {jobs.map(([key, job]) => (
                <div key={key} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[10.5px]">
                  <span className="font-mono text-ink">{key}</span>
                  <span
                    className={`chip ${
                      job.status === 'completed'
                        ? 'border-forest-200 bg-forest-50 text-forest-700'
                        : job.status === 'failed'
                          ? 'border-red-200 bg-red-50 text-critical'
                          : 'border-amber-200 bg-amber-50 text-amber-700'
                    }`}
                  >
                    {job.status}
                  </span>
                  <span className="text-muted">
                    {job.started_at ? `started ${formatWhen(job.started_at)}` : ''}
                    {job.error ? ` · ${job.error}` : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {providers && providers.recent_runs.length > 0 && (
        <section className="mt-7">
          <div className="mb-2.5 flex items-end justify-between gap-3">
            <div>
              <div className="eyebrow mb-1">Provenance</div>
              <h2 className="text-[16px] font-semibold text-ink">Recent ingestion runs</h2>
            </div>
            <span className="text-[10.5px] text-muted">Raw responses retained under backend data</span>
          </div>
          <div className="card overflow-hidden">
            <div className="hidden grid-cols-[1fr_0.7fr_0.7fr_0.7fr_0.7fr_1.6fr] gap-3 border-b border-line bg-[#f3f6fa] px-4 py-2.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted lg:grid">
              <span>Provider</span>
              <span>Started</span>
              <span>Status</span>
              <span>Fetched</span>
              <span>Stored</span>
              <span>Message</span>
            </div>
            <div className="divide-y divide-line">
              {providers.recent_runs.slice(0, 8).map((run) => (
                <div
                  key={run.id}
                  className="grid gap-1 px-4 py-2 text-[10.5px] lg:grid-cols-[1fr_0.7fr_0.7fr_0.7fr_0.7fr_1.6fr] lg:items-center lg:gap-3"
                >
                  <span className="font-mono text-ink">{run.provider_code}</span>
                  <span className="text-muted">{formatWhen(run.started_at)}</span>
                  <span className="capitalize text-muted">{run.status}</span>
                  <span className="tabular-nums text-muted">{fmtInt(run.records_fetched ?? 0)}</span>
                  <span className="tabular-nums text-muted">{fmtInt(run.records_stored ?? 0)}</span>
                  <span className="leading-snug text-muted">{run.message ?? '—'}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="mt-7">
        <div className="mb-2.5 flex items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1">Real records</div>
            <h2 className="text-[16px] font-semibold text-ink">Available datasets</h2>
          </div>
          <span className="text-[10.5px] text-muted">Source-backed, reproducible from stored raw responses</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-2">
          {real.map((s) => (
            <SourceCard key={s.code} source={s} tone="real" />
          ))}
        </div>
      </section>

      <section className="mt-7">
        <div className="mb-2.5 flex items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1 text-violet-700">Demonstration pack</div>
            <h2 className="text-[16px] font-semibold text-ink">Synthetic evidence</h2>
          </div>
          <span className="text-[10.5px] text-muted">Never mixed with real observations</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {demonstration.map((s) => (
            <SourceCard key={s.code} source={s} tone="demo" />
          ))}
        </div>
      </section>

      <section className="mt-7">
        <div className="mb-2.5 flex items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1">Planned integrations</div>
            <h2 className="text-[16px] font-semibold text-ink">Not present in this build</h2>
          </div>
          <span className="text-[10.5px] text-muted">No observations, no implied availability</span>
        </div>
        <div className="card overflow-hidden">
          <div className="hidden grid-cols-[1.1fr_1.2fr_1fr_1.1fr_0.8fr] gap-3 border-b border-line bg-[#f3f6fa] px-4 py-2.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted lg:grid">
            <span>Source</span>
            <span>Provider</span>
            <span>Category</span>
            <span>Why it is needed</span>
            <span>Status</span>
          </div>
          <div className="divide-y divide-line">
            {planned.map((s) => (
              <div key={s.code} className="grid gap-1.5 px-4 py-3 lg:grid-cols-[1.1fr_1.2fr_1fr_1.1fr_0.8fr] lg:items-start lg:gap-3">
                <div className="text-[11.5px] font-medium text-ink">{s.name}</div>
                <div className="text-[10.5px] text-muted">{s.provider}</div>
                <div className="text-[10.5px] text-muted">{s.category}</div>
                <div className="text-[10.5px] leading-snug text-muted">{s.limitations}</div>
                <div>
                  <span className="chip border-slate-200 bg-slate-50 text-slate-600">Planned</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[10.5px] leading-relaxed text-amber-900">
        <span className="font-semibold">Interpretation guardrail.</span> Satellite methane enhancements, pressure
        imbalances and single gas-sensor readings do not establish that a specific buried asset is leaking. Atmospheric
        methane has many sources, and telemetry anomalies can reflect metering or operations. {note}
      </div>
    </div>
  )
}
