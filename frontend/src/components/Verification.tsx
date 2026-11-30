import { useEffect, useState, type ReactNode } from 'react'
import StreetView from './StreetView'
import { api } from '../api'
import { CLASS_HEX } from './LiveEarth'

// Evidence-based verification and geographic context for a live finding. Everything shown is read from the backend
// assessment (app.verification) or context services (app.context); nothing is estimated in the browser.

export interface EvidenceItem { name: string; kind: string; finding: string; effect: 'supports' | 'contradicts' | 'neutral' | 'missing'; detail: string }
export interface FindingVerification {
  classification: string
  label: string
  meaning: string
  why: string
  quality: string
  freshness?: { state: string; age_days: number | null }
  evidence: EvidenceItem[]
  artefact_indicators: string[]
  supporting: string[]
  contradicting: string[]
  missing: string[]
  confidence_note: string
  geographic_uncertainty: string
  context?: { nearest_towns: { name: string; district: string | null; state: string | null; population: number; distance_km: number }[] }
}
export interface OverallVerification {
  classification: string | null
  label: string
  meaning: string
  summary: string
  disclaimer?: string
  assessed_on_read?: boolean
}

const EFFECT: Record<EvidenceItem['effect'], { icon: string; cls: string; word: string }> = {
  supports: { icon: '▲', cls: 'text-forest-700', word: 'supports' },
  contradicts: { icon: '▼', cls: 'text-rose-700', word: 'contradicts' },
  neutral: { icon: '•', cls: 'text-muted', word: 'neutral' },
  missing: { icon: '○', cls: 'text-amber-700', word: 'missing' },
}

export function ClassBadge({ code, label }: { code: string | null; label: string }) {
  const hex = code ? CLASS_HEX[code] ?? '#cbd5e1' : '#94a3b8'
  return (
    <span className="inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em]"
      style={{ borderColor: `${hex}99`, color: hex, background: `${hex}1a` }} data-testid="class-badge" data-class={code ?? 'none'}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: hex }} />
      {label}
    </span>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-mist/70 p-3">
      <h3 className="mb-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-forest-700">{title}</h3>
      {children}
    </section>
  )
}

