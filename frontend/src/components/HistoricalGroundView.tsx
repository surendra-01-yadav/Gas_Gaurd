import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Camera, RotateCcw } from 'lucide-react'
import StreetView from './StreetView'
import LiveEarth, { type GroundScene, type LiveLayers, type SceneFinding } from './LiveEarth'
import type { AnomalyRecord } from './AnomalyAnalysis'
import { SEVERITY_HEX, normaliseSeverity } from '../live/groundPlume'
import { api } from '../api'
import type { AnomalyField } from '../live/anomalyScene'
import type { TimelineResponse } from './AnomalyTimeline'

// Ground view for an archive (HISTORICAL) finding on the real Cesium Earth.
// Replaces the former detached Three.js panel. The 0.25° cell is the observed
// footprint; the origin is its centre and is labelled illustrative. Archive
// findings have no wind record, so the plume disperses radially.

const HALF = 0.125

function fmt(v: number | null | undefined, unit = 'ppb', d = 1) {
  return v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(d)} ${unit}`
}

export default function HistoricalGroundView({ record, onClose }: { record: AnomalyRecord; onClose: () => void }) {
  const [layers, setLayers] = useState<LiveLayers>({ overlay: false, plume: true, wind: false, buildings: true })
  const [target, setTarget] = useState<'finding' | 'footprint' | 'aoi'>('finding')
  const [nonce, setNonce] = useState(0)
  const [plumeStyle, setPlumeStyle] = useState({ opacity: 1, density: 1 })
  const [view, setView] = useState<'scientific' | 'cutaway'>('scientific')
  // measured field for the 3D view: the stored monthly Sentinel-5P frame of the record's month around the cell (the same
  // archive composites the live timeline plays); without a stored frame the 3D view shows the footprint only
  const [field, setField] = useState<AnomalyField | null>(null)
  const [fieldNote, setFieldNote] = useState<string | null>(null)
  useEffect(() => {
    const ac = new AbortController()
    const month = String(record.period ?? record.observationDate ?? '').slice(0, 7)
    Promise.all([
      api<TimelineResponse>(`/live/anomaly-timeline?lat=${record.lat}&lon=${record.lon}`, ac.signal),
      api<{ scale: { max: number } }>('/live/visual-calibration', ac.signal),
    ])
      .then(([r, cal]) => {
        const fr = r.frames.find((x) => x.kind === 'monthly' && x.key === `m:${month}`)
        if (!fr) {
          setFieldNote(`No stored monthly frame for ${month || 'this record'} near the cell.`)
          return
        }
        // same quantity and same archive-calibrated scale as the live 3D view: the cell's seasonal deviation
        setField({
          cells: fr.cells.filter((c) => c.seasonal_deviation_ppb != null).map((c) => ({ lat: c.lat, lon: c.lon, v: c.seasonal_deviation_ppb as number, value: c.value_ppb })),
          label: fr.label, scaleMax: cal.scale.max, windApplies: false,
        })
        const loc = fr.at_location
        const dev = loc?.seasonal_deviation_ppb
        if (dev == null) {
          setFieldNote(`${fr.label}: no observation of this cell in the stored frame, so no volume is drawn.`)
          return
        }
        const d = `${dev > 0 ? '+' : ''}${dev.toFixed(1)} ppb`
        setFieldNote(dev <= 0
          ? `${fr.label}: this cell is ${d} vs its seasonal baseline, so no volume is drawn.`
          : `${fr.label} · ${fr.cells.length} measured cells · seasonal deviation at the cell ${d}`)
      })
      .catch((e: Error) => { if (e.name !== 'AbortError') setFieldNote('Measured frame unavailable.') })
    return () => ac.abort()
  }, [record.lat, record.lon, record.period, record.observationDate])
  const severity = normaliseSeverity(record.severity)
  const { scene, finding } = useMemo(() => {
    const fp = [
      [record.lon - HALF, record.lat - HALF], [record.lon + HALF, record.lat - HALF],
      [record.lon + HALF, record.lat + HALF], [record.lon - HALF, record.lat + HALF], [record.lon - HALF, record.lat - HALF],
    ]
    const f: SceneFinding = {
      ref: String(record.findingRef ?? record.id), lat: record.lat, lon: record.lon, footprint: fp, severity,
      source: { kind: 'inferred_region', lat: record.lat, lon: record.lon }, wind: { available: false },
      visual: { intensity: record.percentile != null ? Math.min(1, 0.35 + Math.max(0, 5 - record.percentile) / 5 * 0.65) : 0.55 },
      measured_label: record.value != null
        ? `XCH₄ ${record.value.toFixed(1)} ${record.unit ?? 'ppb'}${record.baseline != null ? ` · ${record.value - record.baseline > 0 ? '+' : ''}${(record.value - record.baseline).toFixed(1)} vs baseline` : ''} · HISTORICAL monthly composite`
        : undefined,
    }
    const sc: GroundScene = {
      location: { geojson: { type: 'Polygon', coordinates: [fp] }, bounds: [fp[0][0], fp[0][1], fp[2][0], fp[2][1]] },
      cells: [], findings: [f], historical: true,
    }
    return { scene: sc, finding: f }
  }, [record, severity])

  return (
    <div className="gg-dark fixed inset-0 z-[1200] flex flex-col lg:flex-row" data-testid="historical-ground-view">
      <div className="relative h-[58dvh] w-full lg:h-full lg:flex-1">
        <LiveEarth
          result={scene}
          selected={finding}
          preview={null}
          pickMode="none"
          layers={layers}
          range={null}
          cameraNonce={nonce}
          cameraTarget={target}
          onPickPoint={() => {}}
          onRect={() => {}}
          onSelectFinding={() => {}}
          plumeStyle={plumeStyle}
          viewMode={view}
          field={field}
        />
        <div className="glass absolute bottom-3 right-3 z-10 flex rounded-xl p-1 text-[12px]" data-testid="hgv-views">
          {([['scientific', 'Scientific'], ['cutaway', '3D view']] as const).map(([k, l]) => (
            <button key={k} data-view={k} aria-pressed={view === k} onClick={() => setView(k)}
              className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${view === k ? 'bg-sky-500/25 text-sky-100' : 'text-muted hover:text-ink'}`}>{l}</button>
          ))}
        </div>
        {view === 'cutaway' && fieldNote && (
          <div className="glass absolute bottom-14 right-3 z-10 max-w-[440px] rounded-lg px-2.5 py-1.5 text-[11px] leading-snug text-slate-300" data-testid="hgv-field-note">
            Measured field: {fieldNote}
          </div>
        )}
        <div className="absolute right-3 top-3 z-10 flex w-[190px] flex-col gap-1.5">
          <div className="glass rounded-xl p-1.5">
            <div className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-muted/80">Layers</div>
            {(['plume', 'buildings'] as const).map((k) => (
              <button key={k} aria-pressed={layers[k]} onClick={() => setLayers((l) => ({ ...l, [k]: !l[k] }))}
                className={`mb-0.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] font-medium ${layers[k] ? 'bg-forest-50 text-forest-700' : 'text-muted hover:bg-mist hover:text-ink'}`}>
                <span className={`h-2 w-2 rounded-full ${layers[k] ? 'bg-forest-600' : 'bg-slate-300'}`} aria-hidden />
                {k === 'plume' ? 'Illustrative plume' : '3D buildings'}
              </button>
            ))}
          </div>
          <div className="glass rounded-xl p-1.5">
            <div className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-muted/80">View</div>
            {([['footprint', 'Observed cell'], ['finding', 'Ground view']] as const).map(([k, l]) => (
              <button key={k} onClick={() => { setTarget(k); setNonce((n) => n + 1) }} className="block w-full rounded-lg px-2 py-1.5 text-left text-[12px] font-medium text-ink/80 hover:bg-mist">{l}</button>
            ))}
            <button onClick={() => document.getElementById('hgv-street')?.scrollIntoView({ behavior: 'smooth' })} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] font-medium text-ink/80 hover:bg-mist">
              <Camera size={13} aria-hidden /> Street level
            </button>
          </div>
          {layers.plume && (
            <div className="glass rounded-xl p-2.5" data-testid="plume-controls">
              <div className="mb-1 flex items-center justify-between text-[11.5px] font-semibold text-ink">
                Plume display
                <button type="button" className="icon-btn h-6 w-6" aria-label="Reset plume display" onClick={() => setPlumeStyle({ opacity: 1, density: 1 })}><RotateCcw size={12} /></button>
              </div>
              <label className="block text-[11px] text-muted">Opacity <span className="float-right tabular-nums text-ink/80">{Math.round(plumeStyle.opacity * 100)}%</span>
                <input type="range" min="0.1" max="1" step="0.05" value={plumeStyle.opacity} aria-label="Plume opacity" onChange={(e) => setPlumeStyle((st) => ({ ...st, opacity: Number(e.target.value) }))} className="mt-1 h-1 w-full accent-forest-600" />
              </label>
              <label className="mt-1.5 block text-[11px] text-muted">Density <span className="float-right tabular-nums text-ink/80">{plumeStyle.density.toFixed(2)}×</span>
                <input type="range" min="0.25" max="1.5" step="0.05" value={plumeStyle.density} aria-label="Plume density" onChange={(e) => setPlumeStyle((st) => ({ ...st, density: Number(e.target.value) }))} className="mt-1 h-1 w-full accent-forest-600" />
              </label>
              <p className="mt-1.5 text-[10.5px] leading-snug text-amber-700"><b>Illustrative 3D representation — vertical structure and dispersion are not directly measured by Sentinel-5P.</b> The geometry shows atmospheric anomaly intensity; it does not represent directly measured plume height, shape or emission rate. Display settings only.</p>
            </div>
          )}
        </div>
      </div>
      <aside className="w-full flex-1 overflow-y-auto border-t border-line bg-[#08111f]/95 p-4 scroll-thin lg:w-[380px] lg:flex-none lg:border-l lg:border-t-0">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="rounded-md border border-violet-300 bg-violet-50 px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-violet-700">Historical investigation</span>
          <button className="btn h-8 px-2.5 text-[12px]" onClick={onClose} data-testid="close-ground-view"><ArrowLeft size={14} aria-hidden /> Back</button>
        </div>
        <h2 className="text-[15px] font-semibold tracking-tight">{record.findingRef ?? record.id} · {record.locationLabel ?? 'Archive finding'}</h2>
        <div className="mt-1 flex items-center gap-1.5 text-[11.5px]">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: SEVERITY_HEX[severity] }} />
          <span className="font-medium uppercase">{severity}</span>
          <span className="text-muted">· anomaly-score band, not leak probability</span>
        </div>
        <dl className="mt-3 text-[12.5px]">
          {[
            ['Latitude, longitude', `${record.lat.toFixed(4)}, ${record.lon.toFixed(4)}`],
            ['Gas', record.gasName ?? 'Methane'],
            ['Observation', record.observationDate ?? record.period ?? '—'],
            ['Observed', fmt(record.value, record.unit)],
            ['Baseline', fmt(record.baseline, record.unit)],
            ['Spatial deviation', fmt(record.spatialDeviation, record.unit)],
            ['Score percentile', record.percentile != null ? record.percentile.toFixed(3) : '—'],
            ['Model', [record.modelName, record.modelVersion].filter(Boolean).join(' ') || '—'],
            ['Source', record.layerName],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 border-b border-line/60 py-1.5"><dt className="text-muted">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-3 text-[12px] leading-relaxed text-ink/80">
          Archive Sentinel-5P monthly cell (0.25°). The whole cell is the observed area; the ground origin at its centre and the plume are
          illustrative. No wind is stored for archive months, so the dispersion is radial. This is a statistical atmospheric anomaly, not a
          confirmed leak.
        </p>
        {record.limitations && <p className="mt-2 text-[11.5px] text-muted">{record.limitations}</p>}
        <section id="hgv-street" className="mt-4 border-t border-line pt-3">
          <h3 className="mb-2 text-[13px] font-semibold text-ink">Street-level context</h3>
          <StreetView lat={record.lat} lon={record.lon} compact />
        </section>
      </aside>
    </div>
  )
}
