/**
 * Street-level context near a finding, from a licensed provider (Mapillary) through the backend proxy
 * (`/api/context/street`). The access token stays on the server. When no provider is configured or a location has
 * no coverage, an honest unavailable state is shown — imagery is never synthesised.
 *
 * Photographs are geographic context (roads, buildings, land use) on their capture date. They cannot show methane.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Camera, ExternalLink, Loader2, Navigation, RefreshCw } from 'lucide-react'

export interface StreetImage {
  id: string
  captured_at: string | null
  thumb_url: string
  thumb_small_url?: string
  lat?: number
  lon?: number
  compass_angle?: number | null
  is_pano?: boolean
  distance_km?: number
  bearing_from_point_deg?: number
  page_url?: string
}
export interface StreetResponse {
  available: boolean
  configured?: boolean
  reason?: string | null
  provider: string
  attribution?: string
  caveat?: string
  images?: StreetImage[]
  retrieved_at?: string
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
const compass = (deg?: number | null) => (deg == null ? '—' : COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8])

export default function StreetView({ lat, lon, compact = false, onGroundView }: { lat: number; lon: number; compact?: boolean; onGroundView?: (kind: 'photoreal' | 'satellite') => void }) {
  const [radius, setRadius] = useState(1)
  const [data, setData] = useState<StreetResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [idx, setIdx] = useState(0)
  const [imgLoaded, setImgLoaded] = useState(false)
  const ctrl = useRef<AbortController | null>(null)

  const load = useCallback(() => {
    ctrl.current?.abort()
    const c = new AbortController()
    ctrl.current = c
    setLoading(true)
    setError(null)
    const t = window.setTimeout(() => c.abort(), 30000)
    fetch(`/api/context/street?lat=${lat}&lon=${lon}&radius_km=${radius}`, { signal: c.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return (await r.json()) as StreetResponse
      })
      .then((d) => {
        setData(d)
        setIdx(0)
      })
      .catch((e: Error) => {
        if (c.signal.aborted && ctrl.current !== c) return // superseded by a newer request
        setError(e.name === 'AbortError' ? 'The street-imagery request timed out.' : `Request failed (${e.message}).`)
      })
      .finally(() => {
        window.clearTimeout(t)
        if (ctrl.current === c) setLoading(false)
      })
  }, [lat, lon, radius])

  useEffect(() => {
    load()
    return () => ctrl.current?.abort()
  }, [load])

  const images = data?.images ?? []
  const im = images[idx]
  useEffect(() => setImgLoaded(false), [im?.id])

  return (
    <div data-testid="street-view">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[11.5px] text-muted">Search radius</span>
        <div className="seg" role="group" aria-label="Street imagery search radius">
          {[0.5, 1, 2, 3].map((r) => (
            <button key={r} type="button" aria-pressed={radius === r} onClick={() => setRadius(r)} className={`seg-item px-2 py-0.5 ${radius === r ? 'seg-item-active' : ''}`}>
              {r} km
            </button>
          ))}
        </div>
        {loading && <Loader2 size={14} className="animate-spin text-forest-600" aria-label="Loading street imagery" />}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[12px] text-red-700">
          <span>{error}</span>
          <button type="button" className="btn h-7 px-2 text-[11.5px]" onClick={load}>
            <RefreshCw size={12} aria-hidden /> Retry
          </button>
        </div>
      )}

      {!error && !data && <div className="skeleton h-40 w-full rounded-xl" aria-busy="true" />}

      {!error && data && !data.available && (
        <div className="rounded-xl border border-line/70 bg-mist/50 p-3 text-[12px] text-ink/80" data-testid="street-unavailable">
          <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-ink">
            <Camera size={14} className="text-muted" aria-hidden /> Not available · no street-level photographs in this installation
          </div>
          {data.reason}
          {onGroundView ? (
            <div className="mt-2" data-testid="ground-fallback">
              <div className="mb-1 text-[11.5px] text-muted">Look at the ground around the anomaly with the data this installation has:</div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="btn btn-primary h-8 px-2.5 text-[12px]" data-ground="photoreal" onClick={() => onGroundView('photoreal')}>
                  <Navigation size={13} aria-hidden /> Fly to the site in Photoreal 3D
                </button>
                <button type="button" className="btn h-8 px-2.5 text-[12px]" data-ground="satellite" onClick={() => onGroundView('satellite')}>
                  Satellite close-up (≈3 km)
                </button>
              </div>
              <p className="mt-1.5 text-[11px] text-muted">Photoreal 3D Tiles are textured only where Google has coverage; otherwise terrain and imagery are shown. Neither shows methane.</p>
            </div>
          ) : (
            <p className="mt-1 text-[11.5px] text-muted">Use <b>Photoreal</b> or <b>3D buildings</b> on the map for surrounding roads and buildings instead.</p>
          )}
        </div>
      )}

      {!error && data?.available && im && (
        <div data-testid="street-imagery">
          <div className="relative overflow-hidden rounded-xl bg-mist">
            {!imgLoaded && <div className="skeleton absolute inset-0" aria-hidden />}
            <img
              key={im.id}
              src={im.thumb_url}
              alt={`Street-level photograph ${im.distance_km != null ? `${im.distance_km} km ${compass(im.bearing_from_point_deg)} of the finding` : 'near the finding'}, captured ${im.captured_at ?? 'on an unknown date'}`}
              onLoad={() => setImgLoaded(true)}
              className={`w-full object-cover transition-opacity duration-300 ${compact ? 'h-44' : 'h-64'} ${imgLoaded ? 'opacity-100' : 'opacity-0'}`}
            />
            {images.length > 1 && (
              <>
                <button type="button" aria-label="Previous photograph" onClick={() => setIdx((i) => (i - 1 + images.length) % images.length)} className="glass absolute left-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-ink">
                  <ChevronLeft size={16} />
                </button>
                <button type="button" aria-label="Next photograph" onClick={() => setIdx((i) => (i + 1) % images.length)} className="glass absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-ink">
                  <ChevronRight size={16} />
                </button>
              </>
            )}
            <div className="glass absolute bottom-2 left-2 rounded-lg px-2 py-1 text-[11px] text-ink">
              {idx + 1}/{images.length} · {im.captured_at ?? 'date unknown'}
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink/80">
            {im.distance_km != null && (
              <span className="inline-flex items-center gap-1">
                <Navigation size={12} style={{ transform: `rotate(${im.bearing_from_point_deg ?? 0}deg)` }} aria-hidden />
                {im.distance_km < 1 ? `${Math.round(im.distance_km * 1000)} m` : `${im.distance_km.toFixed(2)} km`} {compass(im.bearing_from_point_deg)} of the finding
              </span>
            )}
            {im.compass_angle != null && <span>camera facing {compass(im.compass_angle)}</span>}
            {im.lat != null && im.lon != null && <span className="font-mono text-[11px]">{im.lat.toFixed(5)}, {im.lon.toFixed(5)}</span>}
            {im.page_url && (
              <a href={im.page_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-forest-700">
                Explore on Mapillary <ExternalLink size={11} aria-hidden />
              </a>
            )}
          </div>
          {images.length > 1 && (
            <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1 scroll-thin">
              {images.map((x, i) => (
                <button key={x.id} type="button" onClick={() => setIdx(i)} aria-label={`Photograph ${i + 1}`} aria-pressed={i === idx}
                  className={`shrink-0 overflow-hidden rounded-lg ring-2 transition ${i === idx ? 'ring-forest-500' : 'ring-transparent hover:ring-line'}`}>
                  <img src={x.thumb_small_url ?? x.thumb_url} alt="" loading="lazy" className="h-12 w-16 object-cover" />
                </button>
              ))}
            </div>
          )}
          <p className="mt-1.5 text-[11px] leading-snug text-muted">
            {data.attribution ?? data.provider}. {data.caveat}
          </p>
        </div>
      )}
    </div>
  )
}
