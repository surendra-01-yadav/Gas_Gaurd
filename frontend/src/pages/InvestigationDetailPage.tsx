import { useEffect, useState } from 'react'
import ReferenceEvidence from '../components/ReferenceEvidence'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Box, Download, FileText, Loader2, Microscope } from 'lucide-react'
import { postApi, useApi, type Finding, type Investigation, type InvestigationDetail, type ReportMeta } from '../api'
import type { AnomalyRecord } from '../components/AnomalyAnalysis'
import HistoricalGroundView from '../components/HistoricalGroundView'
import VisualResults from '../components/VisualResults'
import ErrorBoundary from '../components/ErrorBoundary'
import { DemoBanner, ModeBadge, RiskBadge, formatWhen, locationKindLabel } from '../components/investigation'
import { ErrorState, Loading } from '../components/ui'
import { fmtInt } from '../format'
import {
  ChartFrame,
  ConcentrationTrend,
  Fact,
  FindingBars,
  KV,
  ModelOutputScatter,
  Question,
  SourceAvailability,
  UncertaintyHistogram,
} from '../components/ArchiveAnalysis'

const SATELLITE_LAYER = 's5p_ch4'

function toAnomalyRecord(finding: Finding): AnomalyRecord {
  const evidence = finding.evidence ?? {}
  return {
    id: `${finding.investigation_id}-${finding.finding_ref}`,
    layerCode: SATELLITE_LAYER,
    layerName: finding.source_name,
    lat: finding.lat ?? 0,
    lon: finding.lon ?? 0,
    value: finding.observed_value,
    unit: finding.unit ?? 'ppb',
    period: finding.observed_at ? finding.observed_at.slice(0, 7) : null,
    observationDate: finding.observed_at,
    percentile: evidence.anomaly_percentile ?? null,
    band: evidence.classification ?? null,
    score: evidence.anomaly_score ?? null,
    uncertainty: evidence.uncertainty_ppb ?? null,
    quality: evidence.quality_flag ?? finding.data_quality,
    limitations: finding.limitations,
    locationLabel: finding.location_label,
    state: finding.state,
    modelName: evidence.model_name ?? null,
    modelVersion: evidence.model_version ?? null,
    algorithm: evidence.model_algorithm ?? null,
    baseline: finding.baseline_value,
    spatialDeviation: evidence.spatial_deviation_ppb ?? null,
    temporalZ: evidence.temporal_z ?? null,
    corroboration: evidence.carbon_mapper_corroboration ?? [],
    investigationId: finding.investigation_id,
    findingRef: finding.finding_ref,
    // Backend severity class drives the plume colour, as in the gallery path.
    severity: finding.risk_level,
    gasName: finding.gas_name ?? 'Methane',
  }
}

const periodText = (value: string | string[] | undefined) => (Array.isArray(value) ? value.join(' → ') : (value ?? '—'))
const num = (v: number | null | undefined, d = 1, unit = '') => (v == null ? '—' : `${v.toFixed(d)}${unit}`)

/** Evidence level for the archive result, derived only from what the record contains (rules shown to the user). */
function evidenceLevel(insufficient: boolean, flagged: number, corroborated: number) {
  if (insufficient) return { label: 'Insufficient evidence', tone: 'bg-slate-100 text-slate-700', basis: 'No scored observation dataset covers this selection.' }
  if (flagged === 0) return { label: 'No anomaly flagged', tone: 'bg-sky-50 text-sky-800', basis: 'Observations were scored; none crossed the anomaly threshold. This is not a clearance.' }
  if (corroborated > 0)
    return {
      label: 'Moderate atmospheric anomaly evidence',
      tone: 'bg-amber-50 text-amber-800',
      basis: `${flagged} model-flagged cell-month(s); ${corroborated} with an independent Carbon Mapper plume nearby. Still not source attribution.`,
    }
  return {
    label: 'Weak or inconclusive evidence',
    tone: 'bg-amber-50 text-amber-800',
    basis: `${flagged} statistical anomaly(ies) from one sensor and an unsupervised model; no independent plume measurement in the record.`,
  }
}

