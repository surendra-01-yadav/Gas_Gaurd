import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Viewer } from 'resium'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import type { GeoData } from './InvestigationMap'
import type { GeoJsonGeometry, LayerFeature, LayerFeatureCollection } from '../api'
import ErrorBoundary from './ErrorBoundary'
import { useElementSize } from '../hooks/useElementSize'
import { flyToGround, mountGroundPlume, normaliseSeverity } from '../live/groundPlume'
import { rampAt } from '../live/pollutantRamps'

// Whole-Earth view used on first load and by "reset camera". No country,
// state or city is selected automatically.
const GLOBAL_VIEW = {
  lon: 78,
  lat: 12,
  height: 18_500_000,
}

export type DrawMode = 'polygon' | 'rectangle' | 'circle'

export interface GlobeFinding {
  id: string
  findingRef: string
  investigationId: string
  lat: number
  lon: number
  severity: string
  value: number | null
  baseline: number | null
  unit: string
  observedAt: string | null
  score: number | null
  gasName: string
  label: string
  properties: Record<string, unknown>
}

const ION_TOKEN = (import.meta.env.VITE_CESIUM_ION_TOKEN ?? '').trim()
if (ION_TOKEN) Cesium.Ion.defaultAccessToken = ION_TOKEN
const ION_ENABLED = Boolean(ION_TOKEN)

type MapMode =
  | 'satellite'
  | 'imagery'
  | 'hybrid'
  | 'street'
  | 'topo'
  | 'dark'
  | 'light'
  | 'terrain'
  | 'buildings'
  | 'photoreal'
  | 'night'
  | 'atmosphere'

const MAP_MODES: { id: MapMode; label: string; hint: string; requiresIon?: boolean }[] = [
  { id: 'satellite', label: 'Satellite', hint: 'Esri World Imagery' },
  { id: 'hybrid', label: 'Hybrid', hint: 'Esri imagery with place labels and boundaries' },
  { id: 'street', label: 'Street', hint: 'OpenStreetMap raster tiles' },
  { id: 'topo', label: 'Topographic', hint: 'OpenTopoMap contours and landforms' },
  { id: 'dark', label: 'Dark', hint: 'CARTO Dark Matter basemap' },
  { id: 'light', label: 'Light', hint: 'CARTO Positron basemap' },
  { id: 'terrain', label: 'Terrain 3D', hint: 'Cesium World Terrain elevation', requiresIon: true },
  { id: 'buildings', label: '3D Buildings', hint: 'Cesium OSM Buildings — real OpenStreetMap footprints and heights on World Terrain (untextured); coverage follows OSM', requiresIon: true },
  {
    id: 'photoreal',
    label: 'Photoreal 3D',
    hint: 'Google Photorealistic 3D Tiles — textured 3D cities only where Google has coverage (e.g. Melbourne); most Indian cities show terrain + imagery only',
    requiresIon: true,
  },
  { id: 'night', label: 'Night', hint: 'NASA VIIRS City Lights 2012 night imagery' },
  { id: 'atmosphere', label: 'Atmospheric', hint: 'Relief imagery with atmosphere scattering' },
  { id: 'imagery', label: 'Relief', hint: 'Bundled Natural Earth II relief, offline' },
]

const SEVERITY_COLORS: Record<string, string> = {
  critical: '#dc2626',
  high: '#f97316',
  moderate: '#eab308',
  low: '#3b82f6',
}

function severityColor(severity: string): Cesium.Color {
  return Cesium.Color.fromCssColorString(SEVERITY_COLORS[severity.toLowerCase()] ?? '#3b82f6')
}

function severityWeight(severity: string): number {
  const key = severity.toLowerCase()
  if (key === 'critical') return 1
  if (key === 'high') return 0.72
  if (key === 'moderate') return 0.45
  return 0.2
}

function severityRank(severity: string): number {
  const key = severity.toLowerCase()
  if (key === 'critical') return 4
  if (key === 'high') return 3
  if (key === 'moderate') return 2
  return 1
}

async function imageryProviderFor(mode: MapMode): Promise<Cesium.ImageryProvider> {
  switch (mode) {
    case 'street':
      return new Cesium.UrlTemplateImageryProvider({
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        credit: new Cesium.Credit('© OpenStreetMap contributors', false),
        maximumLevel: 19,
      })
    case 'topo':
      return new Cesium.UrlTemplateImageryProvider({
        url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
        credit: new Cesium.Credit('© OpenTopoMap (CC-BY-SA) · © OpenStreetMap contributors', false),
        maximumLevel: 17,
        subdomains: ['a', 'b', 'c'],
      })
    case 'dark':
      return new Cesium.UrlTemplateImageryProvider({
        url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
        credit: new Cesium.Credit('© CARTO · © OpenStreetMap contributors', false),
        maximumLevel: 19,
        subdomains: ['a', 'b', 'c'],
      })
    case 'light':
      return new Cesium.UrlTemplateImageryProvider({
        url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
        credit: new Cesium.Credit('© CARTO · © OpenStreetMap contributors', false),
        maximumLevel: 19,
        subdomains: ['a', 'b', 'c'],
      })
    case 'night':
      // Cesium's former Earth-at-Night asset (3812) is not available to this
      // ion account, so use NASA GIBS VIIRS City Lights, a supported public
      // night-lights layer, instead of fabricating an ion asset.
      return new Cesium.UrlTemplateImageryProvider({
        url: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_CityLights_2012/default/2012-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg',
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        credit: new Cesium.Credit('NASA Earth Observatory · VIIRS City Lights 2012 (NASA GIBS)', false),
        maximumLevel: 8,
      })
    case 'photoreal':
      // The photorealistic mesh is opaque and covers the imagery, so keep the
      // bundled offline relief map beneath it instead of streaming hidden tiles.
      return Cesium.TileMapServiceImageryProvider.fromUrl(
        Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII'),
      )
    case 'satellite':
    case 'hybrid':
    case 'terrain':
    case 'buildings':
      return Cesium.ArcGisMapServerImageryProvider.fromUrl(
        'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer',
        { enablePickFeatures: false },
      )
    default:
      return Cesium.TileMapServiceImageryProvider.fromUrl(
        Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII'),
      )
  }
}

type GlobeTool = 'select' | 'distance' | 'area' | 'coords'

type LatLon = { lat: number; lon: number }

type Measurement =
  | { kind: 'distance'; meters: number; from: LatLon; to: LatLon }
  | { kind: 'area'; squareKm: number; vertices: number }

export interface LayerSpec {
  code: string
  color: string
  features: LayerFeatureCollection
}

export interface AoiOverlay {
  geojson: GeoJsonGeometry
  label: string
}

interface PickedEntity extends Cesium.Entity {
  gaspProperties?: Record<string, unknown>
}

export interface PlumeOverlay {
  lat: number
  lon: number
  severity: string
  label: string
}

/** A tiled raster from a genuine dataset (land cover, land-surface temperature), drawn above the basemap. */
export interface RasterSpec {
  code: string
  url: string
  alpha: number
}

interface Props {
  geo: GeoData | null
  layers: LayerSpec[]
  rasters?: RasterSpec[]
  findings: GlobeFinding[]
  plume: PlumeOverlay | null
  aoi: AoiOverlay | null
  drawMode: DrawMode | null
  focusBounds: [number, number, number, number] | null
  flyNonce: number
  onDraw: (geojson: GeoJsonGeometry, mode: DrawMode) => void
  onPick: (properties: Record<string, unknown>) => void
  onDrawCancel: () => void
  onClearSelection?: () => void
}

// Cesium ion failures arrive as RequestErrorEvent (statusCode, no message).
function describeError(error: unknown): string {
  const value = error as { message?: unknown; statusCode?: unknown } | null
  if (value && typeof value.message === 'string' && value.message) return value.message
  if (value && typeof value.statusCode === 'number') return `request refused (HTTP ${value.statusCode})`
  return 'request failed'
}

function canPick(viewer: Cesium.Viewer): boolean {
  if (viewer.isDestroyed()) return false
  const scene = viewer.scene
  if (scene.canvas.clientWidth <= 0 || scene.canvas.clientHeight <= 0) return false
  return scene.drawingBufferWidth > 0 && scene.drawingBufferHeight > 0
}

function configureScene(viewer: Cesium.Viewer) {
  // Dark scientific workspace: deep navy space, no star field (keeps the globe and overlays the focus).
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0b1626')
  viewer.scene.globe.showGroundAtmosphere = true
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString('#050b16')
  if (viewer.scene.skyBox) viewer.scene.skyBox.show = false
  if (viewer.scene.sun) viewer.scene.sun.show = false
  if (viewer.scene.moon) viewer.scene.moon.show = false
  if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = true
  viewer.scene.fog.enabled = true
  // Close enough for street-level 3D buildings and photorealistic city tiles;
  // Cesium's collision detection keeps the camera above terrain and meshes.
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = 40
  viewer.scene.screenSpaceCameraController.maximumZoomDistance = 42_000_000
}

