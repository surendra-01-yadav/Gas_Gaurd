import { useEffect, useState } from 'react'
import { api } from '../api'
import type { LiveFinding, LiveResult } from '../live/types'

/** One row per evidence item, each with its own source, dates, resolution and independence from GasGuard's input. */
type Row = {
  item: string
  source: string
  observed: string | null
  retrieved: string | null
  value: string
  resolution: string
  independence: 'SATELLITE INPUT' | 'MODEL OUTPUT' | 'INDEPENDENT SENSOR' | 'TROPOMI-DERIVED (not independent)' | 'CONTEXT' | 'MEASURED' | 'MODELLED' | 'UNAVAILABLE'
  limitation: string
}

const TONE: Record<Row['independence'], string> = {
  'SATELLITE INPUT': 'text-forest-700',
  'MODEL OUTPUT': 'text-amber-700',
  'INDEPENDENT SENSOR': 'text-sky-700',
  'TROPOMI-DERIVED (not independent)': 'text-slate-700',
  CONTEXT: 'text-muted',
  MEASURED: 'text-sky-700',
  MODELLED: 'text-sky-700',
  UNAVAILABLE: 'text-rose-700',
}
const t = (v?: string | null) => (v ? v.replace('T', ' ').replace('Z', '').slice(0, 16) : null)
const HALF = 0.1247

interface RefEvent {
  properties: { event_id: string; detected_at_utc: string; sources: string[]; rate_t_h: number | null; rate_unc_t_h: number | null }
  geometry: { coordinates: [number, number] }
}