function ModelSection({ inv, findings }: { inv: Investigation; findings: Finding[] }) {
  const inference = inv.inference
  if (!inference || inv.evidence_mode !== 'real') return <p className="text-[12.5px] text-muted">No model inference is attached to this record.</p>
  if (!inference.available) return <p className="text-[12.5px] text-muted">{inference.reason ?? 'No scored real observations were attached to this selection.'}</p>
  const model = inference.model
  const coverage = inv.summary?.coverage
  const metrics = (model?.metrics ?? {}) as Record<string, unknown>
  const rates = (metrics.test_anomaly_rate_pct_at_train_threshold ?? {}) as Record<string, unknown>
  const ks = typeof metrics.ks_distance_train_vs_test === 'number' ? metrics.ks_distance_train_vs_test : null
  const scores = findings.map((f) => f.evidence?.anomaly_score).filter((s): s is number => typeof s === 'number')
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <KV k="Model" v={`${model?.name ?? '—'} ${model?.version ?? ''}`} />
        <KV k="Algorithm" v={model?.algorithm ?? '—'} hint="Unsupervised anomaly detector — no labelled leak dataset" />
        <KV k="Training period" v={`${periodText(model?.training_period)} · ${fmtInt(model?.n_train ?? null)} rows`} />
        <KV k="Test period" v={`${periodText(model?.test_period)} · ${fmtInt(model?.n_test ?? null)} rows`} />
        <KV k="This window" v={inference.in_sample ? 'in-sample (overlaps training)' : 'out-of-sample'} />
        {ks !== null && <KV k="Train vs test drift (KS)" v={ks.toFixed(4)} />}
        {typeof rates.q1 === 'number' && <KV k="Test anomaly rate at q1" v={`${rates.q1.toFixed(3)} %`} hint="Share of test rows flagged at the training threshold" />}
        <KV k="Cells in area · scored" v={`${coverage?.cells_in_area ?? '—'} · ${fmtInt(coverage?.scored_observations ?? null)}`} />
      </div>
      <div className="space-y-2 text-[12.5px] leading-relaxed text-ink">
        <p>
          The model compares each cell-month with its training data ({periodText(model?.training_period)})
          {model?.features?.length ? ` using ${model.features.join(', ')}` : ''}. It outputs an <b>anomaly score</b> (lower = more unusual) and its <b>percentile</b>. These rank observations; they are
          not probabilities of a plume or a leak.
        </p>
        {scores.length > 0 && (
          <p className="text-muted">
            Reported findings scored between {Math.min(...scores).toFixed(3)} and {Math.max(...scores).toFixed(3)}.
          </p>
        )}
        <p className="text-muted">
          This record contains no supervised-classifier output. The supervised XGBoost plume classifier (the primary model) is applied in live
          investigations.
        </p>
        {inference.note && <p className="text-ink/80">{inference.note}</p>}
      </div>
    </div>
  )
}

