import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, Pause, Play, RotateCcw } from 'lucide-react'
import { ARCHITECTURE, WORKFLOW } from './content'

/* ----------------------------------------------------------------------------------------------- shared */
export function Tag({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'blue' | 'green' | 'amber' | 'red' }) {
  const cls = {
    muted: 'border-line bg-mist text-muted',
    blue: 'border-forest-200 bg-forest-50 text-forest-700',
    green: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    amber: 'border-amber-300 bg-amber-50 text-amber-700',
    red: 'border-red-200 bg-red-50 text-critical',
  }[tone]
  return <span className={`chip ${cls}`}>{children}</span>
}

export function IllustrationLabel({ children = 'Schematic illustration — not GasGuard data' }: { children?: ReactNode }) {
  return <div className="mb-2 inline-flex items-center gap-1 rounded-md border border-dashed border-line bg-white/70 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted">{children}</div>
}

const CONCEPT_TABS = [
  ['what', 'What is it?'],
  ['why', 'Why we use it'],
  ['how', 'How it works'],
  ['ours', 'In GasGuard'],
  ['limits', 'Limitations'],
] as const
export type ConceptText = Record<(typeof CONCEPT_TABS)[number][0], ReactNode>

/** The five-question explanation used for every technical concept on the page. */
export function Concept({ title, text, tone = 'blue', defaultTab = 'what' }: { title: string; text: ConceptText; tone?: 'blue' | 'green'; defaultTab?: keyof ConceptText }) {
  const [tab, setTab] = useState<keyof ConceptText>(defaultTab)
  return (
    <div className="rounded-2xl border border-line/80 bg-white/80 p-4 shadow-[0_1px_2px_rgba(20,33,58,0.04)] backdrop-blur" data-testid={`concept-${title}`}>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[14px] font-semibold text-ink">{title}</h4>
        <div className="seg" role="tablist" aria-label={`${title} explanation`}>
          {CONCEPT_TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={`seg-item ${tab === k ? 'seg-item-active' : ''}`} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
      </div>
      <div className={`border-l-2 pl-3 text-[13px] leading-relaxed text-ink/90 ${tone === 'green' ? 'border-emerald-400' : 'border-forest-400'}`} role="tabpanel">{text[tab]}</div>
    </div>
  )
}

export function Expand({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-line/70 bg-white/60 px-3 py-2">
      <summary className="cursor-pointer list-none text-[12px] font-semibold text-forest-700"><span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>{title}</summary>
      <div className="mt-2 text-[12.5px] leading-relaxed text-ink/85">{children}</div>
    </details>
  )
}

/* ----------------------------------------------------------------------------------------------- workflow */
export function WorkflowExplorer() {
  const [i, setI] = useState(0)
  const [play, setPlay] = useState(false)
  useEffect(() => {
    if (!play) return
    const t = window.setInterval(() => setI((v) => (v + 1) % WORKFLOW.length), 2600)
    return () => window.clearInterval(t)
  }, [play])
  const s = WORKFLOW[i]
  return (
    <div className="grid gap-4 lg:grid-cols-[300px_1fr]" data-testid="about-workflow">
      <ol className="relative space-y-1">
        <span aria-hidden className="absolute bottom-3 left-[15px] top-3 w-px bg-line" />
        <span aria-hidden className="absolute left-[15px] top-3 w-px bg-forest-500 transition-all duration-500" style={{ height: `calc(${(i / (WORKFLOW.length - 1)) * 100}% - 24px)` }} />
        {WORKFLOW.map((w, k) => (
          <li key={w.id}>
            <button onClick={() => { setI(k); setPlay(false) }} aria-current={k === i ? 'step' : undefined}
              className={`relative flex w-full items-center gap-3 rounded-lg px-1.5 py-1.5 text-left transition-colors ${k === i ? 'bg-forest-50' : 'hover:bg-mist'}`}>
              <span className={`relative z-10 grid h-[19px] w-[19px] shrink-0 place-items-center rounded-full border text-[9.5px] font-semibold transition-colors ${k <= i ? 'border-forest-500 bg-forest-600 text-white' : 'border-line bg-white text-muted'}`}>{k + 1}</span>
              <span className={`text-[12.5px] ${k === i ? 'font-semibold text-ink' : 'text-ink/80'}`}>{w.title}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="rounded-2xl border border-line/80 bg-white/85 p-5 backdrop-blur" aria-live="polite">
        <div className="mb-3 flex items-center justify-between">
          <div className="eyebrow">Stage {i + 1} of {WORKFLOW.length}</div>
          <div className="flex gap-1">
            <button className="icon-btn h-7 w-7" onClick={() => setPlay((p) => !p)} aria-label={play ? 'Pause walkthrough' : 'Play walkthrough'}>{play ? <Pause size={14} /> : <Play size={14} />}</button>
            <button className="icon-btn h-7 w-7" onClick={() => { setI(0); setPlay(false) }} aria-label="Restart"><RotateCcw size={14} /></button>
          </div>
        </div>
        <h4 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">{s.title}</h4>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink">{s.simple}</p>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <Box k="Data in" v={s.input} />
          <Box k="Output" v={s.output} />
        </div>
        <div className="mt-3 rounded-xl bg-mist/70 p-3">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-muted">What happens technically</div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-ink/90">{s.technical}</p>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11.5px]">
          <Tag tone="blue">{s.tech}</Tag>
          <span className="font-mono text-[10.5px] text-muted">{s.source}</span>
        </div>
      </div>
    </div>
  )
}

function Box({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-xl border border-line/70 bg-white p-2.5">
      <div className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-muted">{k}</div>
      <div className="mt-0.5 text-[12.5px] text-ink">{v}</div>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------- boosting */
function MiniTree({ label, note, highlight }: { label: string; note: string; highlight: boolean }) {
  return (
    <div className={`flex flex-col items-center rounded-xl border p-2 transition-all duration-500 ${highlight ? 'border-forest-400 bg-forest-50 shadow-sm' : 'border-line bg-white'}`}>
      <svg viewBox="0 0 90 62" className="h-14 w-20" aria-hidden>
        <g stroke="#94a0b4" strokeWidth="1.2">
          <line x1="45" y1="10" x2="22" y2="32" /><line x1="45" y1="10" x2="68" y2="32" />
          <line x1="22" y1="32" x2="10" y2="54" /><line x1="22" y1="32" x2="34" y2="54" />
          <line x1="68" y1="32" x2="56" y2="54" /><line x1="68" y1="32" x2="80" y2="54" />
        </g>
        <circle cx="45" cy="10" r="5" fill={highlight ? '#2459e8' : '#6b7890'} />
        {[22, 68].map((x) => <circle key={x} cx={x} cy="32" r="4.5" fill={highlight ? '#5b86f0' : '#94a0b4'} />)}
        {[10, 34, 56, 80].map((x, k) => <rect key={x} x={x - 5} y="49" width="10" height="10" rx="2" fill={k === 1 && highlight ? '#b45309' : '#cfd7e3'} />)}
      </svg>
      <div className="text-[11.5px] font-semibold text-ink">{label}</div>
      <div className="text-center text-[10px] leading-tight text-muted">{note}</div>
    </div>
  )
}

export function BoostingDiagram({ threshold }: { threshold: number | null }) {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setStep((s) => (s + 1) % 6), 1400)
    return () => window.clearInterval(t)
  }, [])
  const Arrow = () => <ArrowRight className="hidden shrink-0 text-muted md:block" size={16} />
  return (
    <div data-testid="about-boosting">
      <IllustrationLabel>Schematic of gradient boosting — the real model has 150 trees of depth 3</IllustrationLabel>
      <div className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
        <div className={`rounded-xl border p-2 text-center transition-colors ${step === 0 ? 'border-forest-400 bg-forest-50' : 'border-line bg-white'}`}>
          <div className="text-[11.5px] font-semibold text-ink">15 input features</div>
          <div className="text-[10px] text-muted">one grid cell, one 30-day window</div>
        </div>
        <Arrow />
        <MiniTree label="Tree 1" note="first rough guess" highlight={step === 1} />
        <Arrow />
        <MiniTree label="Tree 2" note="fixes tree 1’s errors" highlight={step === 2} />
        <Arrow />
        <MiniTree label="Tree 3 … 150" note="each fixes what is left" highlight={step === 3} />
        <Arrow />
        <div className={`rounded-xl border p-2 text-center transition-colors ${step === 4 ? 'border-forest-400 bg-forest-50' : 'border-line bg-white'}`}>
          <div className="text-[11.5px] font-semibold text-ink">Sum of tree outputs</div>
          <div className="text-[10px] text-muted">log-odds → Platt calibration → score 0–1</div>
        </div>
        <Arrow />
        <div className={`rounded-xl border p-2 text-center transition-colors ${step === 5 ? 'border-amber-400 bg-amber-50' : 'border-line bg-white'}`}>
          <div className="text-[11.5px] font-semibold text-ink">Final class</div>
          <div className="text-[10px] text-muted">score ≥ {threshold != null ? threshold.toFixed(4) : 'threshold'} → plume class</div>
        </div>
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------- isolation forest */
function rng(seed: number) {
  let s = seed
  return () => ((s = (s * 16807) % 2147483647) / 2147483647)
}

export function IsolationDiagram() {
  const r = useMemo(() => rng(7), [])
  const pts = useMemo(() => Array.from({ length: 70 }, () => {
    const a = r() * Math.PI * 2
    const d = Math.sqrt(r()) * 22
    return { x: 42 + Math.cos(a) * d, y: 50 + Math.sin(a) * d * 0.8 }
  }), [r])
  const outlier = { x: 86, y: 16 }
  // deterministic cuts that isolate the outlier quickly and a normal point slowly
  const cuts = useMemo(() => [
    { v: true, at: 72, lo: [0, 100], label: '1' },
    { v: false, at: 30, lo: [72, 100], label: '2' },
    { v: true, at: 38, lo: [0, 72], label: '3' },
    { v: false, at: 46, lo: [38, 72], label: '4' },
    { v: true, at: 52, lo: [38, 72], label: '5' },
    { v: false, at: 58, lo: [38, 52], label: '6' },
  ], [])
  const [n, setN] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setN((k) => (k >= cuts.length + 2 ? 0 : k + 1)), 1100)
    return () => window.clearInterval(t)
  }, [cuts.length])
  const shown = cuts.slice(0, n)
  return (
    <div data-testid="about-iforest">
      <IllustrationLabel />
      <div className="grid gap-4 md:grid-cols-[1fr_220px]">
        <svg viewBox="0 0 100 100" className="aspect-square w-full max-w-[360px] rounded-xl border border-line bg-white" role="img" aria-label="Random cuts isolate the unusual point after 2 cuts; a point inside the dense cluster needs many more">
          {shown.map((c, k) => c.v
            ? <line key={k} x1={c.at} x2={c.at} y1={k === 0 ? 0 : c.lo[0]} y2={k === 0 ? 100 : c.lo[1]} stroke="#2459e8" strokeWidth="0.6" strokeDasharray="2 1" />
            : <line key={k} y1={c.at} y2={c.at} x1={c.lo[0]} x2={c.lo[1]} stroke="#2459e8" strokeWidth="0.6" strokeDasharray="2 1" />)}
          {shown.map((c, k) => <text key={`t${k}`} x={c.v ? c.at + 1 : (c.lo[0] + 1)} y={c.v ? 6 + k * 5 : c.at - 1} fontSize="3.5" fill="#2459e8">{c.label}</text>)}
          {pts.map((p, k) => <circle key={k} cx={p.x} cy={p.y} r="1.3" fill={k === 0 ? '#14213a' : '#94a0b4'} />)}
          <circle cx={outlier.x} cy={outlier.y} r="2.2" fill="#b45309" />
          <text x={outlier.x - 12} y={outlier.y + 9} fontSize="3.6" fill="#b45309">unusual cell</text>
          {n >= 2 && <circle cx={outlier.x} cy={outlier.y} r="5" fill="none" stroke="#b45309" strokeWidth="0.5" />}
        </svg>
        <div className="space-y-2 text-[12px] leading-relaxed text-ink/90">
          <p><b className="text-amber-700">Unusual observation:</b> separated from the rest after <b>2 cuts</b> (short path).</p>
          <p><b className="text-ink">Normal observation:</b> inside the dense cluster, it still shares its box with others after {Math.min(n, cuts.length)} cuts (long path).</p>
          <p className="text-muted">Averaged over 250 random trees, a short average path gives a low (more anomalous) score.</p>
        </div>
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------- cross-validation */
const COLS = 9
const ROWS = 6
export function CVDiagram({ folds = 5 }: { folds?: number }) {
  const [mode, setMode] = useState<'blocked' | 'random'>('blocked')
  const [fold, setFold] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setFold((f) => (f + 1) % folds), 1800)
    return () => window.clearInterval(t)
  }, [folds])
  const r = useMemo(() => rng(3), [])
  // every 2-degree block gets one fold; inside each block there are 4 cells
  const blockFold = useMemo(() => Array.from({ length: COLS * ROWS }, () => Math.floor(r() * folds)), [r, folds])
  const cellFold = useMemo(() => Array.from({ length: COLS * ROWS * 4 }, () => Math.floor(r() * folds)), [r, folds])
  return (
    <div data-testid="about-cv">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <IllustrationLabel>Schematic of fold assignment — blocks are not real map positions</IllustrationLabel>
        <div className="seg" role="tablist" aria-label="Cross-validation type">
          <button role="tab" aria-selected={mode === 'blocked'} className={`seg-item ${mode === 'blocked' ? 'seg-item-active' : ''}`} onClick={() => setMode('blocked')}>Region-blocked (used)</button>
          <button role="tab" aria-selected={mode === 'random'} className={`seg-item ${mode === 'random' ? 'seg-item-active' : ''}`} onClick={() => setMode('random')}>Random K-fold (not used)</button>
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-[auto_1fr]">
        <div className="grid gap-[3px] rounded-xl border border-line bg-white p-2" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0,1fr))` }} aria-label={`Fold ${fold + 1} of ${folds}: highlighted blocks are validation data`}>
          {Array.from({ length: COLS * ROWS }, (_, b) => (
            <div key={b} className="grid grid-cols-2 gap-px rounded-[3px] border border-line/60 p-px">
              {Array.from({ length: 4 }, (_, c) => {
                const f = mode === 'blocked' ? blockFold[b] : cellFold[b * 4 + c]
                const val = f === fold
                return <span key={c} className={`h-[9px] w-[9px] rounded-[2px] transition-colors duration-500 ${val ? 'bg-amber-500' : 'bg-forest-200'}`} />
              })}
            </div>
          ))}
        </div>
        <div className="space-y-2 text-[12.5px] leading-relaxed text-ink/90">
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: folds }, (_, k) => (
              <button key={k} onClick={() => setFold(k)} className={`chip ${k === fold ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-line bg-white text-muted'}`}>Fold {k + 1}</button>
            ))}
          </div>
          <p><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-amber-500 align-middle" />validation fold · <span className="mx-1 inline-block h-2.5 w-2.5 rounded-sm bg-forest-200 align-middle" />training folds</p>
          {mode === 'blocked' ? (
            <p>Each square is a <b>2° × 2° block</b> (about 220 km). All cells inside a block go to the same fold, so the model is always validated on regions it never saw. Every block serves as validation exactly once across the {folds} folds.</p>
          ) : (
            <p>With a random split, neighbouring cells of one block land in different folds. Nearby methane values are correlated, so the model is "tested" on near-copies of its training data and the score looks better than it really is. <b>GasGuard does not use this.</b></p>
          )}
        </div>
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------- time split */
export function TimeSplit({ split }: { split: Record<string, [string, string]> }) {
  const months = (a: string, b: string) => {
    const [ya, ma] = a.split('-').map(Number)
    const [yb, mb] = b.split('-').map(Number)
    return (yb - ya) * 12 + (mb - ma) + 1
  }
  const parts = [['train', 'Training', 'bg-forest-500'], ['validation', 'Validation', 'bg-emerald-500'], ['test', 'Test (held out)', 'bg-amber-500']] as const
  const total = parts.reduce((s, [k]) => s + (split[k] ? months(split[k][0], split[k][1]) : 0), 0)
  return (
    <div data-testid="about-timesplit">
      <div className="flex h-8 overflow-hidden rounded-lg border border-line">
        {parts.map(([k, label, c]) => split[k] && (
          <div key={k} className={`${c} flex items-center justify-center text-[11px] font-semibold text-white`} style={{ width: `${(months(split[k][0], split[k][1]) / total) * 100}%` }}>{label}</div>
        ))}
      </div>
      <div className="mt-1 flex text-[10.5px] text-muted">
        {parts.map(([k]) => split[k] && <div key={k} style={{ width: `${(months(split[k][0], split[k][1]) / total) * 100}%` }}>{split[k][0]} → {split[k][1]}</div>)}
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------- confusion matrix */
export function ConfusionMatrix({ cm, title }: { cm: { tp: number; fp: number; fn: number; tn: number }; title: string }) {
  const cell = (n: number, label: string, good: boolean, hint: string) => (
    <div className={`rounded-lg border p-2.5 ${good ? 'border-forest-200 bg-forest-50' : 'border-amber-200 bg-amber-50'}`} title={hint}>
      <div className="font-mono text-[18px] font-semibold text-ink">{n.toLocaleString()}</div>
      <div className={`text-[10.5px] font-semibold ${good ? 'text-forest-700' : 'text-amber-700'}`}>{label}</div>
      <div className="text-[10px] leading-snug text-muted">{hint}</div>
    </div>
  )
  return (
    <div data-testid="about-confusion">
      <div className="mb-1.5 text-[11.5px] font-semibold text-ink">{title}</div>
      <div className="grid grid-cols-[auto_1fr_1fr] gap-1.5 text-[10.5px]">
        <span />
        <span className="text-center font-semibold text-muted">Predicted plume</span>
        <span className="text-center font-semibold text-muted">Predicted no plume</span>
        <span className="self-center font-semibold text-muted [writing-mode:vertical-rl] rotate-180">Plume</span>
        {cell(cm.tp, 'True positives', true, 'plume cells found')}
        {cell(cm.fn, 'False negatives', false, 'plume cells missed')}
        <span className="self-center font-semibold text-muted [writing-mode:vertical-rl] rotate-180">No plume</span>
        {cell(cm.fp, 'False positives', false, 'false alarms')}
        {cell(cm.tn, 'True negatives', true, 'correctly not flagged')}
      </div>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------- architecture */
export function ArchitectureDiagram() {
  const [sel, setSel] = useState(ARCHITECTURE[2].id)
  const node = ARCHITECTURE.find((n) => n.id === sel)!
  const flow = ['user', 'fe', 'api', 'svc', 'ml', 'sat', 'db', 'out']
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,420px)_1fr]" data-testid="about-architecture">
      <div className="flex flex-col items-stretch">
        {flow.map((id, k) => {
          const n = ARCHITECTURE.find((a) => a.id === id)!
          const on = id === sel
          return (
            <div key={id} className="flex flex-col items-center">
              <button onClick={() => setSel(id)} aria-pressed={on}
                className={`w-full rounded-xl border px-3 py-2 text-left transition-all ${on ? 'border-forest-400 bg-forest-50 shadow-sm' : 'border-line bg-white/85 hover:border-forest-200'}`}>
                <div className="text-[12.5px] font-semibold text-ink">{n.title}</div>
                <div className="text-[10.5px] text-muted">{n.lines.join(' · ')}</div>
              </button>
              {k < flow.length - 1 && <ArrowDown size={14} className="my-0.5 text-muted" aria-hidden />}
            </div>
          )
        })}
      </div>
      <div className="self-start rounded-2xl border border-line/80 bg-white/85 p-5 backdrop-blur lg:sticky lg:top-24" aria-live="polite">
        <div className="eyebrow">Component</div>
        <h4 className="mt-1 text-[17px] font-semibold text-ink">{node.title}</h4>
        <p className="mt-2 text-[13px] leading-relaxed text-ink/90">{node.body}</p>
        <div className="mt-4 rounded-xl bg-mist/70 p-3 text-[12px] leading-relaxed text-ink/85">
          <b>Request path of a live investigation:</b> browser → <code>POST /api/live/jobs</code> → background job runs the pipeline →
          Earth Engine and reference APIs → model inference → rows written to SQLite → browser polls <code>GET /api/live/jobs/&#123;id&#125;</code> →
          reads <code>GET /api/live/investigations/&#123;id&#125;</code> → Cesium renders, <code>…/report</code> returns the PDF.
        </div>
      </div>
    </div>
  )
}
