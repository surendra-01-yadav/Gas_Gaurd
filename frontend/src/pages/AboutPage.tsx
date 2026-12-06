import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, ChevronDown, Database, ExternalLink, FlaskConical, Globe2, Layers, Satellite, ShieldCheck, Sparkles } from 'lucide-react'
import { api, useApi } from '../api'
import { chartColors, tooltipStyle } from '../components/ui'
import { Skeleton } from '../components/glass'
import { Waterfall, type Explanation } from '../components/FindingIntelligence'
import { DATA_SOURCES, DISCLAIMER, EXCLUDED_FEATURES, FEATURES, HISTORY, IFOREST_FEATURES, LIMITATIONS, NAV, ROADMAP, STACK } from './about/content'
import { ArchitectureDiagram, BoostingDiagram, Concept, ConfusionMatrix, CVDiagram, Expand, IsolationDiagram, Tag, TimeSplit, WorkflowExplorer } from './about/diagrams'

/* --------------------------------------------------------------------------- API shapes (read-only) */
interface Metrics {
  n?: number; positives?: number; prevalence?: number; threshold?: number; accuracy?: number; precision?: number; recall?: number; f1?: number
  roc_auc?: number; average_precision?: number; brier?: number; false_positive_rate?: number; confusion_matrix?: { tn: number; fp: number; fn: number; tp: number }
  // v3 study keys
  auc?: number; ap?: number; roc_auc_ci95?: number[]; pr_auc_ci95?: number[]
}
interface SupModel { id: number; name: string; version: string; algorithm: string; active: boolean; test?: Metrics; test_own_policy?: Metrics; metrics: { test?: Metrics; validation?: Metrics; spatial_cv?: Record<string, unknown>; meets_promotion_criteria?: boolean } }
interface Supervised {
  primary: SupModel & { metrics: { test: Metrics; validation: Metrics; spatial_cv: { folds: number; grouping: string; periods: string; roc_auc_mean: number; roc_auc_std: number; average_precision_mean: number; ap_lift_mean: number; prevalence_mean: number }; meets_promotion_criteria: boolean; inference_ms_per_cell?: number } }
  models: SupModel[]
  selection_rule: string
  promotion_criteria: { description: string; min_roc_auc: number; min_ap_lift: number }
  baselines: Record<string, { roc_auc?: number; average_precision?: number; note?: string } | number>
  dataset: Record<string, unknown>
  task: string
  limitations: string
}
interface IfStatus { active_model?: { name: string; version: string; n_train: number; n_test: number; training_start: string; training_end: string; test_start: string; test_end: string; features: string[]; parameters: Record<string, unknown> } }

const pct = (v?: number | null, d = 1) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`)
const n3 = (v?: number | null) => (v == null ? '—' : v.toFixed(3))
const int = (v: unknown) => (typeof v === 'number' ? v.toLocaleString() : '—')

/* --------------------------------------------------------------------------- layout helpers */
function Section({ id, eyebrow, title, lead, children }: { id: string; eyebrow: string; title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} data-about-section className="scroll-mt-24 border-t border-line/70 py-12 first:border-t-0 first:pt-2">
      <div className="eyebrow mb-1.5">{eyebrow}</div>
      <h2 className="text-[23px] font-semibold leading-tight tracking-[-0.02em] text-ink md:text-[27px]">{title}</h2>
      {lead && <p className="mt-2 max-w-3xl text-[14px] leading-relaxed text-muted">{lead}</p>}
      <div className="mt-6 space-y-5">{children}</div>
    </section>
  )
}

function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [on, setOn] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setOn(true); return }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setOn(true); io.disconnect() } }, { rootMargin: '0px 0px -8% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return <div ref={ref} className={`transition-all duration-700 ease-out ${on ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0'} ${className}`}>{children}</div>
}

function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-line/80 bg-white/80 p-5 shadow-[0_1px_2px_rgba(20,33,58,0.04)] backdrop-blur ${className}`}>{children}</div>
}

function Metric({ label, value, hint, tone = 'ink' }: { label: string; value: string; hint: string; tone?: 'ink' | 'amber' | 'blue' }) {
  const c = tone === 'amber' ? 'text-amber-700' : tone === 'blue' ? 'text-forest-700' : 'text-ink'
  return (
    <div className="rounded-xl border border-line/80 bg-white/85 p-3" title={hint}>
      <div className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-muted">{label}</div>
      <div className={`mt-1 font-mono text-[22px] font-semibold leading-none ${c}`}>{value}</div>
      <div className="mt-1.5 text-[11px] leading-snug text-muted">{hint}</div>
    </div>
  )
}

function SourceNote({ children }: { children: ReactNode }) {
  return <div className="text-[10.5px] text-muted"><span className="font-semibold">Source:</span> {children}</div>
}

/* --------------------------------------------------------------------------- sticky nav */
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState(ids[0])
  useEffect(() => {
    const els = ids.map((id) => document.getElementById(id)).filter(Boolean) as HTMLElement[]
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
      if (vis[0]) setActive(vis[0].target.id)
    }, { rootMargin: '-20% 0px -65% 0px' })
    els.forEach((e) => io.observe(e))
    return () => io.disconnect()
  }, [ids])
  return active
}

function go(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  history.replaceState(null, '', `#${id}`)
}

