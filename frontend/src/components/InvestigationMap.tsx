import { useEffect } from 'react'
import { CircleMarker, GeoJSON, MapContainer, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import type { Feature, Geometry } from 'geojson'
import { useApi } from '../api'
import { RISK_TONE } from './investigation'

type GeoProps = { state: string; code: string }
export type GeoData = {
  type: 'FeatureCollection'
  metadata: { source: string; licence: string; note: string }
  features: Feature<Geometry, GeoProps>[]
}

export type MapMarker = {
  id: string
  lat: number
  lon: number
  label: string
  sublabel?: string
  kind: 'selection' | 'finding' | 'observation'
  verified?: boolean
  risk?: string
  band?: string
  percentile?: number | null
  demo?: boolean
  active?: boolean
}

const INDIA_CENTER: [number, number] = [22.6, 80.5]

function MapEvents({ onMapClick }: { onMapClick?: (lat: number, lon: number) => void }) {
  useMapEvents({
    click: (e) => onMapClick?.(e.latlng.lat, e.latlng.lng),
  })
  return null
}

function Focus({ lat, lon, zoom }: { lat: number | null; lon: number | null; zoom: number }) {
  const map = useMap()
  useEffect(() => {
    if (lat !== null && lon !== null && Number.isFinite(lat) && Number.isFinite(lon)) {
      map.flyTo([lat, lon], zoom, { duration: 0.7 })
    }
  }, [lat, lon, zoom, map])
  return null
}

function ResetView() {
  const map = useMap()
  return (
    <button
      className="absolute right-3 top-3 z-[500] rounded-md border border-line bg-white/95 px-2.5 py-1.5 text-[11px] font-medium text-ink shadow-card hover:bg-white"
      onClick={() => map.flyTo(INDIA_CENTER, 4, { duration: 0.6 })}
    >
      Reset view
    </button>
  )
}

export default function InvestigationMap({
  selectedState,
  markers,
  focus,
  onStateClick,
  onMapClick,
  heightClass = 'h-[520px] lg:h-[calc(100vh-170px)]',
  showLegend = true,
}: {
  selectedState?: string | null
  markers: MapMarker[]
  focus?: { lat: number | null; lon: number | null; zoom?: number }
  onStateClick?: (state: string) => void
  onMapClick?: (lat: number, lon: number) => void
  heightClass?: string
  showLegend?: boolean
}) {
  const geoApi = useApi<GeoData>('/geo')

  const styleFor = (feature?: Feature): L.PathOptions => {
    const name = (feature?.properties as GeoProps | null)?.state ?? ''
    const isSelected = Boolean(selectedState) && name === selectedState
    return {
      color: isSelected ? '#1d47d1' : '#ffffff',
      weight: isSelected ? 2.4 : 0.8,
      fillColor: isSelected ? '#dfeee2' : '#eef1ec',
      fillOpacity: isSelected ? 0.85 : 0.9,
    }
  }

  return (
    <div className={`relative w-full overflow-hidden rounded-xl border border-line bg-white ${heightClass}`}>
      <MapContainer
        center={INDIA_CENTER}
        zoom={4}
        minZoom={3}
        maxZoom={12}
        scrollWheelZoom
        className="h-full w-full"
        style={{ cursor: onMapClick ? 'crosshair' : undefined }}
      >
        <TileLayer
          attribution='Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, DeLorme, NAVTEQ'
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
          maxZoom={16}
        />
        {geoApi.data && (
          <GeoJSON
            key={selectedState ?? 'none'}
            data={geoApi.data}
            style={styleFor}
            onEachFeature={(feature, layer) => {
              const name = (feature.properties as GeoProps | null)?.state ?? ''
              layer.bindTooltip(name, { className: 'state-tooltip', sticky: true, direction: 'auto' })
              layer.on('click', (e) => {
                L.DomEvent.stopPropagation(e.originalEvent)
                onStateClick?.(name)
              })
              layer.on('mouseover', () => {
                const el = (layer as unknown as { getElement?: () => HTMLElement | null }).getElement?.()
                if (el && onStateClick) el.style.cursor = 'pointer'
              })
            }}
          />
        )}
        <MapEvents onMapClick={onMapClick} />
        {focus && <Focus lat={focus.lat} lon={focus.lon} zoom={focus.zoom ?? 6} />}

        {markers.map((m) => {
          const negativeOutlier = Boolean(m.band?.toLowerCase().includes('negative'))
          const pct = typeof m.percentile === 'number' ? m.percentile : 100
          const bandColor = negativeOutlier
            ? '#64748b'
            : pct <= 1
              ? '#b42318'
              : pct <= 5
                ? '#c2500f'
                : '#2f7d4b'
          const color =
            m.kind === 'finding'
              ? (RISK_TONE[m.risk ?? '']?.dot ?? '#b45309')
              : m.kind === 'observation'
                ? bandColor
                : m.verified
                  ? '#1d47d1'
                  : '#b45309'
          const radius = m.kind === 'selection' ? (m.active ? 9 : 7) : m.kind === 'observation' ? 4 : 8
          return (
            <CircleMarker
              key={m.id}
              center={[m.lat, m.lon]}
              radius={radius}
              pathOptions={{
                color,
                weight: m.kind === 'observation' ? 1 : 2,
                fillColor: m.demo ? '#ffffff' : color,
                fillOpacity: m.kind === 'observation' ? 0.55 : m.demo ? 0.75 : 0.9,
                dashArray: m.demo ? '2 2' : undefined,
              }}
            >
              <Popup>
                <div style={{ minWidth: 170 }}>
                  <div style={{ fontWeight: 600, color: '#14213a', fontSize: 12 }}>{m.label}</div>
                  {m.sublabel && <div style={{ color: '#5b6880', fontSize: 11, marginTop: 2 }}>{m.sublabel}</div>}
                  {m.risk && <div style={{ color: '#5b6880', fontSize: 11, marginTop: 2 }}>Risk band: {m.risk}</div>}
                  {m.kind === 'observation' && (
                    <div style={{ color: '#5b6880', fontSize: 10.5, marginTop: 4 }}>
                      {m.band ? `Anomaly band: ${m.band}` : 'Satellite grid cell'}
                      {typeof m.percentile === 'number'
                        ? ` · score percentile ${m.percentile.toFixed(2)}%`
                        : ''}
                      . Statistical anomaly, not a leak measurement.
                    </div>
                  )}
                  {m.kind === 'selection' && (
                    <div style={{ color: '#5b6880', fontSize: 10.5, marginTop: 4 }}>
                      {m.verified
                        ? 'State boundary reference point. Not an asset coordinate.'
                        : 'User-selected point. Not a verified asset location.'}
                    </div>
                  )}
                  {m.demo && (
                    <div style={{ color: '#6d4aa8', fontSize: 10.5, marginTop: 4 }}>
                      Synthetic demonstration marker. Not a real observation location.
                    </div>
                  )}
                </div>
              </Popup>
            </CircleMarker>
          )
        })}
        <ResetView />
      </MapContainer>

      {geoApi.error && (
        <div className="absolute left-3 top-3 z-[500] rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-700">
          State boundaries unavailable. Map points still work.
        </div>
      )}

      {showLegend && (
        <div className="pointer-events-none absolute bottom-6 left-3 z-[500] rounded-lg border border-line bg-white/95 px-3 py-2 shadow-card">
          <div className="eyebrow mb-1.5">Legend</div>
          <div className="space-y-1 text-[10.5px] text-muted">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-forest-700 bg-forest-700" />
              Verified state reference
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-amber-600 bg-amber-600" />
              User-selected point
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-critical bg-critical" />
              Finding marker (risk band)
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full border border-amber-600 bg-amber-500/60" />
              Scored Sentinel-5P grid cell
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-dashed border-violet-600 bg-white" />
              Synthetic demonstration
            </div>
          </div>
          <div className="mt-1.5 border-t border-line pt-1.5 text-[9.5px] leading-snug text-muted/80">
            Boundaries: geoBoundaries. No pipeline routes or asset coordinates are drawn.
          </div>
        </div>
      )}
    </div>
  )
}