export function VerificationPanel({ v }: { v: FindingVerification }) {
  const groups = ['direct measurement', 'independent measurement', 'independent measurement (surface monitor)', 'independent confirmation', 'contextual (independent sensor)', 'contextual', 'modelled', 'model-derived']
  const sorted = [...v.evidence].sort((a, b) => groups.indexOf(a.kind) - groups.indexOf(b.kind))
  return (
    <div className="space-y-2" data-testid="verification-panel" data-class={v.classification}>
      <Block title="Verification assessment">
        <div className="mb-1"><ClassBadge code={v.classification} label={v.label} /></div>
        <p className="text-[12.5px] leading-snug text-ink">{v.meaning}</p>
        <p className="mt-1 text-[11.5px] leading-snug text-ink/80"><span className="text-muted">Why: </span>{v.why}.</p>
        <p className="mt-1 text-[11.5px] text-muted/80">{v.confidence_note}</p>
      </Block>
      <Block title="Evidence breakdown">
        <table className="w-full text-[11px]" data-testid="evidence-table">
          <tbody>
            {sorted.map((e) => (
              <tr key={e.name} className="border-b border-line align-top last:border-0" data-effect={e.effect} data-kind={e.kind}>
                <td className="py-1 pr-2">
                  <div className="text-ink">{e.name}</div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-muted/80">{e.kind}</div>
                </td>
                <td className="py-1 pr-2 font-mono text-[11.5px] text-ink">{e.finding}</td>
                <td className={`py-1 text-right font-mono text-[11.5px] ${EFFECT[e.effect].cls}`} title={e.detail}>{EFFECT[e.effect].icon} {EFFECT[e.effect].word}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <details className="mt-1 text-[11.5px] text-muted">
          <summary className="cursor-pointer text-muted">Details of each item</summary>
          <ul className="mt-1 space-y-1">{sorted.map((e) => <li key={e.name}><span className="text-ink/80">{e.name}:</span> {e.detail}</li>)}</ul>
        </details>
      </Block>
      <div className="grid grid-cols-3 gap-1.5 text-[11.5px]" data-testid="evidence-summary">
        {([['Supporting', v.supporting, 'text-forest-700'], ['Contradicting', v.contradicting, 'text-rose-700'], ['Missing', v.missing, 'text-amber-700']] as const).map(([t, list, cls]) => (
          <div key={t} className="rounded border border-line p-1.5">
            <div className={`font-mono text-[11px] uppercase tracking-[0.08em] ${cls}`}>{t} · {list.length}</div>
            <ul className="mt-0.5 space-y-0.5 text-ink/80">{list.length ? list.map((x) => <li key={x}>{x}</li>) : <li className="text-muted/80">none</li>}</ul>
          </div>
        ))}
      </div>
      <p className="text-[11.5px] text-muted"><span className="text-ink/80">Geographic uncertainty:</span> {v.geographic_uncertainty}.</p>
    </div>
  )
}

interface Thermal { available: boolean; reason?: string; satellite?: string; scene_id?: string; acquired_utc?: string; age_days?: number; scene_cloud_cover_pct?: number; product?: string; cell_stats_c?: { p2: number; median: number; p98: number; clear_pixels: number }; tile_url?: string; caveat?: string; palette?: string[] }
interface Loc { state: string | null; nearest_towns: { name: string; district: string | null; population: number; distance_km: number }[]; power_plants_40km: { name: string; fuel: string; capacity_mw: number; distance_km: number }[] | null }

export function ContextPanel({ lat, lon, onThermal }: { lat: number; lon: number; onThermal: (tileUrl: string | null) => void }) {
  const [loc, setLoc] = useState<Loc | null>(null)
  const [thermal, setThermal] = useState<Thermal | null>(null)
  const [thermalOn, setThermalOn] = useState(false)
  const [loadingT, setLoadingT] = useState(false)
  useEffect(() => {
    setLoc(null)
    setThermal(null)
    setThermalOn(false)
    onThermal(null)
    api<Loc>(`/context/location?lat=${lat}&lon=${lon}`).then(setLoc).catch(() => setLoc(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon])
  return (
    <div className="space-y-2" data-testid="context-panel">
      <Block title="Geographic context">
        <div className="text-[11.5px] text-ink">
          <div><span className="text-muted">Coordinates (cell centre):</span> <span className="font-mono">{lat.toFixed(4)}, {lon.toFixed(4)}</span></div>
          {loc && <div><span className="text-muted">State:</span> {loc.state ?? '—'}</div>}
          {loc && (
            <div className="mt-1">
              <span className="text-muted">Nearest towns (GeoNames):</span>
              <ul className="ml-3 list-disc text-ink/80" data-testid="context-towns">
                {loc.nearest_towns.slice(0, 4).map((t) => <li key={t.name}>{t.name}{t.district ? `, ${t.district} district` : ''} · {t.distance_km} km · pop. {t.population.toLocaleString('en-IN')}</li>)}
              </ul>
            </div>
          )}
          {loc?.power_plants_40km && (
            <div className="mt-1"><span className="text-muted">Power plants within 40 km (WRI GPPD):</span> {loc.power_plants_40km.length ? loc.power_plants_40km.slice(0, 3).map((p) => `${p.name} (${p.fuel}, ${p.capacity_mw.toFixed(0)} MW, ${p.distance_km} km)`).join('; ') : 'none'}</div>
          )}
          <p className="mt-1 text-[11.5px] text-muted/80">Nearby facilities are context only; proximity does not show that any of them is emitting.</p>
        </div>
      </Block>
      <Block title="Measured thermal imagery">
        {!thermal && (
          <button className="w-full rounded border border-slate-300 px-2 py-1 text-[11.5px] hover:bg-mist disabled:opacity-40" disabled={loadingT} data-testid="thermal-load"
            onClick={() => {
              setLoadingT(true)
              api<Thermal>(`/context/thermal?lat=${lat}&lon=${lon}`).then(setThermal).catch((e: Error) => setThermal({ available: false, reason: e.message })).finally(() => setLoadingT(false))
            }}>
            {loadingT ? 'Searching Landsat 8/9 scenes…' : 'Find the newest Landsat surface-temperature scene'}
          </button>
        )}
        {thermal && !thermal.available && <p className="text-[11.5px] text-amber-700" data-testid="thermal-unavailable">Unavailable: {thermal.reason}</p>}
        {thermal?.available && (
          <div className="text-[11.5px] text-ink" data-testid="thermal-info">
            <div><span className="text-muted">Scene:</span> {thermal.satellite?.replace('_', ' ')} · {thermal.scene_id} · acquired {thermal.acquired_utc?.replace('T', ' ').slice(0, 16)} UTC ({thermal.age_days} days ago) · scene cloud {thermal.scene_cloud_cover_pct?.toFixed(1)}%</div>
            <div><span className="text-muted">Surface temperature in this cell:</span> median {thermal.cell_stats_c?.median} °C (p2 {thermal.cell_stats_c?.p2} – p98 {thermal.cell_stats_c?.p98} °C)</div>
            <div className="mt-1 h-2 rounded" style={{ background: `linear-gradient(90deg, ${(thermal.palette ?? []).join(',')})` }} />
            <div className="flex justify-between font-mono text-[11px] text-muted"><span>{thermal.cell_stats_c?.p2} °C</span><span>measured land surface temperature</span><span>{thermal.cell_stats_c?.p98} °C</span></div>
            <label className="mt-1 flex items-center gap-1.5">
              <input type="checkbox" checked={thermalOn} data-testid="thermal-toggle" onChange={(e) => { setThermalOn(e.target.checked); onThermal(e.target.checked ? thermal.tile_url ?? null : null) }} />
              Show on the globe
            </label>
            <p className="mt-1 text-[11.5px] text-muted">{thermal.product}. {thermal.caveat}</p>
          </div>
        )}
      </Block>
      <Block title="Street-level imagery">
        <StreetView lat={lat} lon={lon} compact />
      </Block>
    </div>
  )
}