function CameraButton({
  label,
  onClick,
  active,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-9 w-9 items-center justify-center border-b border-line/70 text-[13px] transition last:border-b-0 disabled:opacity-30 ${
        active ? 'bg-forest-50 text-forest-700' : 'text-ink/80 hover:bg-mist hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

function LayerToggle({
  label,
  active,
  disabled,
  title,
  onClick,
}: {
  label: string
  active: boolean
  disabled?: boolean
  title: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={`h-6 truncate rounded border px-1 font-mono text-[10px] uppercase tracking-[0.06em] transition disabled:cursor-not-allowed disabled:opacity-30 ${
        active
          ? 'border-cyan-200 bg-cyan-50 text-cyan-700'
          : 'border-line text-muted hover:bg-mist hover:text-ink'
      }`}
    >
      {label}
    </button>
  )
}

function geometryRings(geometry: GeoJsonGeometry | undefined): number[][][] {
  if (!geometry) return []
  if (geometry.type === 'Polygon') return (geometry.coordinates as number[][][]) ?? []
  if (geometry.type === 'MultiPolygon') {
    return ((geometry.coordinates as number[][][][]) ?? []).map((polygon) => polygon[0]).filter(Boolean)
  }
  return []
}

function featurePosition(feature: LayerFeature): { lon: number; lat: number } | null {
  const geometry = feature.geometry
  if (geometry?.type === 'Point') {
    const coords = geometry.coordinates as number[]
    if (coords.length >= 2) return { lon: Number(coords[0]), lat: Number(coords[1]) }
  }
  const props = feature.properties as Record<string, unknown>
  const lon = Number(props.lon)
  const lat = Number(props.lat)
  if (Number.isFinite(lon) && Number.isFinite(lat)) return { lon, lat }
  return null
}

function toPolygonHierarchy(ring: number[][]) {
  const flat = ring.flatMap(([lon, lat]) => [lon, lat])
  return new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(flat))
}

function drawCirclePolygon(lon: number, lat: number, radiusKm: number): number[][] {
  const points: number[][] = []
  const earthRadius = 6371.0088
  const angular = radiusKm / earthRadius
  const latRad = (lat * Math.PI) / 180
  const lonRad = (lon * Math.PI) / 180
  for (let i = 0; i <= 72; i += 1) {
    const bearing = (i / 72) * Math.PI * 2
    const pointLat = Math.asin(
      Math.sin(latRad) * Math.cos(angular) + Math.cos(latRad) * Math.sin(angular) * Math.cos(bearing),
    )
    const pointLon =
      lonRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angular) * Math.cos(latRad),
        Math.cos(angular) - Math.sin(latRad) * Math.sin(pointLat),
      )
    points.push([(pointLon * 180) / Math.PI, (pointLat * 180) / Math.PI])
  }
  return points
}

function samplePolygonPreview(
  mode: DrawMode,
  points: Cesium.Cartesian3[],
  cursor: Cesium.Cartesian3 | null,
): Cesium.Cartesian3[] | null {
  if (mode === 'polygon') {
    if (points.length < 3) return null
    return cursor ? [...points, cursor] : points
  }
  if (points.length !== 1 || !cursor) return null
  const anchor = Cesium.Cartographic.fromCartesian(points[0])
  const cursorCarto = Cesium.Cartographic.fromCartesian(cursor)
  const west = Math.min(anchor.longitude, cursorCarto.longitude)
  const east = Math.max(anchor.longitude, cursorCarto.longitude)
  const south = Math.min(anchor.latitude, cursorCarto.latitude)
  const north = Math.max(anchor.latitude, cursorCarto.latitude)
  if (mode === 'rectangle') {
    return [
      Cesium.Cartesian3.fromRadians(west, south),
      Cesium.Cartesian3.fromRadians(east, south),
      Cesium.Cartesian3.fromRadians(east, north),
      Cesium.Cartesian3.fromRadians(west, north),
    ]
  }
  const distance = new Cesium.EllipsoidGeodesic(anchor, cursorCarto).surfaceDistance
  const ring = drawCirclePolygon(
    Cesium.Math.toDegrees(anchor.longitude),
    Cesium.Math.toDegrees(anchor.latitude),
    Math.max(distance, 1000) / 1000,
  )
  return ring.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat))
}

function buildDrawnGeometry(mode: DrawMode, points: Cesium.Cartesian3[]): GeoJsonGeometry | null {
  if (mode === 'polygon') {
    if (points.length < 3) return null
    const ring = points.map((point) => {
      const carto = Cesium.Cartographic.fromCartesian(point)
      return [Number(Cesium.Math.toDegrees(carto.longitude).toFixed(5)), Number(Cesium.Math.toDegrees(carto.latitude).toFixed(5))]
    })
    ring.push([...ring[0]])
    return { type: 'Polygon', coordinates: [ring] }
  }
  if (points.length < 2) return null
  const first = Cesium.Cartographic.fromCartesian(points[0])
  const second = Cesium.Cartographic.fromCartesian(points[1])
  if (mode === 'rectangle') {
    const west = Number(Cesium.Math.toDegrees(Math.min(first.longitude, second.longitude)).toFixed(5))
    const east = Number(Cesium.Math.toDegrees(Math.max(first.longitude, second.longitude)).toFixed(5))
    const south = Number(Cesium.Math.toDegrees(Math.min(first.latitude, second.latitude)).toFixed(5))
    const north = Number(Cesium.Math.toDegrees(Math.max(first.latitude, second.latitude)).toFixed(5))
    return {
      type: 'Polygon',
      coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
    }
  }
  const distance = new Cesium.EllipsoidGeodesic(first, second).surfaceDistance
  const ring = drawCirclePolygon(
    Cesium.Math.toDegrees(first.longitude),
    Cesium.Math.toDegrees(first.latitude),
    Math.max(distance, 1000) / 1000,
  )
  return { type: 'Polygon', coordinates: [ring] }
}

const EARTH_RADIUS_KM = 6371.0088

function cartographicToLatLon(cartographic: Cesium.Cartographic): LatLon {
  return {
    lat: Cesium.Math.toDegrees(cartographic.latitude),
    lon: Cesium.Math.toDegrees(cartographic.longitude),
  }
}

function formatCoordinate(coord: LatLon) {
  return `${coord.lat.toFixed(5)}, ${coord.lon.toFixed(5)}`
}

function geodesicAreaSquareKm(points: Cesium.Cartesian3[]) {
  if (points.length < 3) return 0
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const first = Cesium.Cartographic.fromCartesian(points[index])
    const second = Cesium.Cartographic.fromCartesian(points[(index + 1) % points.length])
    // Spherical excess on a sphere of mean Earth radius; not a projected planar area.
    sum +=
      (second.longitude - first.longitude) *
      (2 + Math.sin(first.latitude) + Math.sin(second.latitude))
  }
  return Math.abs((sum * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2)
}

function sampleGeodesicPositions(
  start: Cesium.Cartesian3,
  end: Cesium.Cartesian3,
  steps = 48,
): Cesium.Cartesian3[] {
  const geodesic = new Cesium.EllipsoidGeodesic(
    Cesium.Cartographic.fromCartesian(start),
    Cesium.Cartographic.fromCartesian(end),
  )
  const positions: Cesium.Cartesian3[] = []
  for (let index = 0; index <= steps; index += 1) {
    const sample = geodesic.interpolateUsingFraction(index / steps)
    positions.push(Cesium.Cartesian3.fromRadians(sample.longitude, sample.latitude, 0))
  }
  return positions
}

function ToolButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-9 w-9 items-center justify-center border-b border-line/70 text-[13px] transition last:border-b-0 disabled:opacity-30 ${
        active ? 'bg-amber-50 text-amber-700' : 'text-ink/80 hover:bg-mist hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

export default function CesiumGlobe({
  geo,
  layers,
  rasters = [],
  findings,
  plume,
  aoi,
  drawMode,
  focusBounds,
  flyNonce,
  onDraw,
  onPick,
  onDrawCancel,
  onClearSelection,
}: Props) {
  const [viewer, setViewer] = useState<Cesium.Viewer | null>(null)
  const [autoRotate, setAutoRotate] = useState(true)
  const idleRef = useRef({ paused: false, timer: 0 })
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [mapMode, setMapMode] = useState<MapMode>('satellite')
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [imageryOpacity, setImageryOpacity] = useState(1)
  // True elevation by default; exaggeration is an explicit, labelled choice.
  const [terrainExaggeration, setTerrainExaggeration] = useState(1)
  // Real elevation and real building footprints are on by default (when the ion
  // token is configured), so the Earth is never a flat textured sphere. OSM
  // Buildings stream only at city zoom (screen-space error), not at global view.
  const [terrainOn, setTerrainOn] = useState(ION_ENABLED)
  const [buildingsOn, setBuildingsOn] = useState(ION_ENABLED)
  const [terrainLive, setTerrainLive] = useState(false)
  const [view2D, setView2D] = useState(false)
  // 3D Tiles cannot be projected in 2D (Cesium halts rendering); they are hidden while 2D is active.
  const view2DRef = useRef(false)
  const [modeBusy, setModeBusy] = useState(false)
  const [modeNote, setModeNote] = useState<string | null>(null)
  const modeSequenceRef = useRef(0)
  const terrainSequenceRef = useRef(0)
  const imageryLayerRef = useRef<Cesium.ImageryLayer | null>(null)
  const buildingsRef = useRef<Cesium.Cesium3DTileset | null>(null)
  const photorealRef = useRef<Cesium.Cesium3DTileset | null>(null)
  const buildingsEffective = mapMode === 'buildings' || (buildingsOn && mapMode !== 'photoreal')
  const [tool, setTool] = useState<GlobeTool>('select')
  const [measurement, setMeasurement] = useState<Measurement | null>(null)
  const [cursorCoord, setCursorCoord] = useState<LatLon | null>(null)
  const [pinnedCoord, setPinnedCoord] = useState<LatLon | null>(null)
  const [coordInput, setCoordInput] = useState({ lat: '23.0225', lon: '72.5714' })
  const [coordError, setCoordError] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const containerRef = useRef<HTMLDivElement>(null)
  const { width: hostWidth, height: hostHeight, ready: hostReady } = useElementSize(containerRef)
  const drawModeRef = useRef<DrawMode | null>(drawMode)
  const toolRef = useRef<GlobeTool>('select')
  const onDrawRef = useRef(onDraw)
  const onPickRef = useRef(onPick)
  const onDrawCancelRef = useRef(onDrawCancel)
  const onClearSelectionRef = useRef(onClearSelection)
  const measureEntitiesRef = useRef<Cesium.Entity[]>([])
  const pinEntityRef = useRef<Cesium.Entity | null>(null)

  useEffect(() => {
    drawModeRef.current = drawMode
  }, [drawMode])
  useEffect(() => {
    toolRef.current = tool
    if (tool !== 'coords') setCursorCoord(null)
  }, [tool])
  useEffect(() => {
    onDrawRef.current = onDraw
  }, [onDraw])
  useEffect(() => {
    onPickRef.current = onPick
  }, [onPick])
  useEffect(() => {
    onDrawCancelRef.current = onDrawCancel
  }, [onDrawCancel])
  useEffect(() => {
    onClearSelectionRef.current = onClearSelection
  }, [onClearSelection])

  const attachViewer = useCallback((ref: { cesiumElement?: Cesium.Viewer } | null) => {
    const next = ref?.cesiumElement ?? null
    if (next && import.meta.env.DEV) {
      const w = window as unknown as { __gaspViewer?: Cesium.Viewer; __gaspCesium?: typeof Cesium }
      w.__gaspViewer = next
      w.__gaspCesium = Cesium
    }
    setViewer((current) => (current === next ? current : next))
  }, [])

  const clearMeasurementGraphics = useCallback(() => {
    const instance = viewer
    if (!instance || instance.isDestroyed()) {
      measureEntitiesRef.current = []
      return
    }
    for (const entity of measureEntitiesRef.current) instance.entities.remove(entity)
    measureEntitiesRef.current = []
  }, [viewer])

  const pinCoordinate = useCallback(
    (coord: LatLon) => {
      setPinnedCoord(coord)
      setCoordInput({ lat: coord.lat.toFixed(5), lon: coord.lon.toFixed(5) })
      setCoordError(null)
      if (!viewer || viewer.isDestroyed()) return
      if (pinEntityRef.current) viewer.entities.remove(pinEntityRef.current)
      pinEntityRef.current = viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(coord.lon, coord.lat, 0),
        point: {
          pixelSize: 8,
          color: Cesium.Color.fromCssColorString('#67e8f9'),
          outlineColor: Cesium.Color.fromCssColorString('#ffffff'),
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
    },
    [viewer],
  )

  const flyToCoordinate = useCallback(
    (coord: LatLon) => {
      pinCoordinate(coord)
      if (!viewer || viewer.isDestroyed()) return
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(coord.lon, coord.lat, 120_000),
        duration: 1.2,
      })
    },
    [pinCoordinate, viewer],
  )

  const copyCoordinate = useCallback(async (coord: LatLon | null) => {
    if (!coord) return
    try {
      await navigator.clipboard.writeText(formatCoordinate(coord))
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    window.setTimeout(() => setCopyState('idle'), 1600)
  }, [])

  const clearTemporary = useCallback(() => {
    clearMeasurementGraphics()
    setMeasurement(null)
    setCursorCoord(null)
    setPinnedCoord(null)
    setCoordError(null)
    setTool('select')
    if (viewer && !viewer.isDestroyed() && pinEntityRef.current) {
      viewer.entities.remove(pinEntityRef.current)
      pinEntityRef.current = null
    }
    onClearSelectionRef.current?.()
  }, [clearMeasurementGraphics, viewer])

  useEffect(() => {
    if (!drawMode) return
    setTool('select')
    setMeasurement(null)
    setCursorCoord(null)
    clearMeasurementGraphics()
    if (viewer && !viewer.isDestroyed() && pinEntityRef.current) {
      viewer.entities.remove(pinEntityRef.current)
      pinEntityRef.current = null
    }
  }, [drawMode, clearMeasurementGraphics, viewer])

  useEffect(() => {
    if (!viewer) return
    // The Viewer's built-in LEFT_CLICK / double-click pickers are unused: selection is
    // handled below. Removing them avoids a second Cesium pick pass on every click.
    const events = viewer.screenSpaceEventHandler
    if (events && !events.isDestroyed()) {
      events.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK)
      events.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
    }
  }, [viewer])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    if (!hostReady) {
      viewer.scene.screenSpaceCameraController.enableInputs = false
      return
    }
    viewer.scene.screenSpaceCameraController.enableInputs = true
    viewer.resize()
    viewer.scene.requestRender()
  }, [viewer, hostReady, hostWidth, hostHeight])

  useEffect(() => {
    if (!viewer) return
    configureScene(viewer)
    // Open on the whole Earth; no country, state or city is auto-selected.
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(GLOBAL_VIEW.lon, GLOBAL_VIEW.lat, GLOBAL_VIEW.height),
    })
  }, [viewer])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    const sequence = modeSequenceRef.current + 1
    modeSequenceRef.current = sequence
    let cancelled = false
    void (async () => {
      setModeBusy(true)
      setModeNote(null)
      // Set once the requested imagery is on the globe, so a later 3D-asset
      // failure keeps that imagery instead of swapping in the offline fallback.
      let imageryLoaded = false
      try {
        const provider = await imageryProviderFor(mapMode)
        if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
        viewer.imageryLayers.removeAll()
        const layer = viewer.imageryLayers.addImageryProvider(provider)
        layer.alpha = imageryOpacity
        imageryLayerRef.current = layer
        if (mapMode === 'hybrid') {
          const labels = await Cesium.ArcGisMapServerImageryProvider.fromUrl(
            'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer',
            { enablePickFeatures: false },
          )
          if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
          viewer.imageryLayers.addImageryProvider(labels)
        }
        imageryLoaded = true

        if (buildingsEffective) {
          if (!ION_ENABLED) throw new Error('3D buildings need a Cesium ion token.')
          // Reuse the tileset already on the globe; an imagery-mode change must
          // not stack a second OSM Buildings tileset on top of the first.
          if (!buildingsRef.current || buildingsRef.current.isDestroyed()) {
            const tileset = await Cesium.createOsmBuildingsAsync()
            if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
            tileset.show = !view2DRef.current
            viewer.scene.primitives.add(tileset)
            buildingsRef.current = tileset
          }
        } else if (buildingsRef.current) {
          if (!viewer.isDestroyed()) viewer.scene.primitives.remove(buildingsRef.current)
          buildingsRef.current = null
        }

        if (mapMode === 'photoreal') {
          if (!ION_ENABLED) throw new Error('Photorealistic 3D needs a Cesium ion token.')
          // The ion path of the factory is used (no Google Maps API key), so the
          // streamed mesh is credited through the ion asset's attributions.
          // Reuse the mesh already on the globe: a re-run of this effect must not
          // stack a second photorealistic tileset (each holds hundreds of MB).
          if (!photorealRef.current || photorealRef.current.isDestroyed()) {
            const tileset = await Cesium.createGooglePhotorealistic3DTileset(undefined, {
              // SSE 8 instead of the default 16: city facades render sharp instead
              // of smeared (verified in Melbourne; ~730 MB, within the cache below).
              maximumScreenSpaceError: 8,
              cacheBytes: 512 * 1024 * 1024,
              maximumCacheOverflowBytes: 256 * 1024 * 1024,
            })
            if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
            tileset.show = !view2DRef.current
            viewer.scene.primitives.add(tileset)
            photorealRef.current = tileset
          }
        } else if (photorealRef.current) {
          if (!viewer.isDestroyed()) viewer.scene.primitives.remove(photorealRef.current)
          photorealRef.current = null
        }

        if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
        if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = mapMode !== 'night'
        viewer.scene.globe.showGroundAtmosphere = true
        viewer.scene.requestRender()
      } catch (error) {
        if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
        setModeNote(`Provider unavailable: ${describeError(error)}`)
        if (imageryLoaded) return
        try {
          const fallback = await imageryProviderFor('imagery')
          if (cancelled || sequence !== modeSequenceRef.current || viewer.isDestroyed()) return
          viewer.imageryLayers.removeAll()
          imageryLayerRef.current = viewer.imageryLayers.addImageryProvider(fallback)
        } catch {
          /* keep whatever imagery is already loaded */
        }
      } finally {
        if (!cancelled && sequence === modeSequenceRef.current) setModeBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // imageryOpacity and terrainExaggeration are applied by their own effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, mapMode, buildingsEffective])

  // Terrain provider is managed separately from imagery so the terrain toggle
  // can drape World Terrain over any raster mode. OSM Buildings sit at ellipsoid
  // Cesium OSM Buildings are aligned to Cesium World Terrain, so World Terrain is
  // always loaded under them (on a flat ellipsoid they float or sink by the local
  // ground height: about +160 m in Delhi, -64 m in Mumbai). The photorealistic
  // mesh carries its own terrain geometry.
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    const sequence = terrainSequenceRef.current + 1
    terrainSequenceRef.current = sequence
    let cancelled = false
    const wantTerrain =
      mapMode !== 'photoreal' && (mapMode === 'terrain' || terrainOn || buildingsEffective)
    void (async () => {
      if (!wantTerrain) {
        if (cancelled || sequence !== terrainSequenceRef.current || viewer.isDestroyed()) return
        viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        viewer.scene.verticalExaggeration = 1
        setTerrainLive(false)
        return
      }
      if (!(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider)) {
        // World Terrain is already loaded: keep it (and its tile cache) instead of
        // re-creating the provider on every map-style change.
        viewer.scene.verticalExaggeration = mapMode === 'terrain' && !buildingsEffective ? terrainExaggeration : 1
        setTerrainLive(true)
        return
      }
      if (!ION_ENABLED) {
        if (cancelled || sequence !== terrainSequenceRef.current || viewer.isDestroyed()) return
        setModeNote('3D terrain needs a Cesium ion token.')
        viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        viewer.scene.verticalExaggeration = 1
        setTerrainLive(false)
        return
      }
      try {
        const terrain = await Cesium.createWorldTerrainAsync()
        if (cancelled || sequence !== terrainSequenceRef.current || viewer.isDestroyed()) return
        viewer.terrainProvider = terrain
        viewer.scene.verticalExaggeration = mapMode === 'terrain' && !buildingsEffective ? terrainExaggeration : 1
        setTerrainLive(true)
      } catch (error) {
        if (cancelled || sequence !== terrainSequenceRef.current || viewer.isDestroyed()) return
        setModeNote(`Terrain unavailable: ${describeError(error)}`)
        viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        viewer.scene.verticalExaggeration = 1
        setTerrainLive(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // terrainExaggeration is re-applied by its own effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, mapMode, terrainOn, buildingsEffective])

  // Relief shading for real terrain. A light that follows the camera (falling
  // from the upper-left of the screen, the cartographic hillshade convention)
  // shades slopes the same way at any clock time, so India never goes dark.
  // Only while World Terrain is loaded; otherwise the default sun light returns.
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    const shade = mapMode !== 'photoreal' && (mapMode === 'terrain' || terrainOn || buildingsEffective)
    const globe = viewer.scene.globe
    if (!shade) {
      globe.enableLighting = false
      viewer.scene.light = new Cesium.SunLight()
      viewer.scene.requestRender()
      return
    }
    const light = new Cesium.DirectionalLight({ direction: new Cesium.Cartesian3(0, 0, -1), intensity: 2.2 })
    viewer.scene.light = light
    globe.enableLighting = true
    globe.dynamicAtmosphereLighting = false
    const d = new Cesium.Cartesian3()
    const r = new Cesium.Cartesian3()
    const u = new Cesium.Cartesian3()
    const remove = viewer.scene.preRender.addEventListener(() => {
      if (viewer.isDestroyed()) return
      const camera = viewer.camera
      Cesium.Cartesian3.multiplyByScalar(camera.directionWC, 0.55, d)
      Cesium.Cartesian3.multiplyByScalar(camera.rightWC, 0.55, r)
      Cesium.Cartesian3.multiplyByScalar(camera.upWC, -0.65, u)
      Cesium.Cartesian3.add(d, r, d)
      Cesium.Cartesian3.add(d, u, d)
      Cesium.Cartesian3.normalize(d, light.direction)
    })
    viewer.scene.requestRender()
    return () => {
      remove()
      if (viewer.isDestroyed()) return
      globe.enableLighting = false
      viewer.scene.light = new Cesium.SunLight()
    }
  }, [viewer, mapMode, terrainOn, buildingsEffective])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    // Smooth morph between 3D globe and 2D map.
    const tiles = [buildingsRef.current, photorealRef.current].filter(
      (t): t is Cesium.Cesium3DTileset => Boolean(t) && !(t as Cesium.Cesium3DTileset).isDestroyed(),
    )
    // Cesium resets the camera after a morph: return to the point at the centre of the screen.
    const hit = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(viewer.canvas.clientWidth / 2, viewer.canvas.clientHeight / 2))
    const target = hit ? Cesium.Cartographic.fromCartesian(hit) : null
    const height = Math.min(8_000_000, Math.max(30_000, viewer.camera.positionCartographic.height * 3))
    let remove: (() => void) | null = viewer.scene.morphComplete.addEventListener(() => {
      remove?.()
      remove = null
      if (viewer.isDestroyed()) return
      if (!view2D) {
        view2DRef.current = false
        for (const t of [buildingsRef.current, photorealRef.current]) if (t && !t.isDestroyed()) t.show = true
      }
      if (target) viewer.camera.setView({ destination: Cesium.Cartesian3.fromRadians(target.longitude, target.latitude, height) })
    })
    if (view2D) {
      view2DRef.current = true
      for (const t of tiles) t.show = false
      viewer.scene.morphTo2D(1.0)
    } else {
      viewer.scene.morphTo3D(1.0)
    }
    return () => {
      remove?.()
    }
  }, [viewer, view2D])

  // Cesium halts its render loop after any render exception (frozen globe). Hide the optional 3D Tiles and
  // restart rendering, at most three times, and tell the user.
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    let recoveries = 0
    const remove = viewer.scene.renderError.addEventListener((_scene: Cesium.Scene, error: unknown) => {
      if (viewer.isDestroyed()) return
      recoveries += 1
      for (const t of [buildingsRef.current, photorealRef.current]) if (t && !t.isDestroyed()) t.show = false
      const msg = String((error as Error)?.message ?? error).slice(0, 90)
      if (recoveries <= 3) {
        setModeNote(`Rendering error recovered (${msg}); 3D buildings/tiles hidden for this view.`)
        viewer.useDefaultRenderLoop = true
      } else {
        setModeNote(`Rendering stopped after repeated errors (${msg}). Reload the page to recover.`)
      }
    })
    return () => remove()
  }, [viewer])

  useEffect(() => {
    if (imageryLayerRef.current) imageryLayerRef.current.alpha = imageryOpacity
  }, [imageryOpacity])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed() || mapMode !== 'terrain' || buildingsEffective) return
    if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) return
    viewer.scene.verticalExaggeration = terrainExaggeration
  }, [viewer, terrainExaggeration, mapMode, buildingsEffective])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    const idle = idleRef.current
    const canvas = viewer.scene.canvas
    // Pause only on real pointer input. Cesium fires camera move events for
    // programmatic rotateRight/flyTo too, which previously paused the idle spin
    // it was trying to produce.
    const bump = () => {
      idle.paused = true
      window.clearTimeout(idle.timer)
      idle.timer = window.setTimeout(() => {
        idle.paused = false
      }, 2500)
    }
    canvas.addEventListener('pointerdown', bump)
    canvas.addEventListener('wheel', bump, { passive: true })
    return () => {
      window.clearTimeout(idle.timer)
      canvas.removeEventListener('pointerdown', bump)
      canvas.removeEventListener('wheel', bump)
    }
  }, [viewer])

  useEffect(() => {
    if (!viewer || !autoRotate) return
    const remove = viewer.scene.preRender.addEventListener(() => {
      if (drawModeRef.current || idleRef.current.paused || viewer.isDestroyed()) return
      if (viewer.scene.mode !== Cesium.SceneMode.SCENE3D) return
      // Spin only the global/continental view. At state or city altitude the
      // same angular step would slide the camera across kilometres per second
      // and make buildings or findings impossible to inspect.
      if (viewer.camera.positionCartographic.height < 1_500_000) return
      viewer.camera.rotateRight(0.00022)
    })
    return () => {
      remove()
    }
  }, [viewer, autoRotate])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    // Decorative satellite on a fixed inclined orbit, shown only when zoomed out.
    const radiusMeters = (6371.0088 + 1400) * 1000
    const inclination = Cesium.Math.toRadians(52)
    const speed = 0.00042
    const positionAt = (angle: number) => {
      const x = Math.cos(angle) * radiusMeters
      const z = Math.sin(angle) * radiusMeters
      return new Cesium.Cartesian3(x, -z * Math.sin(inclination), z * Math.cos(inclination))
    }
    const pathPositions: Cesium.Cartesian3[] = []
    for (let index = 0; index <= 160; index += 1) {
      pathPositions.push(positionAt((index / 160) * Math.PI * 2))
    }
    const tint = Cesium.Color.fromCssColorString('#67e8f9')
    const farOnly = new Cesium.CallbackProperty(() => {
      if (viewer.isDestroyed()) return false
      // The decorative orbit is defined in 3D world space; hide it in 2D.
      if (viewer.scene.mode !== Cesium.SceneMode.SCENE3D) return false
      return viewer.camera.positionCartographic.height > 2_600_000
    }, false)
    const path = viewer.entities.add({
      polyline: {
        positions: pathPositions,
        width: 1.1,
        material: tint.withAlpha(0.26),
        arcType: Cesium.ArcType.NONE,
      },
    })
    path.polyline!.show = farOnly
    const satellite = viewer.entities.add({
      position: new Cesium.CallbackPositionProperty(() => positionAt(performance.now() * speed), false),
      point: {
        pixelSize: 5,
        color: tint,
        outlineColor: Cesium.Color.fromCssColorString('#ffffff'),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(2_600_000, 60_000_000),
      },
    })
    return () => {
      if (viewer.isDestroyed()) return
      viewer.entities.remove(path)
      viewer.entities.remove(satellite)
    }
  }, [viewer])

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  useEffect(() => {
    if (!viewer || !geo) return
    let cancelled = false
    let source: Cesium.GeoJsonDataSource | undefined
    void (async () => {
      try {
        source = await Cesium.GeoJsonDataSource.load(geo, {
          stroke: Cesium.Color.fromCssColorString('#7fae94'),
          fill: Cesium.Color.fromCssColorString('#3e7a5f').withAlpha(0.12),
          strokeWidth: 1.1,
        })
        if (cancelled || viewer.isDestroyed()) return
        await viewer.dataSources.add(source)
      } catch {
        /* the layer simply stays absent; no synthetic boundary is drawn */
      }
    })()
    return () => {
      cancelled = true
      if (source && !viewer.isDestroyed()) viewer.dataSources.remove(source, true)
    }
  }, [viewer, geo])

  useEffect(() => {
    if (!viewer) return
    const collections: Cesium.PointPrimitiveCollection[] = []
    const entities: Cesium.Entity[] = []
    // Raw observation layers are neutral context, never anomaly classifications.
    // Severity-coloured markers come only from `findings` below.
    const polylines: Cesium.PolylineCollection[] = []
    for (const spec of layers) {
      if (spec.code === 'wind_fields') {
        // Model 10 m wind: one arrow per grid point, pointing downwind, length and colour scaled by speed.
        const step = Number((spec.features.metadata as unknown as { grid_step_deg?: number }).grid_step_deg) || 0.5
        const lines = new Cesium.PolylineCollection()
        for (const feature of spec.features.features) {
          const position = featurePosition(feature)
          const props = feature.properties as Record<string, unknown>
          const speed = Number(props.speed_ms)
          const from = Number(props.direction_from_deg)
          if (!position || !Number.isFinite(speed) || !Number.isFinite(from)) continue
          const to = ((from + 180) % 360) * (Math.PI / 180)
          const len = step * 0.85 * Math.min(1, 0.25 + speed / 10)
          const dLat = len * Math.cos(to)
          const dLon = (len * Math.sin(to)) / Math.max(0.2, Math.cos((position.lat * Math.PI) / 180))
          const t = Math.min(1, speed / 12)
          const color = Cesium.Color.fromCssColorString(rampAt('wind', t))
          lines.add({
            positions: Cesium.Cartesian3.fromDegreesArrayHeights([position.lon, position.lat, 1500, position.lon + dLon, position.lat + dLat, 1500]),
            width: 7,
            material: Cesium.Material.fromType('PolylineArrow', { color: color.withAlpha(0.9) }),
            id: { ...props, kind: 'wind_vector', lat: position.lat, lon: position.lon },
          })
        }
        if (lines.length) {
          viewer.scene.primitives.add(lines)
          polylines.push(lines)
        }
        continue
      }
      const pointFeatures = spec.features.features.filter((feature) => featurePosition(feature))
      const color = Cesium.Color.fromCssColorString(spec.color)
      const isReference = spec.code === 'tropomi_reference_plumes'
      const baseSize = isReference ? 9 : spec.code === 'nasa_emit_plumes' ? 8 : spec.code === 'carbon_mapper_plumes' ? 7 : 6
      if (pointFeatures.length) {
        const collection = new Cesium.PointPrimitiveCollection()
        for (const feature of pointFeatures) {
          const position = featurePosition(feature)
          if (!position) continue
          const props: Record<string, unknown> = {
            ...(feature.properties as Record<string, unknown>),
            lat: position.lat,
            lon: position.lon,
            reading_kind: isReference ? 'reference_detection' : 'observation',
          }
          // Pollutant cells carry their own ramp position (p2–p98 of the returned month) — colour by value, not by layer.
          const rampT = props.kind === 'pollutant_cell' ? Number(props.ramp_t) : NaN
          collection.add({
            position: Cesium.Cartesian3.fromDegrees(position.lon, position.lat, 40),
            pixelSize: Number.isFinite(rampT) ? 7 : baseSize,
            color: Number.isFinite(rampT) ? Cesium.Color.fromCssColorString(rampAt(String(props.ramp ?? 'no2'), rampT)).withAlpha(0.85) : color.withAlpha(isReference ? 0.9 : 0.55),
            outlineColor: Cesium.Color.fromCssColorString(isReference ? '#0f172a' : '#04110a').withAlpha(isReference ? 0.95 : 0.75),
            outlineWidth: isReference ? 2 : 1,
            id: props,
          })
        }
        if (collection.length) {
          viewer.scene.primitives.add(collection)
          collections.push(collection)
        }
      }
      for (const feature of spec.features.features) {
        if (feature.geometry?.type !== 'Polygon' && feature.geometry?.type !== 'MultiPolygon') continue
        const props = feature.properties as Record<string, unknown>
        for (const ring of geometryRings(feature.geometry)) {
          if (ring.length < 3) continue
          const entity: PickedEntity = viewer.entities.add({
            polygon: {
              hierarchy: toPolygonHierarchy(ring),
              height: 0,
              material: color.withAlpha(0.3),
              outline: true,
              outlineColor: color.withAlpha(0.92),
              outlineWidth: 1.2,
            },
          })
          entity.gaspProperties = props
          entities.push(entity)
        }
      }
    }
    return () => {
      if (viewer.isDestroyed()) return
      for (const collection of collections) viewer.scene.primitives.remove(collection)
      for (const lines of polylines) viewer.scene.primitives.remove(lines)
      for (const entity of entities) viewer.entities.remove(entity)
    }
  }, [viewer, layers])

  // Genuine raster datasets (land cover, land-surface temperature) above the basemap; re-added after a map-style change.
  const rasterKey = rasters.map((r) => `${r.code}|${r.url}|${r.alpha}`).join(',')
  useEffect(() => {
    if (!viewer || viewer.isDestroyed() || modeBusy || !rasters.length) return
    const added: Cesium.ImageryLayer[] = []
    for (const r of rasters) {
      const layer = viewer.imageryLayers.addImageryProvider(
        new Cesium.UrlTemplateImageryProvider({ url: r.url, maximumLevel: 13, credit: new Cesium.Credit(r.code === 'land_cover' ? 'ESA WorldCover 2021 (CC BY 4.0)' : 'USGS Landsat 8/9 C2 L2', false) }),
      )
      layer.alpha = r.alpha
      added.push(layer)
    }
    ;(window as unknown as { __gaspRasters?: number }).__gaspRasters = added.length
    return () => {
      if (viewer.isDestroyed()) return
      for (const layer of added) viewer.imageryLayers.remove(layer, true)
      ;(window as unknown as { __gaspRasters?: number }).__gaspRasters = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, rasterKey, mapMode, modeBusy])

  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    const valid = findings.filter(
      (finding) => Number.isFinite(finding.lat) && Number.isFinite(finding.lon),
    )
    if (!valid.length) return
    const detail = new Cesium.PointPrimitiveCollection()
    const clusters = new Cesium.PointPrimitiveCollection()

    // Grid aggregation at distant zoom levels. Clusters are derived from the same
    // verified findings, never from sampled or synthetic points.
    const groups = new Map<
      string,
      { lat: number; lon: number; count: number; severity: string }
    >()
    for (const finding of valid) {
      const key = `${Math.floor(finding.lon / 2.5)}:${Math.floor(finding.lat / 2.5)}`
      const group = groups.get(key)
      if (!group) {
        groups.set(key, { lat: finding.lat, lon: finding.lon, count: 1, severity: finding.severity })
      } else {
        group.lat += finding.lat
        group.lon += finding.lon
        group.count += 1
        if (severityRank(finding.severity) > severityRank(group.severity)) group.severity = finding.severity
      }
    }
    for (const group of groups.values()) {
      const color = severityColor(group.severity)
      clusters.add({
        position: Cesium.Cartesian3.fromDegrees(group.lon / group.count, group.lat / group.count, 500),
        pixelSize: 11 + Math.min(16, Math.log2(group.count + 1) * 4),
        color: color.withAlpha(0.9),
        outlineColor: color.withAlpha(0.28),
        outlineWidth: 3,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(3_200_000, 80_000_000),
        id: {
          kind: 'cluster',
          count: group.count,
          severity: group.severity,
          lat: group.lat / group.count,
          lon: group.lon / group.count,
        },
      })
    }

    // Markers are lifted to the sampled ground height once World Terrain is live,
    // so they sit on hills instead of inside them (fixed 70/90 m otherwise).
    const placed: { point: Cesium.PointPrimitive; lon: number; lat: number; lift: number }[] = []
    for (const finding of valid) {
      const color = severityColor(finding.severity)
      const properties: Record<string, unknown> = {
        ...finding.properties,
        kind: 'finding',
        finding_ref: finding.findingRef,
        investigation_id: finding.investigationId,
        lat: finding.lat,
        lon: finding.lon,
        value: finding.value,
        baseline_value: finding.baseline,
        unit: finding.unit,
        observed_at: finding.observedAt,
        risk_level: finding.severity,
        gas_name: finding.gasName,
        model_score: finding.score,
        location_label: finding.label,
      }
      if (severityRank(finding.severity) >= 3) {
        const halo = detail.add({
          position: Cesium.Cartesian3.fromDegrees(finding.lon, finding.lat, 70),
          pixelSize: 26 + severityWeight(finding.severity) * 14,
          color: color.withAlpha(0.14),
          outlineColor: color.withAlpha(0.05),
          outlineWidth: 1,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 3_200_000),
          id: properties,
        })
        placed.push({ point: halo, lon: finding.lon, lat: finding.lat, lift: 70 })
      }
      const marker = detail.add({
        position: Cesium.Cartesian3.fromDegrees(finding.lon, finding.lat, 90),
        pixelSize: 10 + severityWeight(finding.severity) * 7,
        color: color.withAlpha(0.96),
        outlineColor: color.withAlpha(0.4),
        outlineWidth: 3,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 3_200_000),
        id: properties,
      })
      placed.push({ point: marker, lon: finding.lon, lat: finding.lat, lift: 90 })
    }

    viewer.scene.primitives.add(clusters)
    viewer.scene.primitives.add(detail)
    let cancelled = false
    if (terrainLive && !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider)) {
      const cartographics = placed.map((item) => Cesium.Cartographic.fromDegrees(item.lon, item.lat))
      Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, cartographics)
        .then((sampled) => {
          if (cancelled || viewer.isDestroyed()) return
          sampled.forEach((cartographic, index) => {
            const ground = Number.isFinite(cartographic.height) ? cartographic.height : 0
            const item = placed[index]
            item.point.position = Cesium.Cartesian3.fromDegrees(item.lon, item.lat, ground + item.lift)
          })
          viewer.scene.requestRender()
        })
        .catch(() => {
          /* keep the fixed heights if terrain sampling fails */
        })
    }
    return () => {
      cancelled = true
      if (viewer.isDestroyed()) return
      viewer.scene.primitives.remove(clusters)
      viewer.scene.primitives.remove(detail)
    }
  }, [viewer, findings, terrainLive])

  // Ground-anchored illustrative plume for the selected anomaly, on this same globe.
  // Shared with the live view: the origin is the terrain height sampled at the
  // coordinate, and the camera flies down to ground level. Archive findings
  // carry no wind record, so dispersion is radial and labelled illustrative.
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return
    if (!plume || !Number.isFinite(plume.lat) || !Number.isFinite(plume.lon)) return
    idleRef.current.paused = true
    const handle = mountGroundPlume(viewer, {
      lat: plume.lat,
      lon: plume.lon,
      severity: normaliseSeverity(plume.severity),
      intensity: 0.6,
      wind: null,
      originLabel: `ILLUSTRATIVE ORIGIN · ${plume.label} · HISTORICAL`,
    })
    let cancelled = false
    handle.ready.then((info) => {
      if (cancelled || viewer.isDestroyed()) return
      ;(window as unknown as { __gaspPlume?: unknown }).__gaspPlume = { ...info, systems: handle.particleSystems().length }
      flyToGround(viewer, plume.lat, plume.lon, info.height, null)
    })
    return () => {
      cancelled = true
      handle.dispose()
      ;(window as unknown as { __gaspPlume?: unknown }).__gaspPlume = null
    }
  }, [viewer, plume])

  useEffect(() => {
    if (!viewer) return
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      if (drawModeRef.current || toolRef.current !== 'select') return
      if (!canPick(viewer)) return
      const pickedObjects = viewer.scene.drillPick(movement.position, 8)
      for (const picked of pickedObjects) {
        const id = picked?.id as PickedEntity | Record<string, unknown> | undefined
        if (!id || typeof id !== 'object') continue
        const record = id as Record<string, unknown>
        if (record.kind === 'cluster') {
          const lat = Number(record.lat)
          const lon = Number(record.lon)
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            viewer.camera.flyTo({
              destination: Cesium.Cartesian3.fromDegrees(lon, lat, 900_000),
              duration: 1.2,
            })
          }
          return
        }
        if (record.kind === 'finding') {
          const lat = Number(record.lat)
          const lon = Number(record.lon)
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            viewer.camera.flyTo({
              destination: Cesium.Cartesian3.fromDegrees(lon, lat, 120_000),
              duration: 1.1,
            })
          }
          onPickRef.current(record)
          return
        }
        const props = (id as PickedEntity).gaspProperties
        if (props) {
          onPickRef.current(props)
          return
        }
        if ('layer' in record) {
          onPickRef.current(record)
          return
        }
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
    return () => handler.destroy()
  }, [viewer])

  useEffect(() => {
    if (!viewer || !drawMode) return
    const canvas = viewer.scene.canvas
    const handler = new Cesium.ScreenSpaceEventHandler(canvas)
    const points: Cesium.Cartesian3[] = []
    let cursor: Cesium.Cartesian3 | null = null
    let preview: Cesium.Entity | undefined

    const startPreview = () => {
      preview = viewer.entities.add({
        polyline: {
          positions: new Cesium.CallbackProperty(() => {
            const shape = samplePolygonPreview(drawMode, points, cursor)
            return shape ? [...shape, shape[0]] : []
          }, false),
          width: 2.5,
          material: Cesium.Color.fromCssColorString('#fbbf24'),
          clampToGround: true,
        },
        polygon: {
          hierarchy: new Cesium.CallbackProperty(() => {
            const shape = samplePolygonPreview(drawMode, points, cursor)
            return shape && shape.length >= 3 ? new Cesium.PolygonHierarchy(shape) : undefined
          }, false),
          material: Cesium.Color.fromCssColorString('#fbbf24').withAlpha(0.18),
        },
      })
    }

    const pickPosition = (position: Cesium.Cartesian2): Cesium.Cartesian3 | null => {
      if (!canPick(viewer)) return null
      const onEllipsoid = viewer.camera.pickEllipsoid(position, viewer.scene.globe.ellipsoid)
      if (onEllipsoid) return onEllipsoid
      const ray = viewer.camera.getPickRay(position)
      if (!ray) return null
      return viewer.scene.globe.pick(ray, viewer.scene) ?? null
    }

    const finish = () => {
      const geojson = buildDrawnGeometry(drawMode, points)
      if (geojson && preview) viewer.entities.remove(preview)
      if (!geojson) {
        if (preview) viewer.entities.remove(preview)
        onDrawCancelRef.current()
        return
      }
      handler.destroy()
      onDrawRef.current(geojson, drawMode)
    }

    startPreview()

    handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const position = pickPosition(click.position)
      if (!position) return
      if (drawMode === 'polygon') {
        points.push(position)
      } else if (points.length === 0) {
        points.push(position)
      } else {
        points.push(position)
        finish()
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
      cursor = pickPosition(movement.endPosition)
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)

    handler.setInputAction(() => {
      if (drawMode === 'polygon' && points.length >= 3) {
        finish()
        return
      }
      if (preview) viewer.entities.remove(preview)
      handler.destroy()
      onDrawCancelRef.current()
    }, Cesium.ScreenSpaceEventType.RIGHT_CLICK)

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (preview) viewer.entities.remove(preview)
      handler.destroy()
      onDrawCancelRef.current()
    }
    window.addEventListener('keydown', onKey)

    return () => {
      window.removeEventListener('keydown', onKey)
      if (!handler.isDestroyed()) handler.destroy()
      if (preview && !viewer.isDestroyed()) viewer.entities.remove(preview)
    }
  }, [viewer, drawMode])

  useEffect(() => {
    if (!viewer || tool === 'select') return
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
    const live: Cesium.Entity[] = []
    const points: Cesium.Cartesian3[] = []
    let cursor: Cesium.Cartesian3 | null = null
    let preview: Cesium.Entity | undefined
    let onKey: ((event: KeyboardEvent) => void) | null = null
    let lastMove = 0

    const pickPosition = (position: Cesium.Cartesian2): Cesium.Cartesian3 | null => {
      if (!canPick(viewer)) return null
      const onEllipsoid = viewer.camera.pickEllipsoid(position, viewer.scene.globe.ellipsoid)
      if (onEllipsoid) return onEllipsoid
      const ray = viewer.camera.getPickRay(position)
      if (!ray) return null
      return viewer.scene.globe.pick(ray, viewer.scene) ?? null
    }

    const addVertex = (position: Cesium.Cartesian3) => {
      live.push(
        viewer.entities.add({
          position,
          point: {
            pixelSize: 7,
            color: Cesium.Color.fromCssColorString('#fbbf24'),
            outlineColor: Cesium.Color.fromCssColorString('#ffffff'),
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        }),
      )
    }

    const removePreview = () => {
      if (!preview) return
      if (!viewer.isDestroyed()) viewer.entities.remove(preview)
      preview = undefined
    }

    const deleteLive = () => {
      for (const entity of live.splice(0)) {
        if (!viewer.isDestroyed()) viewer.entities.remove(entity)
      }
      points.length = 0
    }

    if (tool === 'distance') {
      handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const position = pickPosition(click.position)
        if (!position) return
        if (points.length === 0) {
          clearMeasurementGraphics()
          setMeasurement(null)
          points.push(position)
          addVertex(position)
          return
        }
        points.push(position)
        addVertex(position)
        const first = Cesium.Cartographic.fromCartesian(points[0])
        const second = Cesium.Cartographic.fromCartesian(points[1])
        const meters = new Cesium.EllipsoidGeodesic(first, second).surfaceDistance
        const line = viewer.entities.add({
          polyline: {
            positions: sampleGeodesicPositions(points[0], points[1]),
            width: 2.2,
            material: Cesium.Color.fromCssColorString('#fbbf24'),
            clampToGround: true,
          },
        })
        measureEntitiesRef.current.push(...live.splice(0), line)
        setMeasurement({
          kind: 'distance',
          meters,
          from: cartographicToLatLon(first),
          to: cartographicToLatLon(second),
        })
        points.length = 0
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return
        deleteLive()
      }
      window.addEventListener('keydown', onKey)
    }

    if (tool === 'area') {
      preview = viewer.entities.add({
        polyline: {
          positions: new Cesium.CallbackProperty(() => {
            if (points.length < 2) return []
            return cursor ? [...points, cursor] : points
          }, false),
          width: 2,
          material: Cesium.Color.fromCssColorString('#fbbf24'),
          clampToGround: true,
        },
      })
      handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const position = pickPosition(click.position)
        if (!position) return
        points.push(position)
        addVertex(position)
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
        cursor = pickPosition(movement.endPosition)
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)
      const finish = () => {
        if (points.length < 3) {
          deleteLive()
          return
        }
        const squareKm = geodesicAreaSquareKm(points)
        const polygon = viewer.entities.add({
          polygon: {
            hierarchy: new Cesium.PolygonHierarchy(points),
            height: 0,
            material: Cesium.Color.fromCssColorString('#fbbf24').withAlpha(0.16),
          },
        })
        const boundary: Cesium.Cartesian3[] = []
        for (let index = 0; index < points.length; index += 1) {
          boundary.push(...sampleGeodesicPositions(points[index], points[(index + 1) % points.length], 24))
        }
        const outline = viewer.entities.add({
          polyline: {
            positions: boundary,
            width: 2.2,
            material: Cesium.Color.fromCssColorString('#fbbf24'),
            clampToGround: true,
          },
        })
        measureEntitiesRef.current.push(...live.splice(0), polygon, outline)
        setMeasurement({ kind: 'area', squareKm, vertices: points.length })
        points.length = 0
        cursor = null
      }
      handler.setInputAction(finish, Cesium.ScreenSpaceEventType.RIGHT_CLICK)
      onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return
        deleteLive()
      }
      window.addEventListener('keydown', onKey)
    }

    if (tool === 'coords') {
      handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const position = pickPosition(click.position)
        if (!position) return
        pinCoordinate(cartographicToLatLon(Cesium.Cartographic.fromCartesian(position)))
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
        const now = performance.now()
        if (now - lastMove < 60) return
        lastMove = now
        const position = pickPosition(movement.endPosition)
        setCursorCoord(position ? cartographicToLatLon(Cesium.Cartographic.fromCartesian(position)) : null)
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)
    }

    return () => {
      if (onKey) window.removeEventListener('keydown', onKey)
      if (!handler.isDestroyed()) handler.destroy()
      for (const entity of live.splice(0)) {
        if (!viewer.isDestroyed()) viewer.entities.remove(entity)
      }
      removePreview()
    }
  }, [clearMeasurementGraphics, pinCoordinate, tool, viewer])

  useEffect(() => {
    if (!viewer || !aoi) return
    const entities: Cesium.Entity[] = []
    for (const ring of geometryRings(aoi.geojson)) {
      if (ring.length < 3) continue
      entities.push(viewer.entities.add({
        polygon: {
          hierarchy: toPolygonHierarchy(ring),
          height: 0,
          material: Cesium.Color.fromCssColorString('#fbbf24').withAlpha(0.14),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString('#fbbf24'),
          outlineWidth: 2,
        },
      }))
    }
    return () => {
      if (viewer.isDestroyed()) return
      for (const entity of entities) viewer.entities.remove(entity)
    }
  }, [viewer, aoi])

  useEffect(() => {
    if (!viewer || !focusBounds) return
    const [west, south, east, north] = focusBounds
    viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(west, south, east, north),
      duration: 1.1,
    })
    // flyNonce lets the user re-centre the same AOI
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, focusBounds, flyNonce])

  const zoomBy = (direction: 1 | -1) => {
    if (!viewer || viewer.isDestroyed()) return
    const height = viewer.camera.positionCartographic.height
    const amount = Math.min(12_000_000, Math.max(25, height * 0.38))
    if (direction > 0) viewer.camera.zoomIn(amount)
    else viewer.camera.zoomOut(amount)
  }

  const goHome = () => {
    if (!viewer || viewer.isDestroyed()) return
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(GLOBAL_VIEW.lon, GLOBAL_VIEW.lat, GLOBAL_VIEW.height),
      duration: 1.4,
    })
  }

  const [expanded, setExpanded] = useState(false)
  const toggleFullscreen = async () => {
    if (expanded) {
      setExpanded(false)
      return
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (document.fullscreenEnabled && containerRef.current) {
        // some embedded browsers neither grant nor reject the request: fall back if it has not taken effect
        await Promise.race([containerRef.current.requestFullscreen(), new Promise((r) => setTimeout(r, 1000))])
        if (!document.fullscreenElement) setExpanded(true)
      } else setExpanded(true)
    } catch {
      // The Fullscreen API can be refused (embedded browsers, iframes): expand within the window instead.
      setExpanded(true)
    }
  }
  useEffect(() => {
    if (!expanded) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpanded(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded])

  return (
    <div ref={containerRef} className={`${expanded ? 'fixed inset-0 z-[80]' : 'relative h-full w-full'} min-w-0 overflow-hidden bg-white`} data-expanded={expanded || undefined}>
      <div className={`absolute inset-0 ${hostReady ? '' : 'pointer-events-none'}`} aria-hidden={!hostReady}>
        <ErrorBoundary label="Globe">
          <Viewer
            ref={attachViewer}
            className="h-full w-full"
            style={{ width: '100%', height: '100%' }}
            baseLayer={false}
            terrainProvider={new Cesium.EllipsoidTerrainProvider()}
            animation={false}
            timeline={false}
            geocoder={false}
            homeButton={false}
            sceneModePicker={false}
            baseLayerPicker={false}
            navigationHelpButton={false}
            fullscreenButton={false}
            infoBox={false}
            selectionIndicator={false}
            showRenderLoopErrors={false}
          />
        </ErrorBoundary>
      </div>
      <div className="absolute left-[var(--map-left,12px)] top-[calc(var(--map-top,12px)+0px)] z-20 overflow-hidden rounded-xl border border-white/80 bg-white/85 shadow-glass backdrop-blur-xl transition-[left] duration-200">
        <ToolButton
          label="Select and inspect features"
          active={tool === 'select'}
          onClick={() => setTool('select')}
          disabled={!viewer}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <path d="m5 3 14 8.5-6.2 1.4L10 20 5 3Z" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </ToolButton>
        <ToolButton
          label="Measure geodesic distance"
          active={tool === 'distance'}
          onClick={() => {
            clearMeasurementGraphics()
            setMeasurement(null)
            setTool('distance')
          }}
          disabled={!viewer}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <path d="M4 17 17 4l3 3L7 20l-3-3Z" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M8 14h3M11 11h2M14 8h3" strokeLinecap="round" />
          </svg>
        </ToolButton>
        <ToolButton
          label="Measure geodesic area"
          active={tool === 'area'}
          onClick={() => {
            clearMeasurementGraphics()
            setMeasurement(null)
            setTool('area')
          }}
          disabled={!viewer}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <path d="m12 3 8 6-3 10H7L4 9l8-6Z" strokeLinecap="round" strokeLinejoin="round" />
            <path d="m12 8 3 3-2 4-3-1 2-6Z" opacity="0.55" />
          </svg>
        </ToolButton>
        <ToolButton
          label="Coordinate inspector"
          active={tool === 'coords'}
          onClick={() => setTool((current) => (current === 'coords' ? 'select' : 'coords'))}
          disabled={!viewer}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" strokeLinecap="round" />
          </svg>
        </ToolButton>
        <ToolButton label="Clear measurements and selection" onClick={clearTemporary}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <path d="m4 16 9-10 6 5-8 9H5l-1-4Z" strokeLinecap="round" strokeLinejoin="round" />
            <path d="m10 14 5-5" strokeLinecap="round" />
          </svg>
        </ToolButton>
      </div>

      {tool === 'distance' && (
        <div className="pointer-events-none absolute left-1/2 top-[calc(var(--map-top,12px)+56px)] z-10 -translate-x-1/2 rounded-full border border-amber-200 bg-white/85 px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-amber-700 backdrop-blur-xl">
          Click two points · geodesic distance
        </div>
      )}
      {tool === 'area' && (
        <div className="pointer-events-none absolute left-1/2 top-[calc(var(--map-top,12px)+56px)] z-10 -translate-x-1/2 rounded-full border border-amber-200 bg-white/85 px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-amber-700 backdrop-blur-xl">
          Click vertices · right-click to finish · Esc cancels
        </div>
      )}

      {measurement && (tool === 'distance' || tool === 'area') && (
        <div
          aria-live="polite"
          className="absolute bottom-[var(--map-bottom,48px)] left-[var(--map-left,12px)] z-20 w-[250px] rounded-lg border border-amber-200 bg-white/85 p-2.5 shadow-float backdrop-blur-xl"
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-amber-700">
              {measurement.kind === 'distance' ? 'Geodesic distance' : 'Spherical area'}
            </span>
            <button
              type="button"
              onClick={() => {
                clearMeasurementGraphics()
                setMeasurement(null)
              }}
              className="text-[11px] font-medium text-muted hover:text-ink"
            >
              Clear
            </button>
          </div>
          {measurement.kind === 'distance' ? (
            <>
              <div className="mt-1 font-mono text-[20px] leading-none text-ink">
                {(measurement.meters / 1000).toLocaleString('en-IN', {
                  minimumFractionDigits: 3,
                  maximumFractionDigits: 3,
                })}{' '}
                <span className="text-[11px] text-muted">km</span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted">
                {measurement.meters.toLocaleString('en-IN', { maximumFractionDigits: 1 })} m
              </div>
              <div className="mt-1.5 font-mono text-[10.5px] leading-relaxed text-muted/80">
                {formatCoordinate(measurement.from)} → {formatCoordinate(measurement.to)}
              </div>
            </>
          ) : (
            <>
              <div className="mt-1 font-mono text-[20px] leading-none text-ink">
                {measurement.squareKm.toLocaleString('en-IN', { maximumFractionDigits: 3 })}{' '}
                <span className="text-[11px] text-muted">km²</span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted">
                {Math.round(measurement.squareKm * 1_000_000).toLocaleString('en-IN')} m²
              </div>
              <div className="mt-1.5 font-mono text-[10.5px] text-muted/80">
                {measurement.vertices} vertices · spherical Earth
              </div>
            </>
          )}
          <p className="mt-1.5 border-t border-line pt-1.5 text-[10.5px] leading-relaxed text-muted/80">
            Measurement only. It does not change the investigation AOI.
          </p>
        </div>
      )}

      {tool === 'coords' && (
        <div className="absolute bottom-[var(--map-bottom,48px)] left-[var(--map-left,12px)] z-20 w-[276px] rounded-lg border border-line bg-white/85 p-2.5 shadow-float backdrop-blur-xl">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-cyan-700">Coordinate inspector</span>
            <button
              type="button"
              aria-label="Close coordinate inspector"
              onClick={() => setTool('select')}
              className="h-5 w-5 rounded text-[13px] leading-none text-muted/80 hover:bg-mist hover:text-ink"
            >
              ×
            </button>
          </div>
          <div className="mt-2 space-y-1 font-mono text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted/80">Cursor</span>
              <span className="truncate text-cyan-700">
                {cursorCoord ? formatCoordinate(cursorCoord) : 'Move over the globe'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted/80">Selected</span>
              <span className="truncate text-ink">
                {pinnedCoord ? formatCoordinate(pinnedCoord) : 'Click the globe to pin'}
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={!pinnedCoord && !cursorCoord}
            onClick={() => void copyCoordinate(pinnedCoord ?? cursorCoord)}
            className="btn mt-2 h-7 w-full border-line bg-mist/70 text-[11px] text-ink/80 hover:bg-mist disabled:opacity-35"
          >
            {copyState === 'copied' ? 'Coordinates copied' : copyState === 'failed' ? 'Copy failed' : 'Copy coordinate'}
          </button>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-[11px] font-medium text-muted">Latitude</span>
              <input
                value={coordInput.lat}
                aria-label="Inspector latitude"
                onChange={(event) => {
                  setCoordInput((current) => ({ ...current, lat: event.target.value }))
                  setCoordError(null)
                }}
                className="mt-1 h-7 w-full rounded-md border border-line bg-white px-2 font-mono text-[11px] text-ink outline-none focus:border-cyan-300"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-medium text-muted">Longitude</span>
              <input
                value={coordInput.lon}
                aria-label="Inspector longitude"
                onChange={(event) => {
                  setCoordInput((current) => ({ ...current, lon: event.target.value }))
                  setCoordError(null)
                }}
                className="mt-1 h-7 w-full rounded-md border border-line bg-white px-2 font-mono text-[11px] text-ink outline-none focus:border-cyan-300"
              />
            </label>
          </div>
          {coordError && <p className="mt-1 text-[10.5px] text-rose-700">{coordError}</p>}
          <button
            type="button"
            onClick={() => {
              const lat = Number(coordInput.lat)
              const lon = Number(coordInput.lon)
              if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
                setCoordError('Latitude must be -90–90 and longitude -180–180.')
                return
              }
              flyToCoordinate({ lat, lon })
            }}
            className="btn mt-2 h-7 w-full border-cyan-200 bg-cyan-50 text-[11px] text-cyan-700 hover:bg-cyan-50"
          >
            Fly to coordinate
          </button>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted/80">
            WGS84 decimal degrees. Click the globe to pin; copy uses the selected point, otherwise the cursor.
          </p>
        </div>
      )}

      <div className="absolute right-[var(--map-right,12px)] top-[var(--map-top,12px)] z-30 flex flex-col items-end gap-1.5 transition-[right] duration-200">
        <div className="overflow-hidden rounded-xl border border-white/80 bg-white/85 shadow-glass backdrop-blur-xl">
          <button
            type="button"
            aria-expanded={modeMenuOpen}
            aria-label="Map style"
            onClick={() => setModeMenuOpen((value) => !value)}
            className="flex h-9 min-w-[156px] items-center justify-between gap-2 px-3 text-[12px] font-medium text-ink transition hover:bg-mist"
          >
            <span className="flex items-center gap-1.5">
              <span className={`h-1.5 w-1.5 rounded-full ${modeBusy ? 'animate-pulse bg-amber-400' : 'bg-teal-500'}`} />
              {modeBusy ? 'Loading…' : MAP_MODES.find((mode) => mode.id === mapMode)?.label}
            </span>
            <ChevronDown size={14} className={`text-muted transition-transform duration-200 ${modeMenuOpen ? 'rotate-180' : ''}`} aria-hidden />
          </button>
          {modeMenuOpen && (
            <div className="w-[232px] border-t border-line p-1.5">
              <div className="grid grid-cols-2 gap-1">
                {MAP_MODES.map((mode) => {
                  const disabled = Boolean(mode.requiresIon) && !ION_ENABLED
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      disabled={disabled}
                      title={disabled ? `${mode.hint} · requires VITE_CESIUM_ION_TOKEN` : mode.hint}
                      onClick={() => {
                        if (disabled) return
                        setMapMode(mode.id)
                        setModeMenuOpen(false)
                        setAdvancedOpen(
                          mode.id === 'terrain' || mode.id === 'buildings' || mode.id === 'photoreal',
                        )
                      }}
                      className={`truncate rounded px-1.5 py-1 text-left text-[11px] transition ${
                        disabled
                          ? 'cursor-not-allowed text-muted/80'
                          : mapMode === mode.id
                            ? 'bg-cyan-50 text-cyan-700'
                            : 'text-ink/80 hover:bg-mist hover:text-ink'
                      }`}
                    >
                      {mode.label}
                    </button>
                  )
                })}
              </div>
              <button
                type="button"
                onClick={() => setAdvancedOpen((value) => !value)}
                className="mt-1 flex w-full items-center justify-between rounded px-1.5 py-1 text-[11px] font-medium text-muted hover:bg-mist hover:text-ink/80"
              >
                <span>View controls</span>
                <span>{advancedOpen ? '−' : '+'}</span>
              </button>
              {advancedOpen && (
                <div className="mt-1 space-y-1.5 border-t border-line px-1 pt-1.5">
                  <label className="block">
                    <span className="flex items-center justify-between text-[11px] font-medium text-muted">
                      Imagery opacity <span className="text-ink/80">{Math.round(imageryOpacity * 100)}%</span>
                    </span>
                    <input
                      type="range"
                      min="0.3"
                      max="1"
                      step="0.05"
                      value={imageryOpacity}
                      onChange={(event) => setImageryOpacity(Number(event.target.value))}
                      className="mt-1 h-1 w-full accent-forest-600"
                    />
                  </label>
                  <label className="block">
                    <span className="flex items-center justify-between text-[11px] font-medium text-muted">
                      Terrain exaggeration <span className="text-ink/80">{terrainExaggeration.toFixed(1)}×</span>
                    </span>
                    <input
                      type="range"
                      min="1"
                      max="3"
                      step="0.1"
                      value={terrainExaggeration}
                      disabled={mapMode !== 'terrain'}
                      onChange={(event) => setTerrainExaggeration(Number(event.target.value))}
                      className="mt-1 h-1 w-full accent-forest-600 disabled:opacity-35"
                    />
                  </label>
                  <div className="grid grid-cols-3 gap-1">
                    <LayerToggle
                      label="Terrain"
                      active={mapMode === 'terrain' || terrainOn || buildingsEffective}
                      disabled={!ION_ENABLED || buildingsEffective}
                      title={
                        !ION_ENABLED
                          ? 'Terrain visibility · requires VITE_CESIUM_ION_TOKEN'
                          : buildingsEffective
                            ? 'Terrain stays on under 3D Buildings (they are aligned to World Terrain)'
                            : 'Toggle Cesium World Terrain elevation over any map style'
                      }
                      onClick={() => setTerrainOn((value) => !value)}
                    />
                    <LayerToggle
                      label="Buildings"
                      active={mapMode === 'buildings' || buildingsOn}
                      disabled={!ION_ENABLED || mapMode === 'photoreal'}
                      title={
                        !ION_ENABLED
                          ? 'Building visibility · requires VITE_CESIUM_ION_TOKEN'
                          : mapMode === 'photoreal'
                            ? 'Building visibility · the photorealistic mesh already includes buildings'
                            : 'Toggle Cesium OSM Buildings 3D Tiles over any map style'
                      }
                      onClick={() => {
                        const activeNow = mapMode === 'buildings' || buildingsOn
                        if (activeNow) {
                          setBuildingsOn(false)
                          if (mapMode === 'buildings') setMapMode('satellite')
                        } else {
                          setBuildingsOn(true)
                          if (mapMode === 'terrain') setMapMode('satellite')
                        }
                      }}
                    />
                    <LayerToggle
                      label="2D view"
                      active={view2D}
                      disabled={!viewer}
                      title="Morph between 3D globe and 2D map"
                      onClick={() => setView2D((value) => !value)}
                    />
                  </div>
                </div>
              )}
              {modeNote && (
                <p className="mt-1.5 rounded bg-amber-50 px-1.5 py-1 text-[10.5px] leading-snug text-amber-700">
                  {modeNote}
                </p>
              )}
              <p className="mt-1.5 border-t border-line px-1 pt-1 text-[10px] leading-snug text-muted/80">
                Imagery © Esri, OpenStreetMap, CARTO, OpenTopoMap, NASA GIBS. {ION_ENABLED
                  ? 'World Terrain, OSM Buildings and Google Photorealistic 3D Tiles via Cesium ion.'
                  : 'Terrain 3D, 3D Buildings and Photoreal 3D are disabled until VITE_CESIUM_ION_TOKEN is configured.'}
              </p>
            </div>
          )}
        </div>
        {modeNote && !modeMenuOpen && (
          <div
            role="alert"
            className="max-w-[240px] rounded-md border border-amber-200 bg-white/85 px-2 py-1 text-[10.5px] leading-snug text-amber-700 shadow-float"
          >
            {modeNote}
          </div>
        )}
        {findings.length > 0 && (
          <div className="flex items-center gap-1.5 rounded-md border border-line bg-white/85 px-2 py-1 text-[11px] font-medium text-muted backdrop-blur-xl">
            <span>{findings.length} verified</span>
            {(['Critical', 'High', 'Moderate', 'Low'] as const).map((level) => (
              <span key={level} className="flex items-center gap-0.5">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: SEVERITY_COLORS[level.toLowerCase()] }} />
                {level.slice(0, 3)}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="absolute right-[var(--map-right,12px)] top-1/2 z-10 -translate-y-1/2 overflow-hidden rounded-xl border border-white/80 bg-white/85 shadow-glass backdrop-blur-xl transition-[right] duration-200">
        <CameraButton label="Zoom in" onClick={() => zoomBy(1)} disabled={!viewer}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M12 5v14M5 12h14" strokeLinecap="round" />
          </svg>
        </CameraButton>
        <CameraButton label="Zoom out" onClick={() => zoomBy(-1)} disabled={!viewer}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M5 12h14" strokeLinecap="round" />
          </svg>
        </CameraButton>
        <CameraButton label="Reset to global view" onClick={goHome} disabled={!viewer}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <path d="M3 11 12 4l9 7M5.5 9.5V20h13V9.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </CameraButton>
        <CameraButton
          label={autoRotate ? 'Pause globe rotation' : 'Rotate globe'}
          onClick={() => setAutoRotate((value) => !value)}
          active={autoRotate}
          disabled={!viewer}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            <path d="M20 8a8 8 0 1 0 1 7" strokeLinecap="round" />
            <path d="M21 3v5h-5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </CameraButton>
        <CameraButton label={isFullscreen || expanded ? 'Exit fullscreen' : 'Fullscreen'} onClick={toggleFullscreen}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
            {isFullscreen ? (
              <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" strokeLinecap="round" strokeLinejoin="round" />
            )}
          </svg>
        </CameraButton>
      </div>
    </div>
  )
}