export default function EvidenceLedger({ f, result }: { f: LiveFinding; result: LiveResult }) {
  const [refs, setRefs] = useState<RefEvent[] | null>(null)
  const [refError, setRefError] = useState<string | null>(null)
  const ws = result.observation_window_start?.slice(0, 10)
  const we = result.observation_window_end?.slice(0, 10)
  useEffect(() => {
    if (!ws || !we) return
    setRefs(null)
    api<{ features: RefEvent[] }>(`/reference/events?period_start=${ws}&period_end=${we}&limit=20000`)
      .then((r) => setRefs(r.features.filter((e) => Math.abs(e.geometry.coordinates[1] - f.lat) <= HALF && Math.abs(e.geometry.coordinates[0] - f.lon) <= HALF)))
      .catch((e) => setRefError((e as Error).message))
  }, [ws, we, f.lat, f.lon])

  const o = f.observation
  const rows: Row[] = [
    { item: 'Satellite methane (XCH4)', source: `${o.provider} · ${o.dataset}`, observed: t(o.latest_overpass_utc), retrieved: t(o.retrieval_at),
      value: `${f.measured.xch4_30d_median_ppb ?? '—'} ppb (30-day median, ${o.n_overpass ?? 0} passes)`, resolution: '5.5×7 km pixels → 27.75 km cell',
      independence: 'SATELLITE INPUT', limitation: 'Column average over the whole cell; cannot locate a source inside it.' },
    { item: 'Regional / seasonal baseline', source: 'GasGuard historical archive (Pipeline A)', observed: f.baselines.seasonal_periods?.join(', ') || null, retrieved: null,
      value: f.baselines.seasonal_ppb != null ? `${f.baselines.seasonal_ppb} ppb (${f.baselines.seasonal_kind})` : 'not available', resolution: '27.75 km cell, monthly',
      independence: 'SATELLITE INPUT', limitation: 'Same sensor; past months, not a simultaneous measurement.' },
    { item: 'Spatial enhancement', source: 'India-wide window median', observed: `${ws} → ${we}`, retrieved: null,
      value: f.baselines.spatial_deviation_ppb != null ? `${f.baselines.spatial_deviation_ppb > 0 ? '+' : ''}${f.baselines.spatial_deviation_ppb} ppb` : '—', resolution: 'national median',
      independence: 'SATELLITE INPUT', limitation: 'Large-scale gradients (latitude, season) also create deviations.' },
    { item: 'Temporal comparison', source: 'Previous 30-day windows, same cell', observed: null, retrieved: null,
      value: f.baselines.recent_prior_windows_mean_ppb != null ? `prior mean ${f.baselines.recent_prior_windows_mean_ppb} ppb · z ${f.baselines.temporal_z ?? '—'}` : 'fewer than 2 prior windows', resolution: '27.75 km cell',
      independence: 'SATELLITE INPUT', limitation: 'Missing windows (cloud, monsoon) weaken the comparison.' },
    { item: 'Retrieval quality', source: 'S5P CH4 product', observed: t(o.latest_overpass_utc), retrieved: t(o.retrieval_at),
      value: `uncertainty ${f.measured.uncertainty_ppb ?? '—'} ppb · AOD ${f.measured.aerosol_optical_depth ?? '—'} · ${f.evidence_quality}`, resolution: 'per pixel',
      independence: 'SATELLITE INPUT', limitation: 'Aerosol and bright surfaces can bias XCH4.' },
    f.wind.available
      ? { item: 'Wind at overpass', source: f.wind.source ?? 'Open-Meteo', observed: t(f.wind.valid_time_utc), retrieved: t(f.wind.retrieved_at),
          value: `${f.wind.speed_ms} m/s from ${f.wind.direction_from_deg}°`, resolution: '~2–11 km model grid', independence: 'MODELLED', limitation: 'Model analysis, not a measurement at the site.' }
      : { item: 'Wind at overpass', source: 'Open-Meteo', observed: null, retrieved: null, value: 'not available', resolution: '—', independence: 'UNAVAILABLE', limitation: 'Plume drawn with radial illustrative dispersion.' },
    f.metar
      ? { item: 'Measured station wind', source: `METAR ${f.metar.station} (${f.metar.distance_km} km)`, observed: t(f.metar.observed_at_utc), retrieved: t(f.metar.retrieved_at),
          value: f.metar.wind_variable ? 'variable' : f.metar.wind_speed_ms === 0 ? 'calm' : `${f.metar.wind_speed_ms} m/s from ${f.metar.wind_direction_deg}°`, resolution: 'point station', independence: 'MEASURED', limitation: 'Current conditions at an airport, not at the overpass time or site.' }
      : { item: 'Measured station wind', source: 'METAR', observed: null, retrieved: null, value: 'not queried / unavailable', resolution: '—', independence: 'UNAVAILABLE', limitation: '' },
    f.source.kind === 'independent_detection' && f.source.plume
      ? { item: 'High-resolution plume (independent)', source: `Carbon Mapper · ${f.source.plume.platform ?? ''}`, observed: t(f.source.plume.observed_at), retrieved: t(result.evidence.carbon_mapper?.retrieved_at),
          value: f.source.plume.emission_kg_h != null ? `${Math.round(f.source.plume.emission_kg_h)} kg/h` : 'plume, rate not given', resolution: `${f.source.plume.gsd_m ?? '30–60'} m`, independence: 'INDEPENDENT SENSOR', limitation: 'A snapshot of one source; not necessarily the same event as the 30-day signal.' }
      : { item: 'High-resolution plume (independent)', source: 'Carbon Mapper / NASA EMIT', observed: null, retrieved: t(result.evidence.carbon_mapper?.retrieved_at),
          value: f.nearby_plumes.length ? `none in cell · ${f.nearby_plumes.length} within 50 km` : 'none in cell', resolution: '30–60 m', independence: result.evidence.carbon_mapper?.available ? 'INDEPENDENT SENSOR' : 'UNAVAILABLE', limitation: 'Targeted acquisitions: absence of a plume is not evidence of no emission.' },
    refError
      ? { item: 'TROPOMI reference detection', source: 'SRON / CAMS', observed: null, retrieved: null, value: `lookup failed (${refError})`, resolution: '—', independence: 'UNAVAILABLE', limitation: '' }
      : { item: 'TROPOMI reference detection', source: refs?.length ? refs[0].properties.sources.map((s) => (s === 'sron_weekly' ? 'SRON' : 'CAMS')).join(' + ') + ' (one event, counted once)' : 'SRON / CAMS',
          observed: refs?.length ? t(refs[0].properties.detected_at_utc) : null, retrieved: null,
          value: refs == null ? 'checking…' : refs.length ? `${refs.length} event(s) in cell during window · ${refs[0].properties.rate_t_h ?? '—'} t/h` : 'no event in cell during window',
          resolution: 'TROPOMI pixel; location ±several km', independence: 'TROPOMI-DERIVED (not independent)', limitation: 'Same sensor as GasGuard: agreement is not validation; only clear-sky plumes above ~5 t/h are reported.' },
    { item: 'Infrastructure context', source: 'OpenStreetMap', observed: null, retrieved: t(f.infrastructure.retrieved_at),
      value: f.infrastructure.available ? `${f.infrastructure.count ?? 0} mapped features in cell` : f.infrastructure.queried ? 'unavailable' : 'not queried', resolution: 'vector map',
      independence: f.infrastructure.available ? 'CONTEXT' : 'UNAVAILABLE', limitation: 'Mapping is incomplete; proximity is not attribution.' },
    { item: 'Model prediction', source: `${f.model.name} ${f.model.version}`, observed: null, retrieved: null,
      value: f.model.kind === 'supervised' ? `${f.model.predicted_class} · ranking score ${(f.model.plume_probability ?? 0).toFixed(3)}` : `anomaly percentile ${f.model.percentile}`, resolution: '27.75 km cell',
      independence: 'MODEL OUTPUT', limitation: f.model.kind === 'supervised' ? 'Experimental; ranking score, not a probability of a plume or leak.' : 'Statistical anomaly, not a detection.' },
  ]
  return (
    <details className="rounded-lg border border-line bg-mist/70 p-3 text-[11px]" data-testid="evidence-ledger" open>
      <summary className="cursor-pointer font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Evidence ledger · {rows.length} items</summary>
      <div className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <div key={r.item} className="rounded border border-line bg-mist/60 p-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium text-ink">{r.item}</span>
              <span className={`font-mono text-[10.5px] ${TONE[r.independence]}`}>{r.independence}</span>
            </div>
            <div className="text-ink">{r.value}</div>
            <div className="text-[11px] text-muted">
              {r.source}{r.observed ? ` · observed ${r.observed}` : ''}{r.retrieved ? ` · retrieved ${r.retrieved}` : ''} · {r.resolution}
            </div>
            {r.limitation && <div className="text-[11px] text-amber-700">{r.limitation}</div>}
          </div>
        ))}
      </div>
    </details>
  )
}