export default function InvestigationDetailPage() {
  const { id } = useParams()
  const api = useApi<InvestigationDetail>(id ? `/investigations/${encodeURIComponent(id)}` : null)
  const [selectedFinding, setSelectedFinding] = useState<string | null>(null)
  const [analysisRecord, setAnalysisRecord] = useState<AnomalyRecord | null>(null)
  const [report, setReport] = useState<ReportMeta | null>(null)
  const [generating, setGenerating] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)

  const detail = api.data
  useEffect(() => {
    if (detail) {
      setSelectedFinding((current) => current ?? detail.findings[0]?.finding_ref ?? null)
      setReport(detail.report)
    }
  }, [detail])

  const findings = detail?.findings ?? []
  const activeFinding = findings.find((f) => f.finding_ref === selectedFinding) ?? findings[0] ?? null
  const canOpen3D = Boolean(
    activeFinding &&
      !activeFinding.is_demo &&
      activeFinding.source_code === 'satellite_methane' &&
      activeFinding.lat !== null &&
      activeFinding.lon !== null &&
      typeof activeFinding.evidence?.anomaly_percentile === 'number',
  )

  const generate = async () => {
    if (!detail || generating) return
    setGenerating(true)
    setReportError(null)
    try {
      const r = await postApi<ReportMeta>(`/investigations/${detail.investigation.id}/report`, {})
      setReport(r)
    } catch (e) {
      setReportError((e as Error).message)
    } finally {
      setGenerating(false)
    }
  }

  if (api.loading) return <Loading label="Loading investigation…" />
  if (api.error || !detail) return <ErrorState message={api.error ?? 'Investigation unavailable'} onRetry={api.reload} />

  const inv = detail.investigation
  const isDemo = inv.evidence_mode === 'demo'
  const availability = inv.availability
  const stateCgd = inv.context?.state_cgd as Record<string, number> | null | undefined
  const stateNgpl = inv.context?.state_ngpl as Record<string, unknown> | null | undefined
  // A demonstration investigation is assessed on its own (synthetic, labelled) findings; a real one never counts demo records.
  const flagged = isDemo ? findings.length : findings.filter((f) => !f.is_demo).length
  const insufficient = isDemo
    ? false
    : inv.status === 'insufficient_evidence' || (availability ? !availability.hazard_available : flagged === 0 && findings.length === 0)
  const statusLabel = insufficient ? 'INSUFFICIENT EVIDENCE' : flagged > 0 ? 'ANOMALY DETECTED' : 'NO ANOMALY DETECTED'
  const statusTone = insufficient
    ? 'border-slate-300 bg-slate-100 text-slate-700'
    : flagged > 0
      ? 'border-amber-300 bg-amber-50 text-amber-800'
      : 'border-sky-300 bg-sky-50 text-sky-800' // blue, never green: no anomaly is not "safe"
  const scored = inv.summary?.coverage?.scored_observations
  const corroborated = findings.filter((f) => (f.evidence?.carbon_mapper_corroboration?.length ?? 0) > 0).length
  const level = evidenceLevel(insufficient, flagged, corroborated)
  const realObs = detail.observations.filter((o) => !o.is_demo || isDemo)
  const ev = activeFinding?.evidence ?? {}
  const threshold = inv.summary?.thresholds?.elevated_percentile ?? null
  const maxRisk = inv.summary?.max_risk ?? null

  return (
    <div className="space-y-4">
      {/* ---------------------------------------------------------------- header */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to="/investigations/history" className="mb-1.5 inline-flex items-center gap-1 text-[12px] text-muted no-underline hover:text-ink hover:no-underline">
            <ArrowLeft size={14} aria-hidden /> History
          </Link>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`chip border text-[10.5px] font-semibold uppercase tracking-[0.04em] ${statusTone}`}>{statusLabel}</span>
            <span className="chip border border-violet-300 bg-violet-50 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-violet-800" title="Archive-based investigation of stored observations, not a live detection">
              Historical
            </span>
            {isDemo && <ModeBadge mode={inv.evidence_mode} />}
            <span className="font-mono text-[11px] text-muted">{inv.id}</span>
          </div>
          <h1 className="page-title mt-1.5">
            {inv.gas_name} analysis · {inv.location_label}
          </h1>
          <p className="mt-0.5 text-[12.5px] text-muted">
            {locationKindLabel(inv.location_kind)}
            {inv.period_start && inv.period_end ? ` · observations ${inv.period_start} → ${inv.period_end}` : ''} · created {formatWhen(inv.created_at)} ·
            infrastructure context: {inv.infrastructure_name} (context only; the source is not attributed)
          </p>
        </div>
        <div className="flex items-center gap-2">
          {report ? (
            <a className="btn no-underline hover:no-underline" href={report.download_url} target="_blank" rel="noreferrer">
              <Download size={15} aria-hidden /> Report PDF
            </a>
          ) : (
            <button className="btn" onClick={generate} disabled={generating} aria-busy={generating}>
              {generating ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <FileText size={15} aria-hidden />}
              {generating ? 'Generating report…' : 'Generate report'}
            </button>
          )}
          <Link to="/investigate" className="btn btn-primary no-underline hover:no-underline">
            <Microscope size={15} aria-hidden /> New archive study
          </Link>
        </div>
      </header>
      {reportError && <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-700">Report generation failed: {reportError}</div>}
      {isDemo && <DemoBanner />}

      {/* ---------------------------------------------------------------- key facts */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Fact label="Reported findings" value={fmtInt(flagged)} sub={typeof inv.summary?.flagged_observations_total === 'number' ? `of ${fmtInt(inv.summary.flagged_observations_total)} flagged cell-months` : 'most anomalous, max 8'} />
        <Fact label="Cell-months scored" value={typeof scored === 'number' ? fmtInt(scored) : '—'} sub={`${fmtInt(realObs.length)} stored with this record`} />
        <Fact label="Highest severity" value={maxRisk ?? '—'} sub="statistical band, not a hazard" />
        <Fact label="Independent plumes" value={fmtInt(corroborated)} sub="findings with Carbon Mapper nearby" />
      </div>
      <p className="sr-only" data-testid="finding-count-note">
        {flagged} reported findings
      </p>

      {/* ---------------------------------------------------------------- 1. what */}
      <Question n={1} title="What was detected?">
        <p className="mb-3 text-[13px] leading-relaxed text-ink">{inv.summary?.headline ?? (insufficient ? 'No hazard evidence is available for this selection.' : 'No model-flagged observation in this window.')}</p>
        {findings.length > 0 ? (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <div className="overflow-x-auto scroll-thin">
              <table className="w-full min-w-[520px]">
                <thead className="table-head">
                  <tr>
                    <th className="th">Finding</th>
                    <th className="th">Month</th>
                    <th className="th num">Observed</th>
                    <th className="th num">Baseline</th>
                    <th className="th num">Δ</th>
                    <th className="th num" title="Isolation Forest percentile (lower = more unusual)">Pctl</th>
                    <th className="th">Band</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/60">
                  {findings.map((f) => {
                    const active = activeFinding?.finding_ref === f.finding_ref
                    const d = f.observed_value != null && f.baseline_value != null ? f.observed_value - f.baseline_value : null
                    return (
                      <tr
                        key={f.id}
                        onClick={() => setSelectedFinding(f.finding_ref)}
                        className={`cursor-pointer transition-colors ${active ? 'bg-forest-50/70' : 'hover:bg-mist/50'}`}
                        aria-selected={active}
                      >
                        <td className="td font-mono text-[11.5px]">{f.finding_ref}</td>
                        <td className="td text-[12px] text-muted">{f.observed_at?.slice(0, 7)}</td>
                        <td className="td num">{num(f.observed_value)}</td>
                        <td className="td num text-muted">{num(f.baseline_value)}</td>
                        <td className="td num">{d == null ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(1)}`}</td>
                        <td className="td num">{f.evidence?.anomaly_percentile != null ? f.evidence.anomaly_percentile.toFixed(3) : '—'}</td>
                        <td className="td"><RiskBadge level={f.risk_level} /></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <p className="mt-1.5 text-[11.5px] text-muted">Values in {findings[0]?.unit ?? 'ppb'} (Sentinel-5P XCH₄ monthly composite). Select a row to inspect it below.</p>
            </div>
            <ChartFrame title="Enhancement above seasonal baseline" kind="Observed" testId="chart-findings">
              <FindingBars findings={findings} />
            </ChartFrame>
          </div>
        ) : (
          <p className="text-[12.5px] text-muted">
            {insufficient
              ? 'No real hazard observation dataset covers this selection. A satellite or sensor conclusion is not invented when the evidence is absent.'
              : 'Real observations were scored, but none crossed the anomaly threshold. This does not certify the location as safe.'}
          </p>
        )}
      </Question>

      {/* ---------------------------------------------------------------- 2. where */}
      <Question n={2} title="Where was it detected?">
        <ErrorBoundary label="Visual results" resetKey={detail.investigation.id}>
          <VisualResults detail={detail} variant="embedded" className="!px-0 !py-0" focusFindingRef={selectedFinding} onOpen3D={(record) => setAnalysisRecord(record)} />
        </ErrorBoundary>
      </Question>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartFrame
          title="Methane over time in this area"
          kind="Observed"
          testId="chart-trend"
          note={`Monthly means of the ${realObs.length} observations stored with this record against their seasonal baselines; orange points are reported findings. Only months present in the record are plotted (straight segments, no smoothing); missing months are not zero.`}
        >
          <ConcentrationTrend observations={realObs} findings={findings} />
        </ChartFrame>
        <ChartFrame
          title="Isolation Forest output"
          kind="Model output"
          testId="chart-model"
          note={`Each point is one of the ${realObs.length} cell-months stored with this record — the most unusual subset of the ${typeof scored === 'number' ? fmtInt(scored) : 'scored'} cell-months, not all of them. Lower percentile = more unusual. Findings must be both unusual and positively enhanced; negative outliers are not emission signals.`}
        >
          <ModelOutputScatter observations={realObs} findings={findings} threshold={threshold} />
        </ChartFrame>
      </div>

      {/* ---------------------------------------------------------------- 3. model */}
      <Question n={3} title="What did the model identify?">
        <ModelSection inv={inv} findings={findings} />
      </Question>

      {/* ---------------------------------------------------------------- 4. evidence */}
      <Question n={4} title="What supporting evidence exists?">
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <div className="mb-1.5 text-[12.5px] font-semibold text-ink">Reference observations · {activeFinding?.finding_ref ?? '—'}</div>
            {activeFinding && !activeFinding.is_demo && activeFinding.lat != null && activeFinding.lon != null && activeFinding.observed_at ? (
              <ReferenceEvidence lat={activeFinding.lat} lon={activeFinding.lon} at={activeFinding.observed_at.slice(0, 7)} monthly />
            ) : (
              <p className="text-[12.5px] text-muted">No real satellite finding selected.</p>
            )}
            <div className="mb-1.5 mt-3 text-[12.5px] font-semibold text-ink">Stored corroboration on this finding</div>
            {(ev.carbon_mapper_corroboration?.length ?? 0) > 0 ? (
              <ul className="space-y-1 text-[12.5px] text-ink">
                {ev.carbon_mapper_corroboration!.map((c, i) => (
                  <li key={c.external_id ?? i} className="rounded-lg bg-mist/60 px-2.5 py-1.5">
                    Carbon Mapper · {c.observation_date} · {c.value ?? '—'} {c.unit ?? ''} · {c.lat?.toFixed(3)}, {c.lon?.toFixed(3)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12.5px] text-muted">No Carbon Mapper plume is recorded near the selected finding. Absence of a plume is not evidence of absence: airborne coverage is sparse.</p>
            )}
            <p className="mt-2 text-[11.5px] text-muted">An independent plume is atmospheric evidence from a different instrument. It does not identify an underground or pipeline source.</p>
          </div>
          <div>
            <div className="mb-1.5 text-[12.5px] font-semibold text-ink">Evidence sources for this selection</div>
            <SourceAvailability sources={availability?.sources ?? []} />
          </div>
        </div>
      </Question>

      {/* ---------------------------------------------------------------- 5. environment */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Question n={5} title="Environmental and observing conditions">
          {activeFinding ? (
            <>
              <KV k="Retrieval uncertainty" v={num(ev.uncertainty_ppb, 2, ' ppb')} hint="TROPOMI XCH4 precision for this cell-month" />
              <KV k="Aerosol optical depth" v={num(ev.aerosol_optical_depth, 3)} hint="High aerosol can bias XCH4 retrievals" />
              <KV k="Aerosol layer height" v={num(ev.aerosol_height_m, 0, ' m')} />
              <KV k="Quality flag" v={ev.quality_flag ?? '—'} />
              <KV k="Change vs prior months (z)" v={num(ev.temporal_z ?? null, 2)} />
              <KV k="Above monthly spatial median" v={num(ev.spatial_deviation_ppb, 1, ' ppb')} />
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
                Wind and surface meteorology are not stored for archive months, so no wind direction is shown or used. Aerosol and uncertainty affect
                how far a monthly XCH₄ value can be trusted.
              </p>
            </>
          ) : (
            <p className="text-[12.5px] text-muted">No finding selected.</p>
          )}
        </Question>
        <ChartFrame title="Data quality of stored observations" kind="Data quality" testId="chart-quality">
          <UncertaintyHistogram observations={realObs} />
        </ChartFrame>
      </div>

      {/* ---------------------------------------------------------------- selected finding */}
      {activeFinding && (
        <section className="rounded-2xl border border-forest-100 bg-white/85 p-4" data-testid="selected-finding">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-mono text-[12px] text-muted">{activeFinding.finding_ref}</span>
              <span className="text-[13.5px] font-semibold text-ink">{activeFinding.location_label}</span>
              <RiskBadge level={activeFinding.risk_level} />
              {activeFinding.is_demo && <span className="chip border-violet-200 bg-violet-50 text-violet-700">Synthetic</span>}
            </div>
            {canOpen3D && (
              <button type="button" onClick={() => setAnalysisRecord(toAnomalyRecord(activeFinding))} className="btn btn-primary">
                <Box size={15} aria-hidden /> View on 3D Earth
              </button>
            )}
          </div>
          <div className="mt-2 grid gap-x-6 sm:grid-cols-2">
            <div>
              <KV k="Coordinates" v={<span className="font-mono text-[12px]">{activeFinding.lat?.toFixed(4) ?? '—'}, {activeFinding.lon?.toFixed(4) ?? '—'}</span>} />
              <KV k="Observed at" v={formatWhen(activeFinding.observed_at)} />
              <KV k="Detection" v={activeFinding.detection_method} />
              <KV k="Confidence" v={activeFinding.confidence_level} hint={activeFinding.confidence_basis} />
            </div>
            <div>
              <KV k="Source" v={<span className="text-[12px]">{activeFinding.source_name}</span>} />
              <KV k="Dataset" v={<span className="text-[12px]">{ev.dataset ?? '—'}</span>} />
              <KV k="Resolution" v={<span className="text-[12px]">{ev.spatial_resolution ?? '—'}</span>} />
              <KV k="Band" v={<span className="text-[12px]">{ev.classification ?? '—'}</span>} />
            </div>
          </div>
        </section>
      )}

      {/* ---------------------------------------------------------------- 6 & 7 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Question n={6} title="What are the limitations?">
          <ul className="list-disc space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-ink">
            {activeFinding?.limitations && <li>{activeFinding.limitations}</li>}
            <li>Sentinel-5P monthly composites on a 0.25° grid cannot locate a source within a cell.</li>
            <li>Isolation Forest scores rank unusual observations; they are not calibrated probabilities.</li>
            {inv.inference?.in_sample && <li>This window overlaps the model's training period (in-sample), so scores are optimistic.</li>}
            {inv.summary?.mode_note && <li className="text-muted">{inv.summary.mode_note}</li>}
          </ul>
        </Question>
        <Question n={7} title="What does the result mean?">
          <div className={`mb-2 inline-flex rounded-lg px-2.5 py-1 text-[12.5px] font-semibold ${level.tone}`} data-testid="evidence-level">
            {level.label}
          </div>
          <p className="text-[12.5px] leading-relaxed text-ink">{level.basis}</p>
          {ev.interpretation && <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink">{ev.interpretation}</p>}
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
            An atmospheric methane anomaly is not a confirmed leak. Confirming an emission needs source attribution (for example a high-resolution plume
            image) and field verification by the operator or regulator.
          </p>
        </Question>
      </div>

      {/* ---------------------------------------------------------------- provenance & context */}
      <div className="grid gap-3 md:grid-cols-2">
        {realObs.length > 0 && (
          <details className="rounded-2xl border border-line/70 bg-white/80 px-4 py-3">
            <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Stored observations · {realObs.length}</summary>
            <div className="mt-2 max-h-[260px] divide-y divide-line/60 overflow-y-auto scroll-thin">
              {realObs.map((obs) => (
                <div key={obs.id} className="flex items-start justify-between gap-2 py-1.5">
                  <div className="min-w-0">
                    <div className="truncate text-[12px] text-ink">{obs.label}</div>
                    <div className="text-[11px] text-muted">
                      {obs.source_name} · {formatWhen(obs.observed_at)}
                      {obs.is_demo ? ' · synthetic' : ''}
                    </div>
                  </div>
                  <span className="shrink-0 text-[12px] font-semibold tabular-nums text-ink">
                    {obs.value} {obs.unit ?? ''}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}
        {(stateCgd || stateNgpl) && (
          <details className="rounded-2xl border border-line/70 bg-white/80 px-4 py-3">
            <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Infrastructure context (PNGRB)</summary>
            <div className="mt-2">
              {stateCgd && (
                <>
                  <KV k={`GAs touching ${inv.state}`} v={fmtInt(Number(stateCgd.ga_count ?? 0))} />
                  <KV k="Reported PNG connections" v={fmtInt(Number(stateCgd.png ?? 0))} />
                  <KV k="Reported CNG stations" v={fmtInt(Number(stateCgd.cng ?? 0))} />
                </>
              )}
              {stateNgpl && <KV k="NGPL pipelines touching state" v={fmtInt(Number(stateNgpl.pipeline_count ?? 0))} />}
              <p className="pt-1.5 text-[11px] leading-snug text-muted">Context only, not hazard evidence. {String(inv.context?.note ?? '')}</p>
            </div>
          </details>
        )}
      </div>

      {analysisRecord && <HistoricalGroundView record={analysisRecord} onClose={() => setAnalysisRecord(null)} />}
    </div>
  )
}