function SideNav({ active }: { active: string }) {
  return (
    <nav aria-label="About sections" className="sticky top-24 hidden max-h-[calc(100vh-7rem)] overflow-y-auto scroll-thin lg:block">
      <div className="mb-2 px-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted">On this page</div>
      <ul className="space-y-0.5 border-l border-line">
        {NAV.map((n) => (
          <li key={n.id}>
            <a href={`#${n.id}`} onClick={(e) => { e.preventDefault(); go(n.id) }} aria-current={active === n.id ? 'location' : undefined}
              className={`-ml-px block border-l-2 px-3 py-1 text-[12.5px] no-underline transition-colors hover:no-underline ${active === n.id ? 'border-forest-600 font-semibold text-forest-700' : 'border-transparent text-muted hover:text-ink'}`}>{n.label}</a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

function MobileNav({ active }: { active: string }) {
  const [open, setOpen] = useState(false)
  const cur = NAV.find((n) => n.id === active)
  return (
    <div className="sticky top-16 z-30 mb-4 lg:hidden">
      <button className="glass flex w-full items-center justify-between rounded-xl px-3 py-2 text-[13px] font-medium text-ink" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="about-mobile-nav">
        <span>{cur?.label ?? 'Sections'}</span><ChevronDown size={16} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul id="about-mobile-nav" className="glass mt-1 rounded-xl p-1">
          {NAV.map((n) => (
            <li key={n.id}><button className={`w-full rounded-lg px-3 py-1.5 text-left text-[13px] ${active === n.id ? 'bg-forest-50 text-forest-700' : 'text-ink'}`} onClick={() => { setOpen(false); go(n.id) }}>{n.label}</button></li>
          ))}
        </ul>
      )}
    </div>
  )
}

/* --------------------------------------------------------------------------- real SHAP example */
function useRealExplanation() {
  const [state, setState] = useState<{ x: Explanation | null; place: string | null; error: string | null }>({ x: null, place: null, error: null })
  useEffect(() => {
    const ctl = new AbortController()
    ;(async () => {
      try {
        const evs = await api<{ events: { id: string; classification: string; nearest_place: string | null; state: string | null }[] }>('/intelligence/events?limit=300', ctl.signal)
        const ev = evs.events.find((e) => e.classification === 'RECURRING PATTERN') ?? evs.events[0]
        if (!ev) throw new Error('No stored findings yet')
        const d = await api<{ observations: { investigation_id: string; finding_ref: string }[] }>(`/intelligence/events/${encodeURIComponent(ev.id)}`, ctl.signal)
        for (const o of [...d.observations].reverse()) {
          const x = await api<Explanation>(`/intelligence/findings/${encodeURIComponent(o.investigation_id)}/${encodeURIComponent(o.finding_ref)}/explanation`, ctl.signal)
          if (x.available && x.model_probability?.reproduced) {
            setState({ x, place: [ev.nearest_place, ev.state].filter(Boolean).join(', '), error: null })
            return
          }
        }
        throw new Error('No reproducible supervised finding in the selected event')
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setState({ x: null, place: null, error: (e as Error).message })
      }
    })()
    return () => ctl.abort()
  }, [])
  return state
}

function ShapExample() {
  const { x, place, error } = useRealExplanation()
  if (error) return <p className="text-[12.5px] text-muted">Live example unavailable: {error}.</p>
  if (!x) return <div className="space-y-2"><Skeleton className="h-5 w-1/2" /><Skeleton className="h-40 w-full" /></div>
  const p = x.model_probability!
  return (
    <div data-testid="about-shap-example">
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <Tag tone="green">Real stored finding</Tag>
        <Tag>{place || x.grid_cell}</Tag>
        <Tag>{x.model.name} {x.model.version}</Tag>
        <Tag tone="amber">score {p.value.toFixed(3)} · threshold {p.threshold.toFixed(4)}</Tag>
      </div>
      <Waterfall shap={x.shap!} max={8} />
      <p className="mt-3 text-[12px] leading-relaxed text-muted">
        Read it from the top: the model starts from its average output (base value). Each bar then pushes the score up
        (amber, towards the plume class) or down (blue). The bottom bar is the final output in log-odds. The score shown above
        is that output after calibration. Recomputed from the stored inputs, it matches the stored score.
      </p>
    </div>
  )
}

/* --------------------------------------------------------------------------- page */
export default function AboutPage() {
  const ids = useMemo(() => NAV.map((n) => n.id), [])
  const active = useActiveSection(ids)
  const sup = useApi<Supervised>('/ml/supervised')
  const ifs = useApi<IfStatus>('/ml/status')
  const s = sup.data
  const P = s?.primary
  const test = P?.metrics.test
  const val = P?.metrics.validation
  const cv = P?.metrics.spatial_cv
  const ds = (s?.dataset ?? {}) as Record<string, number | string | Record<string, unknown>>
  const split = (ds.split ?? { train: ['2024-01', '2025-03'], validation: ['2025-04', '2025-06'], test: ['2025-07', '2025-12'] }) as Record<string, [string, string]>
  const iforest = ifs.data?.active_model
  const params = (P ? (s?.models.find((m) => m.id === P.id) as unknown as { params?: Record<string, unknown> })?.params : undefined) ?? { n_estimators: 150, max_depth: 3, learning_rate: 0.06, min_child_weight: 1 }

  useEffect(() => {
    if (location.hash) window.setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' }), 300)
  }, [])

  const versionChart = useMemo(() => (s?.models ?? []).map((m) => ({
    label: `${m.algorithm.replace('Classifier', '').replace('hist_gb', 'HistGB')} ${m.version}`,
    roc: m.test?.roc_auc ?? m.test?.auc ?? m.metrics?.test?.roc_auc ?? null,
    pr: m.test?.average_precision ?? m.test?.ap ?? m.metrics?.test?.average_precision ?? null,
    active: m.active,
  })).filter((m) => m.roc != null), [s])

  const baselineRows = useMemo(() => {
    const b = s?.baselines ?? {}
    return Object.entries(b).filter(([, v]) => typeof v === 'object' && v && 'roc_auc' in v).map(([k, v]) => ({ k, ...(v as { roc_auc?: number; average_precision?: number; note?: string }) }))
  }, [s])

  return (
    <div className="mx-auto max-w-[1240px]" data-testid="about-page">
      {/* hero */}
      <header className="relative overflow-hidden rounded-3xl border border-line/80 bg-gradient-to-br from-white via-white to-forest-50/60 px-6 py-10 md:px-10 md:py-14">
        <div className="eyebrow">About GasGuard AI</div>
        <h1 className="mt-2 max-w-3xl text-[30px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink md:text-[40px]">
          Satellite methane investigation, explained from data to decision
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-muted">
          GasGuard AI is a geospatial research platform. It investigates atmospheric methane observations over India
          using satellite remote sensing, machine learning and meteorological data, and it shows how certain each
          answer is.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <button className="btn btn-primary" onClick={() => go('how')}>How it works</button>
          <button className="btn" onClick={() => go('models')}>AI models</button>
          <button className="btn" onClick={() => go('limits')}>Limitations</button>
        </div>
        <div className="mt-8 flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50/90 p-4" role="note" data-testid="about-disclaimer">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" />
          <p className="text-[13px] font-medium leading-relaxed text-amber-900">{DISCLAIMER}</p>
        </div>
      </header>

      <div className="mt-6 grid gap-8 lg:grid-cols-[200px_minmax(0,1fr)]">
        <SideNav active={active} />
        <main>
          <MobileNav active={active} />

          {/* 1 overview */}
          <Section id="overview" eyebrow="01 · Overview" title="What GasGuard AI is"
            lead="A web platform that turns raw satellite methane measurements into investigations you can inspect, compare and question, without hiding how uncertain they are.">
            <Reveal>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  [Satellite, 'Analyse methane observations', 'Fetch the newest Sentinel-5P methane data for any Indian state, district, place or drawn area.'],
                  [Sparkles, 'Find unusual patterns', 'Score every 28 km grid cell with a supervised classifier and an unsupervised anomaly detector.'],
                  [Globe2, 'Investigate regions', 'Explore results on a 3D globe and 2D maps, with real cell footprints and labelled illustrations.'],
                  [Layers, 'Compare history', 'Set each reading against its own past, its neighbours and the 2024–2025 archive.'],
                  [ShieldCheck, 'Check independent evidence', 'Match findings with aircraft and satellite plume catalogues, fires, plants and weather.'],
                  [FlaskConical, 'Report scientifically', 'Export PDF reports that carry model versions, evaluation metrics and caveats.'],
                ].map(([Icon, t, d]) => {
                  const I = Icon as typeof Satellite
                  return (
                    <Panel key={t as string} className="p-4">
                      <I size={18} className="text-forest-600" />
                      <div className="mt-2 text-[13.5px] font-semibold text-ink">{t as string}</div>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{d as string}</p>
                    </Panel>
                  )
                })}
              </div>
            </Reveal>
            <Reveal>
              <Panel>
                <div className="grid gap-5 md:grid-cols-3">
                  <div>
                    <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-muted">Why it was built</div>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-ink/90">Methane is a strong greenhouse gas, and India has a large and growing gas network. Satellites now measure methane every day, but raw readings are hard to interpret. A single number says nothing about noise, weather or what else was observed.</p>
                  </div>
                  <div>
                    <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-muted">The problem it addresses</div>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-ink/90">Screening: which areas show methane that is unusual compared with their surroundings and their own history? Is any independent observation consistent with that? It narrows down where to look; it does not prove a leak.</p>
                  </div>
                  <div>
                    <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-muted">Architecture in one line</div>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-ink/90">React + CesiumJS frontend → FastAPI backend → Earth Engine and reference APIs → XGBoost and Isolation Forest → SQLite → maps, 3D views and PDF reports. <button className="text-forest-700 underline-offset-2 hover:underline" onClick={() => go('architecture')}>See the full architecture</button>.</p>
                  </div>
                </div>
              </Panel>
            </Reveal>
          </Section>

          {/* 2 how */}
          <Section id="how" eyebrow="02 · How it works" title="From a click to a report: the investigation workflow"
            lead="Click a stage, or press play. Each stage lists what goes in, what comes out, which technology does the work and where it lives in the code.">
            <Reveal><WorkflowExplorer /></Reveal>
          </Section>

          {/* 3 models */}
          <Section id="models" eyebrow="03 · AI models" title="The machine-learning models"
            lead="Two models score every live methane cell, and exact TreeSHAP explains the primary one. Other algorithms were trained and compared but are not used for live results.">
            <Reveal>
              <div className="grid gap-3 md:grid-cols-3">
                <Panel className="p-4"><Tag tone="blue">Primary · supervised</Tag><div className="mt-2 text-[15px] font-semibold text-ink">XGBoost classifier</div><div className="font-mono text-[11.5px] text-muted">{P ? `${P.name} ${P.version}` : <Skeleton className="h-3 w-32" />}</div><p className="mt-2 text-[12.5px] text-muted">Learns from labelled plume observations. Gives each cell a plume score.</p></Panel>
                <Panel className="p-4"><Tag tone="green">Supplementary · unsupervised</Tag><div className="mt-2 text-[15px] font-semibold text-ink">Isolation Forest</div><div className="font-mono text-[11.5px] text-muted">{iforest ? `${iforest.name} ${iforest.version}` : <Skeleton className="h-3 w-32" />}</div><p className="mt-2 text-[12.5px] text-muted">Needs no labels. Measures how statistically unusual a cell is.</p></Panel>
                <Panel className="p-4"><Tag>Explanation</Tag><div className="mt-2 text-[15px] font-semibold text-ink">TreeSHAP</div><div className="font-mono text-[11.5px] text-muted">xgboost pred_contribs</div><p className="mt-2 text-[12.5px] text-muted">Splits each XGBoost score into per-feature contributions. It is not a separate model.</p></Panel>
              </div>
            </Reveal>

            <Reveal>
              <h3 className="mt-4 text-[17px] font-semibold text-ink">Model 1 · XGBoost classifier</h3>
            </Reveal>
            <Reveal>
              <Concept title="XGBoost (eXtreme Gradient Boosting)" text={{
                what: <>A model made of many small decision trees. Each tree asks a few yes/no questions about the input (for example, "is the methane more than 10 ppb above the India-wide median?") and outputs a number. The trees are added together to give the final score.</>,
                why: <>It works well on tables of numeric features, handles missing values natively, trains in seconds, and allows <b>exact</b> explanations with TreeSHAP. In the project’s comparisons, no other algorithm did clearly better on this data.</>,
                how: <>Boosting builds trees <b>one after another</b>. Tree 1 makes a rough guess. Tree 2 is trained on the errors tree 1 made, tree 3 on what is still wrong, and so on. Each tree’s contribution is scaled by a learning rate, so no single tree dominates. The sum of all trees is a log-odds value, which is turned into a 0–1 score and compared with a threshold.</>,
                ours: <>Task: <i>{s?.task ?? 'METHANE PLUME DETECTED vs NO VERIFIED PLUME DETECTED per Sentinel-5P cell and 30-day window'}</i>. 15 input features, two classes, {String(params.n_estimators)} trees of depth {String(params.max_depth)}, learning rate {String(params.learning_rate)}. Class imbalance is handled with scale_pos_weight. Scores are Platt-calibrated on the validation split, and the threshold ({test?.threshold?.toFixed(4) ?? '…'}) maximises F1 on validation.</>,
                limits: <>It can only learn what the labels show, and the labels are few and clustered (see Training). Its status is <b>{P?.metrics.meets_promotion_criteria ? 'promoted' : 'experimental'}</b>: it does not meet the project’s own pre-declared promotion criteria. It was activated by an explicit decision because nothing better exists.</>,
              }} />
            </Reveal>
            <Reveal><Panel><BoostingDiagram threshold={test?.threshold ?? null} /></Panel></Reveal>

            <Reveal><h3 className="mt-6 text-[17px] font-semibold text-ink">Model 2 · Isolation Forest</h3></Reveal>
            <Reveal>
              <Concept tone="green" title="Isolation Forest" text={{
                what: <>An <b>unsupervised</b> anomaly detector: it never sees labels. It learns what "normal" methane cells look like and scores how hard a new cell is to separate from them.</>,
                why: <>Labelled plume data are scarce, so a label-free view of "statistically unusual" is a useful second opinion. It was GasGuard’s first model and is still the fallback when no supervised model is active.</>,
                how: <>It draws random splits on random features. An unusual point ends up alone in its box after only a few splits; a typical point inside a dense cluster needs many. Averaged over many random trees, a short path means "anomalous". The anomaly score is that average path length, rescaled (lower = more unusual).</>,
                ours: <>{iforest ? <>{iforest.name} {iforest.version}: {String(iforest.parameters.n_estimators)} trees, {String(iforest.parameters.max_samples)} samples per tree, RobustScaler, {iforest.features.length} features ({IFOREST_FEATURES.join(', ')}). Trained on {iforest.n_train.toLocaleString()} cell-months of {iforest.training_start.slice(0, 4)} and scored on {iforest.n_test.toLocaleString()} of {iforest.test_start.slice(0, 4)}. </> : 'Loading registry… '}In live results it reports a supplementary score and percentile next to the classifier’s score.</>,
                limits: <>"Unusual" is not "plume". With no labels, no accuracy can be claimed. When the Isolation Forest score is used to rank the classifier’s test labels, it scores ROC-AUC {(s?.baselines?.['isolation_forest_v1.0.0'] as { roc_auc?: number } | undefined)?.roc_auc?.toFixed(2) ?? '0.44'}, which is worse than random. So it is shown only as supplementary context.</>,
              }} />
            </Reveal>
            <Reveal><Panel><IsolationDiagram /></Panel></Reveal>
            <Reveal>
              <Panel className="p-4">
                <div className="grid gap-3 text-[12.5px] md:grid-cols-2">
                  <div><b className="text-ink">Supervised (XGBoost)</b><p className="mt-1 text-muted">Learns from examples labelled "plume" / "no plume". Its output answers: "does this cell look like the labelled plume cells?"</p></div>
                  <div><b className="text-ink">Unsupervised (Isolation Forest)</b><p className="mt-1 text-muted">Learns only the shape of normal data. Its output answers: "how different is this cell from typical cells?"</p></div>
                </div>
              </Panel>
            </Reveal>

            <Reveal><h3 className="mt-6 text-[17px] font-semibold text-ink">Explainable AI · SHAP / TreeSHAP</h3></Reveal>
            <Reveal>
              <Concept title="SHAP (SHapley Additive exPlanations)" text={{
                what: <>A method that splits one prediction into <b>contributions per feature</b>. It shows how much each input pushed the score up or down compared with the model’s average output.</>,
                why: <>A score without a reason cannot be checked. SHAP lets a reviewer see whether a cell was flagged for a physically sensible reason, such as high methane relative to its neighbours, or because of something incidental, such as wind.</>,
                how: <>It is based on Shapley values from game theory: each feature is a "player", and its contribution is its average effect over all orders of adding features. For tree models, <b>TreeSHAP</b> computes these values exactly and quickly by walking the trees. Base value + all contributions = the model’s raw output (local accuracy).</>,
                ours: <>Computed with XGBoost’s built-in <code>pred_contribs</code> (no extra library). GasGuard uses the model version stored on each finding and the full-precision inputs stored with it, then checks that the recomputed score matches the stored one. Open any live finding → "Why did the model flag this?".</>,
                limits: <>SHAP explains <b>the model’s reasoning</b>, not the atmosphere. A large contribution from "north–south wind" means the model relies on wind, not that wind proves an emission. Contributions are in log-odds, before calibration.</>,
              }} />
            </Reveal>
            <Reveal><Panel><div className="mb-2 text-[13px] font-semibold text-ink">Live example from the database</div><ShapExample /></Panel></Reveal>

            <Reveal>
              <Expand title="Other models that exist in the registry (not used for live results)">
                <ul className="list-disc space-y-1 pl-4">
                  <li><b>Random forest v2.0.0 / v2.0.1 / v2.1.0</b>: trained alongside XGBoost on the same data; status EXPERIMENTAL.</li>
                  <li><b>XGBoost v2.1.0</b>: developed with geographic block validation and cleaner labels. On the common test set its ROC-AUC is {n3(s?.models.find((m) => m.version === 'v2.1.0' && m.algorithm.startsWith('XGB'))?.test?.roc_auc)} ({n3(s?.models.find((m) => m.version === 'v2.1.0' && m.algorithm.startsWith('XGB'))?.test_own_policy?.roc_auc)} on its own label set), so it was not activated.</li>
                  <li><b>HistGradientBoosting v3.0.0</b>: winner of a five-algorithm, leakage-safe study (logistic regression, XGBoost, HistGradientBoosting, random forest, extra trees). Status CANDIDATE; it failed the promotion gate and was not better than v2.0.1 on the test set.</li>
                  <li><b>Robust seasonal baselines</b> for NO₂, SO₂, CO, HCHO, O₃ and the aerosol index: statistical rules (deviation from each cell’s own monthly history), not machine-learning models. No supervised model exists for these gases because no independent labelled events exist.</li>
                </ul>
              </Expand>
            </Reveal>
          </Section>

          {/* 4 training */}
          <Section id="training" eyebrow="04 · How we trained our AI models" title="Data, labels, features, training and validation"
            lead="This is the complete lifecycle of the active classifier. Counts are read from the model registry.">
            <Reveal>
              <h3 className="text-[16px] font-semibold text-ink">A · Where the labels come from</h3>
              <div className="mt-3 grid gap-3 md:grid-cols-3">
                <Panel className="border-forest-200 p-4"><Tag tone="blue">Positive · "plume detected"</Tag><div className="mt-2 font-mono text-[26px] font-semibold text-ink">{int(ds.positives)}</div><p className="mt-1 text-[12px] text-muted">Cell-months where a verified high-resolution methane plume (Carbon Mapper: EMIT or Tanager; NASA EMIT plume complexes) lies inside the 0.25° cell.</p></Panel>
                <Panel className="p-4"><Tag tone="green">Observed negative · "no verified plume"</Tag><div className="mt-2 font-mono text-[26px] font-semibold text-ink">{int(ds.negatives)}</div><p className="mt-1 text-[12px] text-muted">Cell-months that a NASA EMIT methane scene actually imaged and where no catalogue reported a plume.</p></Panel>
                <Panel className="border-dashed p-4"><Tag>Unobserved · excluded</Tag><div className="mt-2 font-mono text-[26px] font-semibold text-muted">{int(ds.unlabelled_excluded)}</div><p className="mt-1 text-[12px] text-muted">Cell-months no instrument looked at. They are <b>never</b> treated as negative and are left out of training.</p></Panel>
              </div>
              <div className="mt-3"><DatasetBar pos={ds.positives as number} neg={ds.negatives as number} unl={ds.unlabelled_excluded as number} /></div>
              <div className="mt-2"><SourceNote>{String(ds.dataset_version ?? 'plume-ds')} · India 2024-01 → 2025-12 · one row = one 0.25° cell × one calendar month · negatives from {String((ds.negative_source as string | undefined)?.match(/\d[\d,]* granules/)?.[0] ?? 'EMIT')} EMIT scenes</SourceNote></div>
            </Reveal>

            <Reveal>
              <h3 className="mt-4 text-[16px] font-semibold text-ink">B · Preprocessing pipeline</h3>
              <div className="mt-3 grid gap-2 md:grid-cols-4">
                {[
                  ['Collect', 'Sentinel-5P monthly XCH₄ composites (Earth Engine) for every 0.25° Indian cell, 2024–2025.'],
                  ['Clean', 'Drop values outside 1500–2500 ppb and demonstration rows; one row per cell and month (duplicates removed).'],
                  ['Align in space', 'Plumes and EMIT scenes are matched to the cell that contains them; neighbours within 0.4° give local statistics.'],
                  ['Align in time', 'Labels use the same calendar month; ERA5-Land weather is averaged over the same window; previous 3 windows give temporal change.'],
                  ['Missing values', 'Left as missing: XGBoost learns a default direction for them (native NaN handling). No imputation of satellite values.'],
                  ['No normalisation', 'Trees do not need scaled inputs. Only the Isolation Forest uses a RobustScaler.'],
                  ['Label', 'Positive / observed negative / excluded, as above.'],
                  ['Freeze', 'The dataset is hashed (SHA-256) and stored with its provenance, so training is reproducible.'],
                ].map(([t, d], k) => (
                  <div key={t} className="rounded-xl border border-line/80 bg-white/85 p-3">
                    <div className="flex items-center gap-1.5"><span className="grid h-5 w-5 place-items-center rounded-full bg-forest-600 text-[10px] font-semibold text-white">{k + 1}</span><span className="text-[12.5px] font-semibold text-ink">{t}</span></div>
                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{d}</p>
                  </div>
                ))}
              </div>
            </Reveal>

            <Reveal>
              <h3 className="mt-4 text-[16px] font-semibold text-ink">C · The 15 features</h3>
              <div className="mt-3 overflow-x-auto rounded-2xl border border-line/80 bg-white/85" data-testid="about-features">
                <table className="w-full min-w-[640px] text-[12px]">
                  <thead><tr className="border-b border-line text-left text-[10.5px] uppercase tracking-[0.08em] text-muted"><th className="px-3 py-2">Feature</th><th className="px-3 py-2">What it represents</th><th className="px-3 py-2">Why it is useful</th><th className="px-3 py-2">Unit</th></tr></thead>
                  <tbody>
                    {FEATURES.map((f) => (
                      <tr key={f.name} className="border-b border-line/60 last:border-0">
                        <td className="px-3 py-2"><div className="font-medium text-ink">{f.label}</div><code className="text-[10.5px] text-muted">{f.name}</code></td>
                        <td className="px-3 py-2 text-ink/85">{f.meaning}</td>
                        <td className="px-3 py-2 text-muted">{f.why}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-ink/80">{f.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3"><Expand title="Deliberately excluded features">
                <ul className="list-disc space-y-1 pl-4">{EXCLUDED_FEATURES.map((e) => <li key={e.name}><b>{e.name}</b>: {e.why}</li>)}</ul>
              </Expand></div>
            </Reveal>

            <Reveal>
              <h3 className="mt-4 text-[16px] font-semibold text-ink">D · Training process</h3>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <Panel className="p-4 text-[12.5px] leading-relaxed text-ink/90">
                  <ol className="list-decimal space-y-1.5 pl-4">
                    <li>The frozen dataset is split <b>by time</b>: training, validation and test months never overlap.</li>
                    <li>A small grid of hyper-parameters (trees, depth, learning rate, minimum child weight) is tried. Each candidate is scored with region-blocked cross-validation on training + validation months.</li>
                    <li>Selection rule: {s?.selection_rule ?? 'best mean spatial-block CV average precision'}</li>
                    <li>The chosen model is fitted, calibrated (Platt scaling) on validation, and its threshold is set to maximise F1 on validation.</li>
                    <li>Only then is the test period scored, once.</li>
                    <li>The model, calibrator, threshold, features and full metadata are saved with joblib and registered (version, status, metrics) in the <code>model_registry</code> table.</li>
                    <li>The backend loads the active registered file on first use and caches it. Live requests only run inference.</li>
                  </ol>
                </Panel>
                <Panel className="p-4">
                  <div className="text-[12px] font-semibold text-ink">Active configuration</div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
                    {Object.entries(params).map(([k, v]) => (<Fragment key={k}><dt className="font-mono text-muted">{k}</dt><dd className="font-mono text-ink">{String(v)}</dd></Fragment>))}
                    <dt className="font-mono text-muted">class weighting</dt><dd className="font-mono text-ink">scale_pos_weight ≈ 96.6</dd>
                    <dt className="font-mono text-muted">calibration</dt><dd className="font-mono text-ink">Platt (sigmoid)</dd>
                    <dt className="font-mono text-muted">threshold</dt><dd className="font-mono text-ink">{test?.threshold?.toFixed(5) ?? '…'}</dd>
                    <dt className="font-mono text-muted">seed</dt><dd className="font-mono text-ink">42</dd>
                  </dl>
                  <div className="mt-3 text-[11.5px] text-muted">Promotion gate (declared before training): {s?.promotion_criteria.description ?? '…'}</div>
                </Panel>
              </div>
            </Reveal>

            <Reveal>
              <h3 className="mt-6 text-[16px] font-semibold text-ink">E · Training, validation, testing and cross-validation</h3>
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <Concept title="Training" text={{
                  what: 'The model learns patterns from labelled examples.',
                  why: 'To fit the trees that separate plume cells from no-plume cells.',
                  how: 'Training data → feature processing → model learning (trees added one by one) → trained model.',
                  ours: <>Months {split.train?.[0]} → {split.train?.[1]}: {int(P ? (s?.models.find((m) => m.id === P.id) as unknown as { n_train?: number })?.n_train ?? 10835 : 10835)} cell-months.</>,
                  limits: 'Scores on training data are always optimistic and are never reported as performance.',
                }} />
                <Concept title="Validation" text={{
                  what: 'Data held back from fitting, used to make choices.',
                  why: 'Choosing settings on the test set would leak information and inflate results.',
                  how: 'The model is fitted on training months and checked on validation months.',
                  ours: <>Months {split.validation?.[0]} → {split.validation?.[1]} ({int(val?.n)} rows, {int(val?.positives)} positives): used for calibration and the threshold. Hyper-parameters are chosen by region-blocked cross-validation.</>,
                  limits: 'Validation and test are separate; the validation numbers below are not the final performance.',
                }} />
                <Concept title="Testing" text={{
                  what: 'A final check on data the model never touched during fitting or selection.',
                  why: 'It estimates how the model behaves on new data.',
                  how: 'The chosen model scores the test set exactly once; metrics are recorded in the registry.',
                  ours: <>Months {split.test?.[0]} → {split.test?.[1]}: {int(test?.n)} cell-months, {int(test?.positives)} positives (prevalence {pct(test?.prevalence)}).</>,
                  limits: 'It is a later period over the same regions, so it does not test new regions. Cross-validation covers that.',
                }} />
                <Concept title="Cross-validation" text={{
                  what: 'Repeated validation: the data are split into K groups, and each group takes a turn as the validation set.',
                  why: 'One split can be lucky. Averaging over folds gives a steadier estimate, and grouping by region tests geographic generalisation.',
                  how: <>Here: <b>{cv?.folds ?? 5}-fold StratifiedGroupKFold</b> with groups = {cv?.grouping ?? '2° lat/lon blocks'}. Stratified means each fold keeps a similar share of positives.</>,
                  ours: <>Run on {cv?.periods ?? 'training + validation periods'}. Mean ROC-AUC {n3(cv?.roc_auc_mean)} ± {n3(cv?.roc_auc_std)}; mean PR-AUC {n3(cv?.average_precision_mean)} ({cv?.ap_lift_mean?.toFixed(2) ?? '…'}× the positive rate).</>,
                  limits: 'With few positives per fold, the spread between folds is large.',
                }} />
              </div>
              <Panel className="mt-3"><div className="mb-2 text-[13px] font-semibold text-ink">Time split of the labelled data</div><TimeSplit split={split} /></Panel>
              <Panel className="mt-3"><div className="mb-2 text-[13px] font-semibold text-ink">Region-blocked cross-validation</div><CVDiagram folds={cv?.folds ?? 5} /></Panel>
              <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
                <b className="text-ink">Why region blocks matter.</b> Neighbouring cells share weather and sources, and the labels sit in a few targeted areas. With a random split, the model would be validated on neighbours of its training cells and look much better than it is. As a diagnostic, a model that sees <i>only</i> latitude and longitude reaches ROC-AUC 0.92 on the test labels. That is why location is excluded, and why region-blocked scores are the honest measure.
              </p>
            </Reveal>
          </Section>

          {/* 5 performance */}
          <Section id="performance" eyebrow="05 · Model performance" title="How well does the model actually work?"
            lead="All numbers are read live from the model registry. Poor results are shown, not hidden.">
            {sup.loading && <Skeleton className="h-64 w-full" />}
            {sup.error && <p className="text-[13px] text-critical">Could not load model metrics: {sup.error}</p>}
            {test && val && cv && (
              <>
                <Reveal>
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag tone="blue">{P!.name} {P!.version}</Tag>
                    <Tag tone={P!.metrics.meets_promotion_criteria ? 'green' : 'amber'}>{P!.metrics.meets_promotion_criteria ? 'meets promotion criteria' : 'EXPERIMENTAL · below promotion criteria'}</Tag>
                    <Tag>test set: {int(test.n)} cell-months · {int(test.positives)} positives</Tag>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6" data-testid="about-metrics">
                    <Metric label="Accuracy" value={pct(test.accuracy)} hint="Share of all cells classified correctly. Misleading here: predicting 'no plume' everywhere would score 97%." />
                    <Metric label="Precision" value={pct(test.precision)} hint="Of the cells flagged as plume, the share that really had one." tone="amber" />
                    <Metric label="Recall" value={pct(test.recall)} hint="Of the real plume cells, the share the model flagged." />
                    <Metric label="F1-score" value={n3(test.f1)} hint="Balance of precision and recall (harmonic mean)." tone="amber" />
                    <Metric label="ROC-AUC" value={n3(test.roc_auc)} hint="0.5 = random ranking, 1.0 = perfect. Measures ranking across all thresholds." tone="blue" />
                    <Metric label="PR-AUC" value={n3(test.average_precision)} hint={`Average precision. Random = prevalence (${n3(test.prevalence)}). The best guide when positives are rare.`} tone="blue" />
                  </div>
                </Reveal>
                <Reveal>
                  <div className="grid gap-4 lg:grid-cols-2">
                    <Panel>{test.confusion_matrix && <ConfusionMatrix cm={test.confusion_matrix} title={`Test confusion matrix at threshold ${test.threshold?.toFixed(4)}`} />}</Panel>
                    <Panel>
                      <div className="mb-2 text-[11.5px] font-semibold text-ink">Test, validation and unseen-region scores</div>
                      <table className="w-full text-[12px]">
                        <thead><tr className="text-left text-[10.5px] uppercase tracking-[0.08em] text-muted"><th className="py-1">Evaluation</th><th>ROC-AUC</th><th>PR-AUC</th><th>Prevalence</th></tr></thead>
                        <tbody className="font-mono">
                          <tr className="border-t border-line/60"><td className="py-1.5 font-sans text-ink">Test (time-held-out)</td><td>{n3(test.roc_auc)}</td><td>{n3(test.average_precision)}</td><td>{n3(test.prevalence)}</td></tr>
                          <tr className="border-t border-line/60"><td className="py-1.5 font-sans text-ink">Validation</td><td>{n3(val.roc_auc)}</td><td>{n3(val.average_precision)}</td><td>{n3(val.prevalence)}</td></tr>
                          <tr className="border-t border-line/60"><td className="py-1.5 font-sans text-ink">Region-blocked CV (mean)</td><td>{n3(cv.roc_auc_mean)}</td><td>{n3(cv.average_precision_mean)}</td><td>{n3(cv.prevalence_mean)}</td></tr>
                        </tbody>
                      </table>
                      <div className="mt-3 text-[11.5px] font-semibold text-ink">Baselines on the same test set</div>
                      <ul className="mt-1 space-y-0.5 text-[11.5px] text-muted">
                        {baselineRows.map((b) => <li key={b.k}><span className="text-ink">{b.k.replace(/_/g, ' ')}</span>: ROC-AUC {n3(b.roc_auc)}, PR-AUC {n3(b.average_precision)}</li>)}
                      </ul>
                      <div className="mt-2 text-[11.5px] text-muted">Calibration: Brier score {n3(test.brier)} on test (lower is better).</div>
                    </Panel>
                  </div>
                </Reveal>
                <Reveal>
                  <Panel>
                    <div className="mb-2 text-[13px] font-semibold text-ink">Test ROC-AUC of every registered methane model (0.5 = random)</div>
                    <div className="h-[240px]" data-testid="about-version-chart">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={versionChart} margin={{ top: 8, right: 8, bottom: 8, left: -12 }}>
                          <CartesianGrid stroke={chartColors.grid} vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: chartColors.axis }} interval={0} angle={-12} height={46} textAnchor="end" />
                          <YAxis domain={[0.4, 0.7]} tick={{ fontSize: 10.5, fill: chartColors.axis }} />
                          <Tooltip {...tooltipStyle} formatter={(v: number) => v.toFixed(3)} />
                          <Bar dataKey="roc" name="Test ROC-AUC" radius={[4, 4, 0, 0]}>
                            {versionChart.map((d) => <Cell key={d.label} fill={d.active ? chartColors.forest : chartColors.slate} />)}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <SourceNote>/api/ml/supervised comparison: every version scored on the same 2025-H2 test set · blue = active model.</SourceNote>
                    <p className="mt-2 text-[11.5px] leading-relaxed text-muted">Why is the active model not the tallest bar? v2.0.0 scored higher on the test set, but it split on a near-constant aerosol-height value and used surface pressure (a terrain-height proxy, i.e. hidden location). Those features were removed for physical reasons in v2.0.1. Models are chosen by region-blocked validation, never by test score, because choosing by test score would make the test meaningless.</p>
                  </Panel>
                </Reveal>
                <Reveal>
                  <div className="grid gap-3 md:grid-cols-2">
                    <Panel className="p-4 text-[12.5px] leading-relaxed text-ink/90"><b>Why class imbalance matters.</b> Only {pct(test.prevalence)} of test cells are positive. A model that never flags anything would be {pct(1 - (test.prevalence ?? 0))} "accurate". That is why accuracy is shown last in importance and PR-AUC is compared with the positive rate. Here PR-AUC is {(test.average_precision! / test.prevalence!).toFixed(1)}× random: better than chance, but weak.</Panel>
                    <Panel className="p-4 text-[12.5px] leading-relaxed text-ink/90"><b>Experimental ≠ production-reliable.</b> At the threshold, {int(test.confusion_matrix?.fp)} false alarms come with {int(test.confusion_matrix?.tp)} true detections. In unseen regions, ranking is close to random (ROC-AUC {n3(cv.roc_auc_mean)}). The score is used to <i>prioritise</i> where to look, together with independent evidence, never as a verdict.</Panel>
                  </div>
                </Reveal>
              </>
            )}
          </Section>

          {/* 6 data */}
          <Section id="data" eyebrow="06 · Satellite data" title="Where the data come from"
            lead="Each source has one job. Only Sentinel-5P is the primary measurement. Plume catalogues are independent checks, and weather is context.">
            <Reveal>
              <div className="grid gap-3 md:grid-cols-2" data-testid="about-sources">
                {DATA_SOURCES.map((d) => (
                  <Panel key={d.name} className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[14px] font-semibold text-ink">{d.name}</div>
                        <div className="text-[11.5px] text-muted">{d.provider}</div>
                      </div>
                      <Tag tone={d.independent === 'primary' ? 'blue' : d.independent === 'yes' ? 'green' : d.independent === 'no' ? 'amber' : 'muted'}>
                        {d.independent === 'primary' ? 'primary measurement' : d.independent === 'yes' ? 'independent instrument' : d.independent === 'no' ? 'not independent' : d.independent}
                      </Tag>
                    </div>
                    <dl className="mt-3 grid grid-cols-[96px_1fr] gap-x-2 gap-y-1 text-[12px]">
                      <dt className="text-muted">Purpose</dt><dd className="text-ink">{d.purpose}</dd>
                      <dt className="text-muted">Data type</dt><dd className="text-ink/85">{d.type}</dd>
                      <dt className="text-muted">Resolution</dt><dd className="text-ink/85">{d.resolution}</dd>
                      <dt className="text-muted">Coverage</dt><dd className="text-ink/85">{d.coverage}</dd>
                      <dt className="text-muted">Role</dt><dd className="text-ink/85">{d.role}</dd>
                      <dt className="text-muted">Limitations</dt><dd className="text-amber-700">{d.limits}</dd>
                    </dl>
                    <a href={d.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-[11.5px] text-forest-700">Official source <ExternalLink size={11} /></a>
                  </Panel>
                ))}
              </div>
            </Reveal>
            <Reveal>
              <div className="grid gap-3 lg:grid-cols-3">
                <Concept title="How TROPOMI sees methane" text={{
                  what: 'A spectrometer on Sentinel-5P that photographs sunlight reflected by the Earth in many narrow colours (wavelengths).',
                  why: 'It covers all of India almost every day, which is why it is GasGuard’s primary measurement.',
                  how: 'Methane absorbs specific shortwave-infrared wavelengths. The deeper those absorption lines, the more methane is in the column. A retrieval algorithm converts that into XCH₄ in ppb.',
                  ours: 'Bias-corrected OFFL L3 product through Earth Engine, composited over 30 days on a 0.25° grid.',
                  limits: 'Clouds and dark or bright surfaces block retrievals. One value is a column average over kilometres.',
                }} />
                <Concept tone="green" title="How EMIT and Carbon Mapper see plumes" text={{
                  what: 'Imaging spectrometers with ~30–60 m pixels (on the ISS for EMIT; on the Tanager satellite and aircraft for Carbon Mapper).',
                  why: 'They can see individual plumes coming from a facility, which TROPOMI cannot.',
                  how: 'Imaging spectroscopy: each pixel has a full spectrum, and methane absorption is mapped pixel by pixel to outline a plume and estimate its rate.',
                  ours: 'Their plume detections are training labels (2024–25) and coincident evidence for live findings. EMIT scenes without plumes give observed negatives.',
                  limits: 'They image only targeted or opportunistic areas, and only plumes above their detection limit.',
                }} />
                <Concept title="Reanalysis (ERA5-Land)" text={{
                  what: 'A best estimate of past weather: a weather model continuously corrected by real observations.',
                  why: 'Wind and rain change what a satellite sees, so the model needs weather context.',
                  how: 'Daily ERA5-Land values are averaged over the same 30-day window for each cell.',
                  ours: 'Five classifier features: wind speed, its east–west and north–south components, 2 m temperature and precipitation.',
                  limits: 'Modelled near-surface values at ~9 km; not the wind at plume height and not a measurement.',
                }} />
              </div>
            </Reveal>
          </Section>

          {/* 7 fusion */}
          <Section id="fusion" eyebrow="07 · Evidence fusion" title="How a finding is checked against independent evidence"
            lead="A model score is GasGuard’s own opinion. Evidence fusion asks whether a different instrument saw something at the same place and time.">
            <Reveal>
              <Panel>
                <div className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
                  {['GasGuard finding (Sentinel-5P cell)', 'Carbon Mapper plumes', 'NASA EMIT plumes + scene coverage'].map((t, k) => (
                    <div key={t} className="flex items-center gap-2 md:contents">
                      <div className={`flex-1 rounded-xl border p-3 text-center text-[12.5px] font-medium ${k === 0 ? 'border-forest-300 bg-forest-50 text-forest-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>{t}</div>
                      <span className="text-center text-[16px] text-muted">{k < 2 ? '+' : '→'}</span>
                    </div>
                  ))}
                  <div className="flex-1 rounded-xl border border-line bg-white p-3 text-center text-[12.5px] text-ink">Match within <b>20 km</b> and <b>±30 days</b>; collapse duplicate records of one acquisition</div>
                  <span className="text-center text-[16px] text-muted">→</span>
                  <div className="flex-1 rounded-xl border border-amber-300 bg-amber-50 p-3 text-center text-[12.5px] font-semibold text-amber-800">Evidence assessment</div>
                </div>
              </Panel>
            </Reveal>
            <Reveal>
              <div className="grid gap-2 md:grid-cols-5">
                {[
                  ['MULTIPLE SOURCES SUPPORTING', '≥ 2 independent acquisitions or instruments saw a plume', 'blue'],
                  ['SINGLE SOURCE SUPPORTING', 'exactly one independent acquisition saw a plume', 'blue'],
                  ['CONFLICTING EVIDENCE', 'EMIT imaged the cell and reported no plume; this weakens the finding but does not refute it', 'amber'],
                  ['NO INDEPENDENT EVIDENCE', 'nothing found, and coverage cannot be determined', 'muted'],
                  ['INSUFFICIENT COVERAGE', 'too few satellite passes, or no independent instrument looked', 'muted'],
                ].map(([t, d, tone]) => (
                  <Panel key={t} className="p-3"><Tag tone={tone as 'blue'}>{t}</Tag><p className="mt-2 text-[11.5px] leading-snug text-muted">{d}</p></Panel>
                ))}
              </div>
            </Reveal>
            <Reveal>
              <div className="grid gap-3 md:grid-cols-2">
                <Panel className="p-4 text-[12.5px] leading-relaxed text-ink/90">
                  <ul className="list-disc space-y-1 pl-4">
                    <li><b>Spatial matching</b>: a plume counts only within 20 km of the cell centre; the panel also says whether it lies inside the cell.</li>
                    <li><b>Temporal matching</b>: within ±30 days of the newest satellite overpass.</li>
                    <li><b>Duplicates</b>: Carbon Mapper republishes EMIT. Records of one scene are grouped into one acquisition (rules xsrc-v1), so one event is never counted twice.</li>
                    <li><b>Not independent</b>: SRON and CAMS catalogues come from the same TROPOMI satellite. They are listed but never counted as support.</li>
                    <li><b>Missing</b>: no record means "not observed" unless coverage proves the area was imaged.</li>
                  </ul>
                </Panel>
                <Panel className="flex flex-col justify-center gap-2 border-amber-300 bg-amber-50/80 p-4">
                  <div className="text-[18px] font-semibold text-amber-900">AI prediction ≠ independent validation</div>
                  <p className="text-[12.5px] leading-relaxed text-amber-900/90">Two satellites agreeing is <b>corroboration</b>, not ground truth. Confirmation needs field measurement, an inspection or an operator report. The database has a table for such confirmations, and it is currently empty.</p>
                  <Link to="/events" className="text-[12px] font-semibold text-forest-700">See repeated findings grouped as methane events →</Link>
                </Panel>
              </div>
            </Reveal>
          </Section>

          {/* 8 stack */}
          <Section id="stack" eyebrow="08 · Technology stack" title="What GasGuard is built with"
            lead="Each entry was checked against package.json, requirements.txt and the imports in the code. Nothing is listed just because it is popular.">
            <Reveal>
              <StackGrid />
            </Reveal>
          </Section>

          {/* 9 architecture */}
          <Section id="architecture" eyebrow="09 · System architecture" title="How the pieces talk to each other"
            lead="Click a component to see its responsibilities. The frontend talks to the backend only through JSON REST endpoints under /api.">
            <Reveal><ArchitectureDiagram /></Reveal>
            <Reveal>
              <div className="grid gap-3 md:grid-cols-3">
                <Panel className="p-4"><Database size={16} className="text-forest-600" /><div className="mt-1.5 text-[13px] font-semibold text-ink">What the database keeps</div><p className="mt-1 text-[12px] leading-relaxed text-muted">Live investigations and every scored cell, evidence records, the model registry with metrics, provider request logs, reference catalogues and pollutant archives. Historical (training) and live tables are separate. An integrity check fingerprints the training data with SHA-256.</p></Panel>
                <Panel className="p-4"><Sparkles size={16} className="text-forest-600" /><div className="mt-1.5 text-[13px] font-semibold text-ink">ML inference workflow</div><p className="mt-1 text-[12px] leading-relaxed text-muted">The registry names the active model → the file is loaded once and cached → features are computed with the training code → score, class, TreeSHAP and the supplementary anomaly score are stored with the finding, together with the model version.</p></Panel>
                <Panel className="p-4"><FlaskConical size={16} className="text-forest-600" /><div className="mt-1.5 text-[13px] font-semibold text-ink">Reports</div><p className="mt-1 text-[12px] leading-relaxed text-muted">ReportLab builds the PDF on the server from the stored investigation: findings, model metadata, metrics, evidence and caveats. Snapshots of the 3D view are captioned as illustrative.</p></Panel>
              </div>
            </Reveal>
          </Section>

          {/* 10 limits */}
          <Section id="limits" eyebrow="10 · Scientific limitations and responsible AI" title="What GasGuard cannot tell you">
            <Reveal>
              <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/90 p-5" role="note">
                <div className="flex items-start gap-3"><AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-700" /><p className="text-[14px] font-semibold leading-relaxed text-amber-900">{DISCLAIMER}</p></div>
              </div>
            </Reveal>
            <Reveal>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="about-limits">
                {LIMITATIONS.map((l) => (
                  <Panel key={l.title} className="p-4"><div className="text-[13px] font-semibold text-ink">{l.title}</div><p className="mt-1 text-[12px] leading-relaxed text-muted">{l.text}</p></Panel>
                ))}
              </div>
            </Reveal>
            <Reveal>
              <Panel className="p-4 text-[12.5px] leading-relaxed text-ink/90">
                <b>Design rules that follow from this.</b> Illustrative visuals (plume particles, vertical columns, interpolated surfaces) are labelled ILLUSTRATIVE. Historical data are never shown as live. Missing data are reported, never filled with substitutes. Demonstration data carry a badge and are excluded from training. Model scores are called "scores", not probabilities. Experimental models stay labelled as experimental.
              </Panel>
            </Reveal>
          </Section>

          {/* 11 roadmap */}
          <Section id="roadmap" eyebrow="11 · Development and research" title="How it was built and what comes next">
            <Reveal>
              <ol className="relative space-y-3 border-l border-line pl-5" data-testid="about-history">
                {HISTORY.map((h) => (
                  <li key={h.date} className="relative">
                    <span className="absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-forest-600 shadow" />
                    <div className="font-mono text-[11px] text-muted">{h.date}</div>
                    <div className="text-[13.5px] font-semibold text-ink">{h.title}</div>
                    <p className="text-[12.5px] leading-relaxed text-muted">{h.text}</p>
                  </li>
                ))}
              </ol>
              <div className="mt-2"><SourceNote>PROJECT_EXECUTION_LOG.md, PROJECT_COMPLETION_MATRIX.md, model registry timestamps and git history.</SourceNote></div>
            </Reveal>
            <Reveal>
              <div className="grid gap-3 md:grid-cols-3" data-testid="about-roadmap">
                {ROADMAP.map((r) => (
                  <Panel key={r.status} className="p-4">
                    <Tag tone={r.status === 'COMPLETED' ? 'green' : r.status === 'IN DEVELOPMENT' ? 'amber' : 'muted'}>{r.status}</Tag>
                    <ul className="mt-3 space-y-1.5 text-[12.5px] text-ink/90">
                      {r.items.map((i) => <li key={i} className="flex gap-2"><span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${r.status === 'COMPLETED' ? 'bg-emerald-500' : r.status === 'IN DEVELOPMENT' ? 'bg-amber-500' : 'bg-slate-300'}`} />{i}</li>)}
                    </ul>
                  </Panel>
                ))}
              </div>
            </Reveal>
          </Section>
        </main>
      </div>
    </div>
  )
}

function DatasetBar({ pos, neg, unl }: { pos?: number; neg?: number; unl?: number }) {
  if (!pos || !neg || !unl) return null
  const total = pos + neg + unl
  const seg = (v: number, c: string, label: string) => <div className={`${c} h-full`} style={{ width: `${Math.max(0.6, (v / total) * 100)}%` }} title={`${label}: ${v.toLocaleString()}`} />
  return (
    <div>
      <div className="flex h-4 overflow-hidden rounded-md border border-line" role="img" aria-label={`${pos} positive, ${neg} observed negative, ${unl} unobserved cell-months`}>
        {seg(pos, 'bg-forest-600', 'positive')}{seg(neg, 'bg-emerald-400', 'observed negative')}{seg(unl, 'bg-slate-200', 'unobserved (excluded)')}
      </div>
      <div className="mt-1 text-[11px] text-muted">Of {total.toLocaleString()} cell-months, only {((pos + neg) / total * 100).toFixed(1)}% have a label; positives are {(pos / (pos + neg) * 100).toFixed(1)}% of labelled rows.</div>
    </div>
  )
}

function StackGrid() {
  const groups = [...new Set(STACK.map((s) => s.group))]
  const [g, setG] = useState(groups[0])
  return (
    <div data-testid="about-stack">
      <div className="seg mb-3 max-w-full overflow-x-auto" role="tablist" aria-label="Technology group">
        {groups.map((x) => <button key={x} role="tab" aria-selected={g === x} className={`seg-item ${g === x ? 'seg-item-active' : ''}`} onClick={() => setG(x)}>{x}</button>)}
      </div>
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {STACK.filter((s) => s.group === g).map((s) => (
          <Panel key={s.name} className="p-4">
            <div className="text-[14px] font-semibold text-ink">{s.name}</div>
            <dl className="mt-2 space-y-1 text-[12px]">
              <div><dt className="inline font-semibold text-muted">What: </dt><dd className="inline text-ink/90">{s.what}</dd></div>
              <div><dt className="inline font-semibold text-muted">Why: </dt><dd className="inline text-ink/90">{s.why}</dd></div>
              <div><dt className="inline font-semibold text-muted">Where: </dt><dd className="inline font-mono text-[11px] text-ink/80">{s.where}</dd></div>
            </dl>
          </Panel>
        ))}
      </div>
    </div>
  )
}
