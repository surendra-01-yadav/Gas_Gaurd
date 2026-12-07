/**
 * Right-side intelligence panel for a selected anomaly ("Methane Anomaly – 3D Thermal View"). Compact: key facts and the
 * active view's controls first, details in collapsible sections. Every value comes from the stored live result or the
 * selected measured timeline frame; a value that does not exist is not shown.
 */
import { Camera, Check, ChevronDown, Crosshair, ImagePlus, Loader2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { LiveFinding, LiveResult } from '../live/types'
import { devAt, type AnomalyDisplay, type AnomalySceneInfo, type SectionSpec } from '../live/anomalyScene'
import { rampCss } from '../live/pollutantRamps'
import { PLUME_DISCLAIMER, type PlumeStyle } from '../live/groundPlume'
import { STRATA } from '../live/terrainBlock'
import type { LiveLayers } from './LiveEarth'
import type { TimelineFrame } from './AnomalyTimeline'

export type AnomalyView = 'cutaway' | 'section' | 'thermal'

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
const compass = (d?: number | null) => (d == null ? '—' : COMPASS[Math.round(((d % 360) + 360) % 360 / 45) % 8])
const SEV_CLS: Record<string, string> = {
  critical: 'bg-red-100 text-red-700 ring-red-400/40',
  high: 'bg-orange-100 text-orange-700 ring-orange-400/40',
  moderate: 'bg-yellow-500/15 text-yellow-100 ring-yellow-300/40',
  low: 'bg-sky-100 text-sky-800 ring-sky-300/40',
}
const fmtPpb = (v: number) => `${v > 0 ? '+' : ''}${Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1)}`

function Row({ k, v, sub }: { k: string; v: ReactNode; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[2px]">
      <span className="shrink-0 text-[11px] text-muted">{k}</span>
      <span className="truncate text-right text-[11.5px] tabular-nums text-ink" title={sub}>{v}</span>
    </div>
  )
}
function Metric({ k, v, sub }: { k: string; v: ReactNode; sub?: string }) {
  return (
    <div className="min-w-0 rounded-md bg-mist/70 px-2 py-1 ring-1 ring-line" title={sub}>
      <div className="truncate text-[9.5px] font-medium uppercase tracking-[0.06em] text-slate-500">{k}</div>
      <div className="truncate text-[12px] font-semibold tabular-nums text-ink">{v}</div>
    </div>
  )
}
function Section({ title, open, onToggle, children, testid }: { title: string; open: boolean; onToggle: () => void; children: ReactNode; testid?: string }) {
  return (
    <div className="border-t border-line" data-testid={testid}>
      <button className="flex w-full items-center justify-between py-1.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted hover:text-ink" onClick={onToggle} aria-expanded={open}>
        {title}
        <ChevronDown size={13} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="pb-2">{children}</div>}
    </div>
  )
}
function Seg<T extends string>({ value, options, onChange, testid }: { value: T; options: [T, string][]; onChange: (v: T) => void; testid?: string }) {
  return (
    <div className="inline-flex rounded-md bg-mist/70 p-0.5 ring-1 ring-line" data-testid={testid}>
      {options.map(([k, l]) => (
        <button key={k} data-value={k} aria-pressed={value === k} onClick={() => onChange(k)}
          className={`rounded px-2 py-0.5 text-[10.5px] font-medium ${value === k ? 'bg-sky-100 text-sky-800' : 'text-muted hover:text-ink'}`}>
          {l}
        </button>
      ))}
    </div>
  )
}
function Toggle({ on, onClick, label, layer }: { on: boolean; onClick: () => void; label: string; layer?: string }) {
  return (
    <button role="switch" aria-checked={on} aria-pressed={on} data-layer={layer} onClick={onClick}
      className="flex items-center gap-1.5 text-[11px] text-ink/70 hover:text-ink">
      <span className={`relative h-3.5 w-6 rounded-full transition-colors ${on ? 'bg-sky-500/80' : 'bg-slate-600/70'}`}>
        <span className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-white transition-all ${on ? 'left-3' : 'left-0.5'}`} />
      </span>
      {label}
    </button>
  )
}

/** Calibrated seasonal-deviation legend (√ transfer, thermal-style colours): ticks are real ppb values; the right end is
 * the clip point; values at or below the seasonal baseline share the darkest colour. Same scale in every view. */
export function DeviationLegend({ S, testid = 'anomaly-scale' }: { S: number; positiveOnly?: boolean; testid?: string }) {
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  return (
    <div data-testid={testid}>
      <div className="h-2 rounded-full ring-1 ring-line" style={{ background: rampCss('inferno').replace('#000004', '#0b1a33') }} />
      <div className="mt-0.5 flex justify-between font-mono text-[10px] text-ink/70">
        {ticks.map((t, i) => (
          <span key={t}>{i === 0 ? '≤0' : `${i === ticks.length - 1 ? '≥' : ''}+${(t * t * S) >= 10 ? (t * t * S).toFixed(0) : (t * t * S).toFixed(1)}`}</span>
        ))}
      </div>
      <div className="text-[10px] leading-snug text-slate-500">
        CH₄ seasonal deviation, ppb (cell vs its same-month 2024–25 mean) · √ scale · clipped at +{S.toFixed(0)} ppb (archive p99) · same scale for every investigation
      </div>
    </div>
  )
}

export default function AnomalyCard({
  f, result, view, onView, onClose, onRecentre, frame, scaleMax, sceneInfo, section, onSection,
  plumeStyle, onPlumeStyle, display, onDisplay, layers, onLayer, onStreet, onSnapshot,
}: {
  f: LiveFinding
  result: LiveResult
  view: string
  onView: (v: AnomalyView) => void
  onClose: () => void
  onRecentre: () => void
  frame?: TimelineFrame | null
  scaleMax?: number
  sceneInfo?: AnomalySceneInfo | null
  section?: SectionSpec
  onSection?: (s: SectionSpec) => void
  plumeStyle?: PlumeStyle
  onPlumeStyle?: (s: PlumeStyle) => void
  display?: AnomalyDisplay
  onDisplay?: (d: AnomalyDisplay) => void
  layers?: LiveLayers
  onLayer?: (k: keyof LiveLayers) => void
  onStreet?: () => void
  /** attach the current view to the investigation's PDF report */
  onSnapshot?: () => Promise<void>
}) {
  const [open, setOpen] = useState(true)
  const [snap, setSnap] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [snapMsg, setSnapMsg] = useState('')
  const takeSnapshot = async () => {
    if (!onSnapshot || snap === 'saving') return
    setSnap('saving')
    try {
      await onSnapshot()
      setSnap('saved')
      setSnapMsg('View added to the PDF report')
    } catch (e) {
      setSnap('error')
      setSnapMsg((e as Error).message)
    }
    setTimeout(() => setSnap('idle'), 4000)
  }
  const [sec, setSec] = useState({ display: true, measure: true, evidence: false })
  const [offset, setOffset] = useState(section?.offsetKm ?? 0)
  // relief rebuilds the raised block: apply after the slider pauses
  const [relief, setRelief] = useState(display?.relief ?? 4)
  useEffect(() => setRelief(display?.relief ?? 4), [display?.relief])
  useEffect(() => {
    if (!display || !onDisplay || relief === display.relief) return
    const t = window.setTimeout(() => onDisplay({ ...display, relief }), 450)
    return () => window.clearTimeout(t)
  }, [relief, display, onDisplay])
  useEffect(() => setOffset(section?.offsetKm ?? 0), [section?.offsetKm])
  useEffect(() => {
    if (!section || !onSection || offset === section.offsetKm) return
    const t = window.setTimeout(() => onSection({ ...section, offsetKm: offset }), 380)
    return () => window.clearTimeout(t)
  }, [offset, section, onSection])

  const methane = !f.pollutant || f.pollutant === 'CH4'
  const v = f.verification
  const town = v?.context?.nearest_towns?.[0]
  const unit = methane ? 'ppb' : f.measured.unit ?? ''
  const value = methane ? f.measured.xch4_30d_median_ppb : f.measured.value
  const dev = f.baselines.seasonal_deviation_ppb
  const plume = v?.evidence.find((e) => e.name === 'Independent plume measurement')
  const fresh = v?.freshness ?? result.freshness_now
  const fmt = (x: number | null | undefined, d = 1) => (x == null ? null : x.toFixed(d))
  const sev = String(f.severity).toLowerCase()
  const wind = f.wind.available && f.wind.speed_ms != null
  const windFrame = !frame || (frame.kind === 'live' && String(frame.window_end).slice(0, 10) === String(f.observation.window_end).slice(0, 10))
  const S = Math.max(1, scaleMax ?? 34)
  // the selected timeline frame's footprint cell; without a loaded frame, the finding's own measurement (same quantity)
  const site = frame ? frame.at_location : (f.measured.xch4_30d_median_ppb != null
    ? { value_ppb: f.measured.xch4_30d_median_ppb, seasonal_baseline_ppb: f.baselines.seasonal_ppb, seasonal_deviation_ppb: f.baselines.seasonal_deviation_ppb, enhancement_ppb: 0, distance_km: 0 }
    : null)

  return (
    <div className="glass-strong flex max-h-[calc(100dvh-150px)] w-[324px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl" data-testid="anomaly-card" data-ref={f.ref}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-semibold tracking-tight text-ink" title={f.place?.display_name ?? undefined} data-testid="anomaly-card-place">
            {f.place?.found && f.place.name ? f.place.name : f.finding_type === 'MODEL_ANOMALY' ? 'Model anomaly – 3D view' : 'Methane Anomaly – 3D Thermal View'}
          </div>
          <div className="truncate font-mono text-[10px] text-muted">{f.ref} · {f.place?.found ? `${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}` : result.id}</div>
        </div>
        {onStreet && <button className="icon-btn h-6 w-6" onClick={onStreet} data-camera="street" aria-label="Ground-level context" title="Ground-level context near the anomaly"><Camera size={13} /></button>}
        {onSnapshot && (
          <button className="icon-btn h-6 w-6" onClick={() => void takeSnapshot()} data-testid="snapshot" data-state={snap}
            aria-label="Add this view to the report" title={snap === 'idle' ? 'Add this view to the investigation PDF report' : snapMsg}>
            {snap === 'saving' ? <Loader2 size={13} className="animate-spin" /> : snap === 'saved' ? <Check size={13} className="text-emerald-400" /> : <ImagePlus size={13} className={snap === 'error' ? 'text-rose-400' : ''} />}
          </button>
        )}
        <button className="icon-btn h-6 w-6" onClick={onRecentre} aria-label="Fly to anomaly" title="Fly to anomaly"><Crosshair size={13} /></button>
        <button className="icon-btn h-6 w-6" onClick={() => setOpen((o) => !o)} aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open}>
          <ChevronDown size={13} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
        </button>
        <button className="icon-btn h-6 w-6" onClick={onClose} aria-label="Close anomaly view" title={['cutaway', 'section', 'thermal'].includes(view) ? 'Back to the overview' : 'Deselect'}><X size={13} /></button>
      </div>
      <div className="flex gap-0.5 border-b border-line px-1.5 py-1" role="tablist" aria-label="Anomaly view">
        {([['cutaway', '3D View'], ['section', 'Cross-Section'], ['thermal', 'Thermal Map']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} data-anomaly-view={k} onClick={() => onView(k)}
            className={`flex-1 whitespace-nowrap rounded-md px-1 py-1 text-[11px] font-semibold transition-colors ${view === k ? 'bg-sky-100 text-sky-800 ring-1 ring-sky-400/30' : 'text-muted hover:bg-mist hover:text-ink'}`}>
            {l}
          </button>
        ))}
      </div>
      {open && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2 pt-2 scroll-thin">
          {view === 'cutaway' && (
            <div data-testid="mode-3d">
              <DeviationLegend S={S} positiveOnly />
              <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px]">
                <span><b className="font-semibold text-emerald-700">MEASURED</b> <span className="text-muted">footprint · deviation · terrain</span></span>
                <span><b className="font-semibold text-amber-700">ILLUSTRATIVE</b> <span className="text-muted">vertical structure</span></span>
                <span><b className="font-semibold text-sky-700">{wind && windFrame ? 'MODELLED' : 'NO WIND'}</b> <span className="text-muted">{wind && windFrame ? `lean ${f.wind.speed_ms!.toFixed(1)} m/s from ${compass(f.wind.direction_from_deg)}` : wind ? 'record not for this frame' : 'no lean drawn'}</span></span>
              </div>
              {site == null && <div className="mt-1 text-[10px] text-amber-700" data-testid="no-site-observation">No observation of this footprint in the selected frame: no volume is drawn.</div>}
              {site != null && (site.seasonal_deviation_ppb ?? 0) <= 0 && <div className="mt-1 text-[10px] text-amber-700">The footprint is at or below its seasonal baseline in this frame ({(site.seasonal_deviation_ppb ?? 0).toFixed(1)} ppb): no volume is drawn.</div>}
            </div>
          )}
          {view === 'section' && (
            <div data-testid="mode-section">
              <DeviationLegend S={S} />
              {section && onSection && (
                <div className="mt-1.5 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 text-[11px]">
                  <span className="text-muted">Orientation</span>
                  <select className="h-6 rounded-md border border-line bg-white px-1 text-[11px] text-ink" data-testid="section-azimuth" value={section.azimuthDeg}
                    onChange={(e) => onSection({ ...section, azimuthDeg: Number(e.target.value) })}>
                    <option value={90}>West – East</option>
                    <option value={0}>South – North</option>
                    <option value={45}>SW – NE</option>
                    <option value={135}>NW – SE</option>
                    {wind && f.wind.direction_from_deg != null && <option value={Math.round(((f.wind.direction_from_deg + 180) % 180))}>Along the wind</option>}
                  </select>
                  <span className="text-muted">Offset</span>
                  <label className="flex items-center gap-2">
                    <input type="range" min={-20} max={20} step={1} value={offset} onChange={(e) => setOffset(Number(e.target.value))} data-testid="section-offset" aria-label="Transect offset (km)" className="h-1 flex-1 accent-sky-400" />
                    <span className="w-11 text-right tabular-nums text-ink">{offset > 0 ? '+' : ''}{offset} km</span>
                  </label>
                </div>
              )}
              <p className="mt-1 text-[10px] leading-snug text-slate-500">Each step is one measured 27.75 km cell crossed by the transect; gaps have no observation. Column measurement: no vertical or underground structure.</p>
            </div>
          )}
          {view === 'thermal' && (
            <div data-testid="mode-thermal">
              <DeviationLegend S={S} />
              {display && onDisplay && (
                <div className="mt-1.5 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5 text-[11px]">
                  <span className="text-muted">Field</span>
                  <Seg testid="thermal-style" value={display.thermalStyle} options={[['cells', 'Measured cells'], ['interpolated', 'Interpolated']]} onChange={(s) => onDisplay({ ...display, thermalStyle: s })} />
                  <span className="text-muted">Basemap</span>
                  <Seg testid="thermal-basemap" value={display.basemap} options={[['satellite', 'Satellite'], ['dark', 'Overlay only']]} onChange={(s) => onDisplay({ ...display, basemap: s })} />
                  <span className="text-muted">Opacity</span>
                  <label className="flex items-center gap-2">
                    <input type="range" min="0.2" max="1" step="0.05" value={display.thermalOpacity} data-testid="thermal-opacity" aria-label="Thermal map opacity"
                      onChange={(e) => onDisplay({ ...display, thermalOpacity: Number(e.target.value) })} className="h-1 flex-1 accent-sky-400" />
                    <span className="w-9 text-right tabular-nums text-ink">{Math.round(display.thermalOpacity * 100)}%</span>
                  </label>
                </div>
              )}
              <div className="mt-1.5 grid grid-cols-2 gap-1">
                <Metric k="Measured cells" v={sceneInfo?.fieldCells ?? '—'} sub="0.25° Sentinel-5P cells of the selected frame within 60 km (each labelled with its deviation)" />
                <Metric k="Range in frame" v={sceneInfo?.fieldMin != null && sceneInfo.fieldMax != null ? `${fmtPpb(sceneInfo.fieldMin)} … ${fmtPpb(sceneInfo.fieldMax)}` : '—'} sub="Lowest and highest measured cell deviation (ppb)" />
              </div>
              {display?.thermalStyle === 'interpolated' && <p className="mt-1 text-[10px] leading-snug text-amber-700">Interpolated between cell centres (Gaussian, σ 14 km): a smoothing of {sceneInfo?.fieldCells ?? 'few'} measurements, not additional data.</p>}
            </div>
          )}

          <div className="mt-2 grid grid-cols-2 gap-1" data-testid="anomaly-metrics">
            <Metric k="Measured signal" v={<span data-testid="anomaly-card-signal" data-signal={f.signal?.code}>{f.signal ? (f.signal.enhanced ? 'Enhancement' : f.signal.code === 'NOT_ELEVATED' ? 'Not elevated' : f.signal.code === 'WITHIN_UNCERTAINTY' ? 'Within uncertainty' : 'No baseline') : '—'}</span>} sub={f.signal ? `${f.signal.label}. Rule: ${f.signal.rule}` : 'Not classified'} />
            <Metric k="Model severity" v={<span className={`rounded px-1.5 py-[1px] text-[10.5px] font-bold uppercase ring-1 ${SEV_CLS[sev] ?? SEV_CLS.low}`}>{sev}</span>} sub="Severity of the model flag (ranking score), not of the measured methane and not a leak probability" />
            <Metric k="Deviation at site" v={site?.seasonal_deviation_ppb != null ? `${fmtPpb(site.seasonal_deviation_ppb)} ppb` : 'no observation'} sub={frame ? `${frame.label}: footprint cell minus its seasonal baseline` : undefined} />
            <Metric k="XCH₄ at site" v={site ? `${site.value_ppb.toFixed(1)} ppb` : '—'} sub="Measured column-averaged methane of the footprint cell in the selected frame" />
            <Metric k="Observation" v={frame ? (frame.kind === 'monthly' ? frame.date.slice(0, 7) : `to ${frame.date.slice(0, 10)}`) : (f.observation.latest_overpass_utc ?? '').slice(0, 10) || '—'} sub={frame?.label} />
            <Metric k="Coordinates" v={<span className="font-mono text-[11px]">{f.lat.toFixed(4)}, {f.lon.toFixed(4)}</span>} sub="Centre of the 27.75 km analysed cell" />
            <Metric k="Model" v={<span className="text-[11px]">{f.model.name} {f.model.version}</span>} sub={f.model.kind === 'supervised' ? 'Experimental supervised model' : 'Statistical baseline'} />
          </div>

          {(view === 'cutaway' || view === 'section') && (
            <div className="mt-2" data-testid="plume-controls">
              <Section title="Display" open={sec.display} onToggle={() => setSec((s) => ({ ...s, display: !s.display }))}>
                {layers && onLayer && (
                  <div className="mb-1.5 flex flex-wrap gap-x-3 gap-y-1">
                    <Toggle on={layers.plume} onClick={() => onLayer('plume')} label="Volume" layer="plume" />
                    <Toggle on={layers.wind} onClick={() => onLayer('wind')} label="Wind" layer="wind" />
                    <Toggle on={layers.buildings} onClick={() => onLayer('buildings')} label="Buildings" layer="buildings" />
                    {display && onDisplay && <>
                      <Toggle on={display.geology} onClick={() => onDisplay({ ...display, geology: !display.geology })} label="Geological layers" layer="geology" />
                      <Toggle on={display.heatmap} onClick={() => onDisplay({ ...display, heatmap: !display.heatmap })} label="Surface heatmap" layer="heatmap" />
                      <Toggle on={display.animate} onClick={() => onDisplay({ ...display, animate: !display.animate })} label="Animate" layer="animate" />
                    </>}
                  </div>
                )}
                {display?.geology && (
                  <div className="mb-1.5" data-testid="strata-key">
                    <div className="mb-0.5 text-[10px] text-slate-500">Strata on the block faces · ILLUSTRATIVE, not local geology</div>
                    <div className="grid grid-cols-3 gap-x-2 gap-y-0.5">
                      {STRATA.map((st) => (
                        <span key={st.name} className="flex items-center gap-1 text-[10px] text-ink/70"><span className="h-2 w-3 shrink-0 rounded-sm ring-1 ring-line" style={{ background: st.color }} />{st.name}</span>
                      ))}
                    </div>
                  </div>
                )}
                {display && onDisplay && (
                  <div className="mb-1.5 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5 text-[11px]" data-testid="block-controls">
                    <span className="text-muted">Relief</span>
                    <label className="flex items-center gap-2">
                      <input type="range" min={1} max={10} step={1} value={relief} data-testid="relief" aria-label="Terrain relief exaggeration"
                        onChange={(e) => setRelief(Number(e.target.value))} className="h-1 flex-1 accent-sky-400" />
                      <span className="w-8 text-right tabular-nums text-ink">×{relief}</span>
                    </label>
                    <span className="text-muted">Quality</span>
                    <Seg testid="quality" value={display.quality} options={[['high', 'High'], ['balanced', 'Balanced'], ['performance', 'Performance']]} onChange={(q) => onDisplay({ ...display, quality: q })} />
                  </div>
                )}
                {plumeStyle && onPlumeStyle && f.visual.plume !== 'NONE' && (
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block text-[10.5px] text-muted">
                      Opacity <span className="float-right tabular-nums text-ink">{Math.round(plumeStyle.opacity * 100)}%</span>
                      <input type="range" min="0.1" max="1" step="0.05" value={plumeStyle.opacity} aria-label="Plume opacity"
                        onChange={(e) => onPlumeStyle({ ...plumeStyle, opacity: Number(e.target.value) })} className="mt-1 h-1 w-full accent-sky-400" />
                    </label>
                    <label className="block text-[10.5px] text-muted">
                      Density <span className="float-right tabular-nums text-ink">{plumeStyle.density.toFixed(2)}×</span>
                      <input type="range" min="0.25" max="1.5" step="0.05" value={plumeStyle.density} aria-label="Plume density"
                        onChange={(e) => onPlumeStyle({ ...plumeStyle, density: Number(e.target.value) })} className="mt-1 h-1 w-full accent-sky-400" />
                    </label>
                  </div>
                )}
                <p className="mt-1 text-[10px] leading-snug text-slate-500">{PLUME_DISCLAIMER} Display settings only.</p>
              </Section>
            </div>
          )}

          <Section title="Investigation measurement" open={sec.measure} onToggle={() => setSec((s) => ({ ...s, measure: !s.measure }))}>
            {value != null && <Row k={methane ? 'XCH₄ (30-day median)' : 'Column (30-day median)'} v={`${fmt(value, methane ? 1 : 3)} ${unit}`} />}
            {f.baselines.seasonal_ppb != null && <Row k="Seasonal baseline" v={`${fmt(f.baselines.seasonal_ppb, methane ? 1 : 3)} ${unit}`} />}
            {dev != null && <Row k="Deviation" v={<span className={dev > 0 ? 'text-orange-700' : 'text-sky-700'}>{dev > 0 ? '+' : ''}{fmt(dev, methane ? 1 : 3)} {unit}</span>} />}
            <Row k="Wind" v={wind ? `${f.wind.speed_ms!.toFixed(1)} m/s from ${compass(f.wind.direction_from_deg)} · modelled` : 'not available'} />
          </Section>

          <Section title="Evidence & model" open={sec.evidence} onToggle={() => setSec((s) => ({ ...s, evidence: !s.evidence }))} testid="evidence-section">
            {f.screening && <Row k="Screening" v={<span className="font-medium text-slate-800" data-testid="card-screening">{f.screening.label}</span>} sub={`${f.screening.why.join('; ')}. ${f.screening.never}`} />}
            {v && <Row k="Verification" v={<span className="font-medium text-amber-700">{v.label}</span>} sub={v.why} />}
            {plume && <Row k="Carbon Mapper / EMIT" v={<span className="text-[11px]">{plume.finding.toLowerCase()}</span>} sub={plume.detail} />}
            {methane && f.cams.record && <Row k="CAMS (model)" v={`${f.cams.record.value} ppb · ${f.cams.record.period}`} sub={f.cams.note} />}
            {v && <Row k="Supporting" v={<span className="text-[11px]">{v.supporting.length ? v.supporting.join(', ') : 'none'}</span>} />}
            {f.model.kind === 'supervised' && f.model.plume_probability != null && (
              <Row k="Plume score (0–1)" v={`${f.model.plume_probability.toFixed(3)}${f.model.threshold != null ? ` / thr ${f.model.threshold.toFixed(3)}` : ''}`} sub="Ranking score, not a probability; the colour scale is unrelated to this threshold" />
            )}
            {f.model.predicted_class && <Row k="Classification" v={<span className="text-[11px]">{f.model.predicted_class}</span>} />}
            {(town || result.location.state) && <Row k="Area" v={town ? `${town.name}${town.district ? `, ${town.district}` : ''} · ${town.distance_km} km` : result.location.state} />}
            {f.observation.latest_overpass_utc && <Row k="Latest overpass" v={f.observation.latest_overpass_utc.slice(0, 16).replace('T', ' ') + ' UTC'} />}
            {fresh?.state && <Row k="Freshness" v={`${fresh.state}${fresh.age_days != null ? ` · ${fresh.age_days.toFixed(1)} d` : ''}`} />}
          </Section>
          <p className="mt-1.5 text-[10px] leading-snug text-slate-500">Severity is the investigation's model result; colours show the measured seasonal deviation of the selected frame. An atmospheric anomaly is not a confirmed leak.</p>
        </div>
      )}
    </div>
  )
}
