import { useEffect, useRef, useState } from 'react'
import { Maximize2, X } from 'lucide-react'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import type { GeoPolygon, LiveCell } from '../live/types'
import { compass, rampColor } from '../live/types'
import { SEVERITY_HEX, flyToGround, mountGroundPlume, normaliseSeverity, type GroundPlumeHandle } from '../live/groundPlume'

import { VIEWER_PERFORMANCE_OPTIONS, applyRenderQuality } from '../live/renderSettings'

/** Short plain words for the map labels (same verdict codes as the backend). */
const VERDICT_SHORT: Record<string, string> = {
  CONFIRMED_EMISSION: 'confirmed release', HIGH_CONFIDENCE_SUSPECTED: 'very likely real', POSSIBLE_EMISSION: 'possibly real',
  UNVERIFIED_ANOMALY: 'not confirmed', LIKELY_FALSE_POSITIVE: 'probably false alarm', INSUFFICIENT_DATA: 'not enough data',
}
import { DEFAULT_DISPLAY, mountAnomalyScene, type AnomalyDisplay, type AnomalyField, type AnomalySceneHandle, type AnomalySceneInfo, type SectionProfile, type SectionSpec } from '../live/anomalyScene'

// Ground-anchored investigation scene on the real Cesium Earth (Esri World
// Imagery + Cesium World Terrain + OSM Buildings). Measured cell footprints are
// draped on terrain; the illustrative plume (shared groundPlume module) starts
// at the terrain height sampled at the emission origin.

const ION_TOKEN = (import.meta.env.VITE_CESIUM_ION_TOKEN ?? '').trim()
if (ION_TOKEN) Cesium.Ion.defaultAccessToken = ION_TOKEN

export type PickMode = 'none' | 'point' | 'rect'
export type EarthMode = 'satellite' | 'hybrid' | 'street' | 'photoreal'

export type { PlumeStyle } from '../live/groundPlume'

export interface LiveLayers {
  overlay: boolean
  plume: boolean
  wind: boolean
  buildings: boolean
}

/** Minimal finding shape the scene needs; live and historical findings both fit. */
export interface SceneFinding {
  ref: string
  lat: number
  lon: number
  footprint: number[][]
  severity: string
  source: { kind: string; lat: number; lon: number }
  wind: { available: boolean; speed_ms?: number; direction_from_deg?: number; source?: string; valid_time_utc?: string }
  visual: { intensity: number; plume?: string }
  /** measured value shown on the scene (live findings derive it from `measured`/`baselines`) */
  measured_label?: string
  measured?: { xch4_30d_median_ppb?: number | null; value?: number | null; unit?: string }
  baselines?: { seasonal_deviation_ppb?: number | null }
  pollutant?: string
  /** ENHANCEMENT = measured above the usual level; MODEL_ANOMALY = flagged by the model only */
  finding_type?: 'ENHANCEMENT' | 'MODEL_ANOMALY'
}

function measuredLabel(f: SceneFinding): string | undefined {
  if (f.measured_label) return f.measured_label
  const m = f.measured
  const d = f.baselines?.seasonal_deviation_ppb
  if (m?.xch4_30d_median_ppb != null) return `Methane ${m.xch4_30d_median_ppb.toFixed(1)} ppb${d != null ? ` · ${d > 0 ? '+' : ''}${d.toFixed(1)} vs usual` : ''} · last 30 days`
  if (m?.value != null) return `${f.pollutant ?? ''} ${m.value.toPrecision(4)} ${m.unit ?? ''} · last 30 days`.trim()
  return undefined
}

export interface GroundScene {
  location: { geojson: GeoPolygon; bounds: [number, number, number, number] }
  cells: LiveCell[]
  findings: SceneFinding[]
  historical?: boolean
}

interface Props {
  result: GroundScene | null
  selected: SceneFinding | null
  preview: GeoPolygon | null
  pickMode: PickMode
  layers: LiveLayers
  range: [number, number] | null
  cameraNonce: number
  cameraTarget: 'finding' | 'footprint' | 'aoi'
  onPickPoint: (lat: number, lon: number) => void
  onRect: (bbox: [number, number, number, number]) => void
  onSelectFinding: (ref: string) => void
  /** scientific: measured footprints · thermal: thermal-INSPIRED palette on anomaly z · context: street basemap, outlines only */
  viewMode?: 'scientific' | 'thermal' | 'context' | 'cutaway' | 'section'
  /** measured field of the selected timeline frame (local enhancement per cell) driving the 3D anomaly modes */
  field?: AnomalyField | null
  /** cross-section placement (section mode) */
  section?: SectionSpec
  onProfile?: (p: SectionProfile) => void
  onSceneInfo?: (i: AnomalySceneInfo | null) => void
  /** thermal mode belongs to the 3D anomaly view (panel tab) rather than the overview */
  anomalyThermal?: boolean
  /** 3D anomaly display options (conceptual subsurface, thermal opacity / style / basemap) */
  anomalyDisplay?: AnomalyDisplay
  /** ground-level context fallback (no street imagery licence): look at the site on Photoreal 3D or close-up satellite */
  groundFocus?: { kind: 'photoreal' | 'satellite'; lat: number; lon: number; nonce: number } | null
  /** measured Landsat surface-temperature tiles (proxied by the backend); null = not shown */
  thermalTileUrl?: string | null
  plumeStyle?: { opacity: number; density: number }
  /** finding ref -> verification classification code */
  classOf?: Record<string, string>
}

const ANOMALY_MODES: string[] = ['cutaway', 'section', 'thermal']
/** 3D anomaly scene active: cutaway/section always; thermal only when opened from the anomaly panel */
const isAnomalyView = (vm: string, anomalyThermal?: boolean) => ANOMALY_MODES.includes(vm) && (vm !== 'thermal' || Boolean(anomalyThermal))

export const CLASS_HEX: Record<string, string> = {
  CONFIRMED_EMISSION: '#ef4444', HIGH_CONFIDENCE_SUSPECTED: '#f97316', POSSIBLE_EMISSION: '#facc15',
  UNVERIFIED_ANOMALY: '#cbd5e1', LIKELY_FALSE_POSITIVE: '#64748b', INSUFFICIENT_DATA: '#475569',
}
// perceptual "inferno" stops for the thermal-inspired view (a colour palette, not a temperature)
export const INFERNO = ['#000004', '#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4']
function inferno(t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (INFERNO.length - 1)
  return INFERNO[Math.round(x)]
}

export interface LiveSceneDebug {
  terrain: 'world' | 'ellipsoid'
  buildings: boolean
  mode: EarthMode
  sceneMode: '3D' | '2D'
  origin: { lat: number; lon: number; height: number } | null
  plumeOrigin: { lat: number; lon: number; height: number } | null
  footprint: number[][] | null
  selectedRef: string | null
  cellEntities: number
  findingEntities: number
  plumeActive: boolean
  plumeSystems: number
  thermalLayer?: boolean
  windApplied: boolean
  windToDeg: number | null
  particleCount: number
  primitives: number
}

declare global {
  interface Window {
    __gasguardLive?: {
      state: () => LiveSceneDebug
      viewer: () => Cesium.Viewer | null
      anomaly: () => AnomalySceneInfo | null
      sampleGround: (lat: number, lon: number) => Promise<number>
      cameraDistanceTo: (lat: number, lon: number, height: number) => number
    }
  }
}

/** Field from the result's own cells when no field is supplied: seasonal deviation (the finding's quantity). */
export function fieldFromCells(cells: LiveCell[], scaleMax = 34): AnomalyField {
  const out = cells.filter((c) => c.value_ppb != null && c.seasonal_baseline_ppb != null)
    .map((c) => ({ lat: c.lat, lon: c.lon, v: (c.value_ppb as number) - (c.seasonal_baseline_ppb as number), value: c.value_ppb }))
  return { cells: out, label: 'investigation window', scaleMax }
}

function polygonRings(geo: GeoPolygon | null): number[][][] {
  if (!geo) return []
  if (geo.type === 'Polygon') return [((geo.coordinates as number[][][]) ?? [])[0]].filter(Boolean)
  return ((geo.coordinates as number[][][][]) ?? []).map((p) => p[0]).filter(Boolean)
}

async function imageryFor(mode: EarthMode): Promise<Cesium.ImageryProvider[]> {
  if (mode === 'street') {
    return [new Cesium.UrlTemplateImageryProvider({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maximumLevel: 19, credit: new Cesium.Credit('© OpenStreetMap contributors', false) })]
  }
  const esri = await Cesium.ArcGisMapServerImageryProvider.fromUrl('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer', { enablePickFeatures: false })
  if (mode === 'hybrid') {
    const labels = await Cesium.ArcGisMapServerImageryProvider.fromUrl('https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer', { enablePickFeatures: false })
    const roads = await Cesium.ArcGisMapServerImageryProvider.fromUrl('https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer', { enablePickFeatures: false })
    return [esri, roads, labels]
  }
  return [esri]
}

const MODES: { id: EarthMode; label: string; hint: string }[] = [
  { id: 'satellite', label: 'Satellite', hint: 'Esri World Imagery' },
  { id: 'hybrid', label: 'Hybrid', hint: 'Imagery with roads and place labels' },
  { id: 'street', label: 'Street', hint: 'OpenStreetMap' },
  { id: 'photoreal', label: 'Photoreal', hint: 'Google Photorealistic 3D Tiles via Cesium ion — textured only where Google has coverage; most Indian cities show terrain + imagery only. High GPU memory.' },
]

export const IRONBOW = ['#00000f', '#1f0a4d', '#5b0f8a', '#a3197e', '#dc3d4b', '#f7792a', '#fbc531', '#fff6c2']
function ironbow(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (IRONBOW.length - 1)
  const i = Math.min(IRONBOW.length - 2, Math.floor(x))
  const f = x - i
  const h = (c: string) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16))
  const a = h(IRONBOW[i])
  const b = h(IRONBOW[i + 1])
  return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * f)) as [number, number, number]
}

/** Bilinear interpolation of the per-cell anomaly on the regular analysis grid; null when no anomaly values exist. */
function thermalField(cells: LiveCell[], zOf: (c: unknown) => number | null | undefined) {
  const pts = cells
    .map((c) => {
      const z = zOf(c)
      const a = typeof z === 'number' ? z : c.value_ppb != null && c.seasonal_baseline_ppb != null ? c.value_ppb - c.seasonal_baseline_ppb : null
      return a == null ? null : { lat: c.lat, lon: c.lon, a }
    })
    .filter((p): p is { lat: number; lon: number; a: number } => p !== null)
  if (pts.length < 2) return null
  const quantity = cells.some((c) => typeof zOf(c) === 'number') ? 'robust z' : 'ppb above seasonal baseline'
  const lats = [...new Set(pts.map((p) => +p.lat.toFixed(4)))].sort((x, y) => x - y)
  const lons = [...new Set(pts.map((p) => +p.lon.toFixed(4)))].sort((x, y) => x - y)
  const step = Math.min(...lats.slice(1).map((v, i) => v - lats[i]).concat(lons.slice(1).map((v, i) => v - lons[i])).filter((d) => d > 1e-4), 0.25)
  const nx = Math.round((lons[lons.length - 1] - lons[0]) / step) + 1
  const ny = Math.round((lats[lats.length - 1] - lats[0]) / step) + 1
  const grid: (number | null)[][] = Array.from({ length: ny }, () => Array(nx).fill(null))
  for (const p of pts) grid[Math.round((p.lat - lats[0]) / step)][Math.round((p.lon - lons[0]) / step)] = p.a
  const vals = pts.map((p) => p.a).sort((x, y) => x - y)
  const min = vals[Math.floor(vals.length * 0.02)]
  const max = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.98))]
  const scale = 24
  const W = nx * scale
  const H = ny * scale
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(W, H)
  const at = (gy: number, gx: number) => grid[Math.max(0, Math.min(ny - 1, gy))][Math.max(0, Math.min(nx - 1, gx))]
  for (let py = 0; py < H; py++) {
    const gyf = ny - 1 - (py + 0.5) / scale + 0.5 // image rows run north -> south
    const gy0 = Math.floor(gyf)
    const fy = gyf - gy0
    for (let px = 0; px < W; px++) {
      const gxf = (px + 0.5) / scale - 0.5
      const gx0 = Math.floor(gxf)
      const fx = gxf - gx0
      const q = [[at(gy0, gx0), (1 - fx) * (1 - fy)], [at(gy0, gx0 + 1), fx * (1 - fy)], [at(gy0 + 1, gx0), (1 - fx) * fy], [at(gy0 + 1, gx0 + 1), fx * fy]] as [number | null, number][]
      let sw = 0
      let sv = 0
      for (const [v, wgt] of q) if (v != null) { sv += v * wgt; sw += wgt }
      const i = (py * W + px) * 4
      if (sw < 0.25) { img.data[i + 3] = 0; continue }
      const [r, g, b] = ironbow((sv / sw - min) / Math.max(1e-9, max - min))
      img.data[i] = r
      img.data[i + 1] = g
      img.data[i + 2] = b
      img.data[i + 3] = Math.round(205 * Math.min(1, sw * 1.4))
    }
  }
  ctx.putImageData(img, 0, 0)
  const h = step / 2
  return { canvas, w: lons[0] - h, e: lons[lons.length - 1] + h, s: lats[0] - h, n: lats[lats.length - 1] + h, min, max, cells: pts.length, quantity }
}

// ---- report snapshots --------------------------------------------------------------------------------------------------
let currentViewer: Cesium.Viewer | null = null
/** JPEG data URL of the globe exactly as rendered now (the scene is rendered and read in the same task, so the WebGL
 * drawing buffer is still intact). HTML panels are not part of the canvas; the in-scene labels are. */
export function captureLiveView(quality = 0.9): string | null {
  const v = currentViewer
  if (!v || v.isDestroyed()) return null
  try {
    v.scene.render()
    return v.canvas.toDataURL('image/jpeg', quality)
  } catch {
    return null
  }
}

export default function LiveEarth(props: Props) {
  const [creditsOn, setCreditsOn] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Cesium.Viewer | null>(null)
  const dataRef = useRef<Cesium.CustomDataSource | null>(null)
  const plumeRef = useRef<GroundPlumeHandle | null>(null)
  const anomalyRef = useRef<AnomalySceneHandle | null>(null)
  const fieldRef = useRef(props.field ?? null)
  fieldRef.current = props.field ?? null
  const profileCb = useRef(props.onProfile)
  profileCb.current = props.onProfile
  const displayRef = useRef(props.anomalyDisplay ?? DEFAULT_DISPLAY)
  displayRef.current = props.anomalyDisplay ?? DEFAULT_DISPLAY
  const infoCb = useRef(props.onSceneInfo)
  infoCb.current = props.onSceneInfo
  const plumeStyleRef = useRef(props.plumeStyle ?? { opacity: 1, density: 1 })
  useEffect(() => {
    plumeStyleRef.current = props.plumeStyle ?? { opacity: 1, density: 1 }
    plumeRef.current?.setStyle(plumeStyleRef.current)
    anomalyRef.current?.setStyle(plumeStyleRef.current)
  }, [props.plumeStyle?.opacity, props.plumeStyle?.density])
  const buildingsRef = useRef<Cesium.Cesium3DTileset | null>(null)
  const photorealRef = useRef<Cesium.Cesium3DTileset | null>(null)
  // 3D Tiles (OSM buildings / photoreal) cannot be projected in 2D: Cesium halts rendering if they stay visible.
  const twoDRef = useRef(false)
  const [expanded, setExpanded] = useState(false)
  // OSM buildings are invisible at globe scale; load them only once the camera is near the ground.
  const [nearGround, setNearGround] = useState(false)
  const debugRef = useRef<LiveSceneDebug>({
    terrain: 'ellipsoid', buildings: false, mode: 'satellite', sceneMode: '3D', origin: null, plumeOrigin: null, footprint: null,
    selectedRef: null, cellEntities: 0, findingEntities: 0, plumeActive: false, plumeSystems: 0, windApplied: false, windToDeg: null,
    particleCount: 0, primitives: 0,
  })
  const propsRef = useRef(props)
  propsRef.current = props
  const [terrainReady, setTerrainReady] = useState(false)
  const [sceneNote, setSceneNote] = useState<string | null>(null)
  const [mode, setMode] = useState<EarthMode>('satellite')
  const [is2D, setIs2D] = useState(false)
  const [heightAtOrigin, setHeightAtOrigin] = useState<number | null>(null)

  // ---- viewer lifecycle -------------------------------------------------
  useEffect(() => {
    if (!host.current) return
    const viewer = new Cesium.Viewer(host.current, {
      baseLayer: false, animation: false, timeline: false, geocoder: false, homeButton: false, sceneModePicker: false,
      baseLayerPicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
      shouldAnimate: true,
      showRenderLoopErrors: false,
      ...VIEWER_PERFORMANCE_OPTIONS,
    })
    applyRenderQuality(viewer)
    viewerRef.current = viewer
    currentViewer = viewer
    // Cesium stops its render loop after any render exception, leaving a frozen globe. Hide the optional
    // 3D Tiles (the usual culprits) and restart rendering, at most 3 times, telling the user what happened.
    let renderRecoveries = 0
    viewer.scene.renderError.addEventListener((_scene: Cesium.Scene, error: unknown) => {
      if (viewer.isDestroyed()) return
      renderRecoveries += 1
      if (buildingsRef.current) buildingsRef.current.show = false
      if (photorealRef.current) photorealRef.current.show = false
      viewer.scene.globe.show = true
      const msg = String((error as Error)?.message ?? error).slice(0, 90)
      if (renderRecoveries <= 3) {
        setSceneNote(`Rendering error recovered (${msg}); 3D buildings/tiles hidden for this view.`)
        viewer.useDefaultRenderLoop = true
      } else {
        setSceneNote(`Rendering stopped after repeated errors (${msg}). Reload the page to recover.`)
      }
    })
    viewer.scene.globe.depthTestAgainstTerrain = true
    // Black space background, no star field (keeps the globe and overlays the focus).
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0b1626')
    viewer.scene.backgroundColor = Cesium.Color.BLACK
    if (viewer.scene.skyBox) viewer.scene.skyBox.show = false
    if (viewer.scene.sun) viewer.scene.sun.show = false
    if (viewer.scene.moon) viewer.scene.moon.show = false
    viewer.scene.fog.enabled = true
    viewer.scene.globe.showGroundAtmosphere = true
    viewer.scene.screenSpaceCameraController.minimumZoomDistance = 30
    viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(78.5, 21, 16_000_000) })
    // Instant first frame: Cesium's bundled Natural Earth II imagery (local, low resolution) is shown until the
    // selected high-resolution imagery arrives and replaces it (the mode effect replaces all layers).
    Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII'))
      .then((base) => {
        if (!viewer.isDestroyed() && viewer.imageryLayers.length === 0) viewer.imageryLayers.addImageryProvider(base)
      })
      .catch(() => { /* optional placeholder only */ })
    viewer.camera.percentageChanged = 0.05
    const removeCameraListener = viewer.camera.changed.addEventListener(() => {
      if (!viewer.isDestroyed()) setNearGround(viewer.camera.positionCartographic.height < 60_000)
    })
    const ds = new Cesium.CustomDataSource('live-investigation')
    viewer.dataSources.add(ds)
    dataRef.current = ds
    if (ION_TOKEN) {
      Cesium.createWorldTerrainAsync({ requestVertexNormals: true })
        .then((terrain) => {
          if (viewer.isDestroyed()) return
          viewer.terrainProvider = terrain
          debugRef.current.terrain = 'world'
          setTerrainReady(true)
        })
        .catch(() => {
          setSceneNote('Cesium World Terrain unavailable; drawing on the ellipsoid.')
          setTerrainReady(true)
        })
    } else {
      setSceneNote('No Cesium ion token: World Terrain and OSM Buildings are disabled; heights use the ellipsoid.')
      setTerrainReady(true)
    }
    const countParticles = () =>
      (plumeRef.current?.particleSystems() ?? []).reduce((n, ps) => n + ((ps as unknown as { _particles?: unknown[] })._particles?.length ?? 0), 0)
    window.__gasguardLive = {
      state: () => ({
        ...debugRef.current,
        particleCount: countParticles(),
        plumeSystems: plumeRef.current?.particleSystems().length ?? 0,
        primitives: viewer.isDestroyed() ? 0 : viewer.scene.primitives.length,
      }),
      viewer: () => viewerRef.current,
      anomaly: () => anomalyRef.current?.info() ?? null,
      sampleGround: async (lat: number, lon: number) => {
        if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) return 0
        const [c] = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [Cesium.Cartographic.fromDegrees(lon, lat)])
        return c.height
      },
      cameraDistanceTo: (lat: number, lon: number, height: number) =>
        Cesium.Cartesian3.distance(viewer.camera.positionWC, Cesium.Cartesian3.fromDegrees(lon, lat, height)),
    }

    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
    let rectStart: Cesium.Cartographic | null = null
    let rectEnd: Cesium.Cartographic | null = null
    let rectEntity: Cesium.Entity | null = null
    const groundAt = (pos: Cesium.Cartesian2): Cesium.Cartographic | null => {
      const ray = viewer.camera.getPickRay(pos)
      const hit = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined
      const cart = hit ?? viewer.camera.pickEllipsoid(pos)
      return cart ? Cesium.Cartographic.fromCartesian(cart) : null
    }
    handler.setInputAction((e: { position: Cesium.Cartesian2 }) => {
      const p = propsRef.current
      if (p.pickMode === 'point') {
        const c = groundAt(e.position)
        if (c) p.onPickPoint(Cesium.Math.toDegrees(c.latitude), Cesium.Math.toDegrees(c.longitude))
        return
      }
      if (p.pickMode === 'rect') {
        const c = groundAt(e.position)
        if (!c) return
        if (!rectStart) {
          rectStart = c
          rectEnd = c
          rectEntity = viewer.entities.add({
            rectangle: {
              coordinates: new Cesium.CallbackProperty(() => (rectStart && rectEnd ? Cesium.Rectangle.fromCartographicArray([rectStart, rectEnd]) : Cesium.Rectangle.fromDegrees(0, 0, 0, 0)), false) as unknown as Cesium.Rectangle,
              material: Cesium.Color.CYAN.withAlpha(0.18),
            },
          })
        } else {
          const r = Cesium.Rectangle.fromCartographicArray([rectStart, c])
          if (rectEntity) viewer.entities.remove(rectEntity)
          rectStart = null
          rectEntity = null
          p.onRect([Cesium.Math.toDegrees(r.west), Cesium.Math.toDegrees(r.south), Cesium.Math.toDegrees(r.east), Cesium.Math.toDegrees(r.north)])
        }
        return
      }
      const picked = viewer.scene.pick(e.position) as { id?: Cesium.Entity } | undefined
      const ref = picked?.id?.properties?.findingRef?.getValue(viewer.clock.currentTime)
      if (typeof ref === 'string') p.onSelectFinding(ref)
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
    handler.setInputAction((e: { endPosition: Cesium.Cartesian2 }) => {
      if (rectStart) rectEnd = groundAt(e.endPosition) ?? rectEnd
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)

    return () => {
      removeCameraListener()
      handler.destroy()
      plumeRef.current?.dispose()
      plumeRef.current = null
      anomalyRef.current?.dispose()
      anomalyRef.current = null
      window.__gasguardLive = undefined
      if (currentViewer === viewer) currentViewer = null
      if (!viewer.isDestroyed()) viewer.destroy()
      viewerRef.current = null
    }
  }, [])

  // ---- imagery / photoreal mode (layers replaced, never stacked) --------
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    let cancelled = false
    debugRef.current.mode = mode
    imageryFor(mode === 'photoreal' ? 'satellite' : mode)
      .then((providers) => {
        if (cancelled || viewer.isDestroyed()) return
        viewer.imageryLayers.removeAll()
        providers.forEach((p) => viewer.imageryLayers.addImageryProvider(p))
      })
      .catch(() => setSceneNote('Imagery provider unavailable; the globe keeps its terrain and overlays.'))
    if (mode === 'photoreal' && ION_TOKEN && !photorealRef.current) {
      Cesium.createGooglePhotorealistic3DTileset(undefined, { maximumScreenSpaceError: 24 } as never)
        .then((ts) => {
          if (cancelled || viewer.isDestroyed()) return
          photorealRef.current = viewer.scene.primitives.add(ts)
          let failed = 0
          ts.tileFailed.addEventListener(() => {
            failed += 1
            if (failed === 25) setSceneNote('Many Photoreal tiles failed to load (network or coverage); switch to Satellite if the view is incomplete.')
          })
          if (twoDRef.current) {
            ts.show = false // 3D Tiles cannot be drawn in 2D; shown again after returning to 3D
          } else {
            viewer.scene.globe.show = false
          }
          if (buildingsRef.current) buildingsRef.current.show = false
        })
        .catch(() => {
          setSceneNote('Photoreal 3D Tiles unavailable for this account or area; showing satellite imagery.')
          setMode('satellite')
        })
    } else if (mode !== 'photoreal' && photorealRef.current) {
      // free GPU memory when leaving Photoreal
      viewer.scene.primitives.remove(photorealRef.current)
      photorealRef.current = null
      viewer.scene.globe.show = true
      if (buildingsRef.current) buildingsRef.current.show = propsRef.current.layers.buildings && !twoDRef.current
    }
    return () => {
      cancelled = true
    }
  }, [mode])

  // ---- OSM buildings ----------------------------------------------------
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !ION_TOKEN) return
    let cancelled = false
    if (props.layers.buildings && !buildingsRef.current && nearGround) {
      Cesium.createOsmBuildingsAsync()
        .then((tileset) => {
          if (cancelled || viewer.isDestroyed()) return
          buildingsRef.current = viewer.scene.primitives.add(tileset)
          tileset.show = !photorealRef.current && !twoDRef.current
          let failed = 0
          tileset.tileFailed.addEventListener(() => {
            failed += 1
            if (failed === 25) setSceneNote('Some OSM building tiles failed to load; terrain and imagery are unaffected.')
          })
          debugRef.current.buildings = true
        })
        .catch(() => setSceneNote('Cesium OSM Buildings unavailable.'))
    } else if (buildingsRef.current) {
      buildingsRef.current.show = props.layers.buildings && !photorealRef.current && !twoDRef.current
      debugRef.current.buildings = props.layers.buildings
    }
    return () => {
      cancelled = true
    }
  }, [props.layers.buildings, nearGround])

  // ---- AOI preview before an investigation ------------------------------
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    const ids: Cesium.Entity[] = []
    polygonRings(props.preview).forEach((ring) => {
      ids.push(viewer.entities.add({
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()),
          clampToGround: true,
          width: 2.5,
          material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString('#7ef9ff') }),
        },
      }))
    })
    if (props.preview && !props.result) {
      const flat = polygonRings(props.preview).flat()
      if (flat.length) {
        const lons = flat.map((c) => c[0])
        const lats = flat.map((c) => c[1])
        viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)), duration: 1.6 })
      }
    }
    return () => {
      ids.forEach((e) => viewer.entities.remove(e))
    }
  }, [props.preview, props.result])

  // ---- result layers ----------------------------------------------------
  useEffect(() => {
    const ds = dataRef.current
    if (!viewerRef.current || !ds) return
    ds.entities.removeAll()
    debugRef.current.cellEntities = 0
    debugRef.current.findingEntities = 0
    const result = props.result
    if (!result) return
    polygonRings(result.location.geojson).forEach((ring) => {
      ds.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), clampToGround: true, width: 2, material: Cesium.Color.fromCssColorString('#7ef9ff').withAlpha(0.85) } })
    })
    const [lo, hi] = props.range ?? [1850, 2000]
    const view = props.viewMode ?? 'scientific'
    // the 3D anomaly modes draw their own measured field (smoothed cells of the selected timeline frame)
    const anomalyMode = Boolean(props.selected) && isAnomalyView(view, props.anomalyThermal)
    // thermal-inspired: colour = anomaly magnitude (robust z) where the pipeline provides it, else the value position
    const zOf = (c: unknown) => (c as { seasonal_z?: number | null }).seasonal_z
    const zs = result.cells.map(zOf).filter((z): z is number => typeof z === 'number')
    const zMax = Math.max(4, ...zs)
    if (props.layers.overlay && view === 'thermal' && !anomalyMode) {
      // Thermal-INSPIRED field: the measured anomaly (deviation from each cell's own seasonal baseline, or robust z)
      // interpolated between cell centres and draped on the terrain in an infrared-style palette. Not a temperature.
      const field = thermalField(result.cells, zOf)
      if (field) {
        ds.entities.add({
          rectangle: {
            coordinates: Cesium.Rectangle.fromDegrees(field.w, field.s, field.e, field.n),
            material: new Cesium.ImageMaterialProperty({ image: field.canvas, transparent: true }),
            classificationType: Cesium.ClassificationType.TERRAIN,
          },
        })
        debugRef.current.cellEntities += 1
        ;(window as unknown as { __gaspThermalField?: unknown }).__gaspThermalField = { cells: field.cells, min: field.min, max: field.max, quantity: field.quantity }
      }
    }
    if (props.layers.overlay && view !== 'context' && view !== 'thermal' && !anomalyMode) {
      result.cells.forEach((cell) => {
        if (cell.value_ppb == null) return
        const fp = cell.footprint
        const tv = (cell.value_ppb - lo) / Math.max(1e-9, hi - lo)
        const css = rampColor(tv)
        ds.entities.add({
          rectangle: {
            coordinates: Cesium.Rectangle.fromDegrees(fp[0][0], fp[0][1], fp[2][0], fp[2][1]),
            material: Cesium.Color.fromCssColorString(css).withAlpha(0.5),
            classificationType: Cesium.ClassificationType.TERRAIN,
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(8_000, Number.POSITIVE_INFINITY),
          },
        })
        debugRef.current.cellEntities += 1
      })
    }
    if (view === 'context') {
      // outline-only footprints so roads, settlements and land use stay visible underneath
      result.cells.forEach((cell) => {
        ds.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArray(cell.footprint.flat()), clampToGround: true, width: 1, material: Cesium.Color.fromCssColorString('#38bdf8').withAlpha(0.55) } })
        debugRef.current.cellEntities += 1
      })
    }
    result.findings.forEach((f) => {
      const code = props.classOf?.[f.ref]
      const color = Cesium.Color.fromCssColorString(code ? CLASS_HEX[code] ?? '#cbd5e1' : SEVERITY_HEX[normaliseSeverity(f.severity)])
      const isSel = props.selected?.ref === f.ref
      if (isSel && anomalyMode) return // the anomaly scene draws the selected anomaly's pin, beam and footprint context
      // the actual observed footprint, outlined in its verification colour (selected: white core + coloured halo)
      ds.entities.add({
        properties: { findingRef: f.ref },
        polyline: { positions: Cesium.Cartesian3.fromDegreesArray(f.footprint.flat()), clampToGround: true, width: isSel ? 4 : 2, material: isSel ? Cesium.Color.WHITE : color },
      })
      if (isSel) {
        ds.entities.add({ properties: { findingRef: f.ref }, polyline: { positions: Cesium.Cartesian3.fromDegreesArray(f.footprint.flat()), clampToGround: true, width: 9, material: color.withAlpha(0.3) } })
      }
      // small marker + label at the cell centre (the source, if any, can be anywhere inside the footprint)
      ds.entities.add({
        properties: { findingRef: f.ref },
        position: Cesium.Cartesian3.fromDegrees(f.lon, f.lat),
        point: { pixelSize: isSel ? 8 : 6, color, outlineColor: Cesium.Color.WHITE, outlineWidth: 1, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY, distanceDisplayCondition: new Cesium.DistanceDisplayCondition(20_000, Number.POSITIVE_INFINITY) },
        label: {
          text: `${f.ref} · ${f.finding_type === 'MODEL_ANOMALY' ? 'computer flag only' : code ? (VERDICT_SHORT[code] ?? code.replace(/_/g, ' ').toLowerCase()) : normaliseSeverity(f.severity)}`,
          font: '600 12px Inter, system-ui, sans-serif',
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#14213a').withAlpha(0.78),
          pixelOffset: new Cesium.Cartesian2(0, -20),
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(20_000, 2_500_000),
        },
      })
      debugRef.current.findingEntities += 2
    })
  }, [props.result, props.layers.overlay, props.range, props.selected?.ref, props.viewMode, props.classOf, props.anomalyThermal])

  const anomalyActive = Boolean(props.selected) && isAnomalyView(props.viewMode ?? 'scientific', props.anomalyThermal)
  const modeBeforeAnomaly = useRef<EarthMode | null>(null)
  useEffect(() => {
    if (anomalyActive) {
      setMode((m) => {
        if (m === 'photoreal' || m === 'street') {
          modeBeforeAnomaly.current = m
          return 'satellite'
        }
        return m
      })
    } else if (modeBeforeAnomaly.current) {
      const back = modeBeforeAnomaly.current
      modeBeforeAnomaly.current = null
      setMode(back)
    }
  }, [anomalyActive])
  // ground-level context fallback: fly to a low oblique view of the site on the chosen basemap
  useEffect(() => {
    const g = props.groundFocus
    const viewer = viewerRef.current
    if (!g || !viewer) return
    setMode(g.kind === 'photoreal' && ION_TOKEN ? 'photoreal' : 'satellite')
    const go = (h: number) => {
      if (viewer.isDestroyed()) return
      viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(g.lon, g.lat, h), 200), {
        offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(20), Cesium.Math.toRadians(g.kind === 'photoreal' ? -22 : -55), g.kind === 'photoreal' ? 2_200 : 3_500),
        duration: 2.2,
      })
    }
    if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) go(0)
    else Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [Cesium.Cartographic.fromDegrees(g.lon, g.lat)]).then(([c]) => go(c.height ?? 0)).catch(() => go(0))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.groundFocus?.nonce])

  // geographic context view uses the street basemap; leaving it restores satellite imagery
  useEffect(() => {
    if (props.viewMode === 'context') setMode('street')
    else setMode((m) => (m === 'street' ? 'satellite' : m))
  }, [props.viewMode])

  // measured Landsat surface temperature (a real thermal measurement, proxied tiles) on top of the basemap
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !props.thermalTileUrl) return
    const layer = viewer.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({ url: props.thermalTileUrl, maximumLevel: 15, credit: new Cesium.Credit('Landsat 8/9 C2 L2 surface temperature (USGS)', false) }))
    layer.alpha = 0.78
    debugRef.current.thermalLayer = true
    return () => {
      debugRef.current.thermalLayer = false
      if (!viewer.isDestroyed()) viewer.imageryLayers.remove(layer, true)
    }
  }, [props.thermalTileUrl, mode])

  // ---- selected finding: shared ground plume ----------------------------
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !terrainReady) return
    plumeRef.current?.dispose()
    plumeRef.current = null
    const f = props.selected
    Object.assign(debugRef.current, { origin: null, plumeOrigin: null, footprint: f?.footprint ?? null, selectedRef: f?.ref ?? null, plumeActive: false, windApplied: false, windToDeg: null })
    setHeightAtOrigin(null)
    if (!f) return
    const independent = f.source.kind === 'independent_detection'
    const wind = f.wind.available && f.wind.speed_ms != null && f.wind.direction_from_deg != null
      ? { speedMs: f.wind.speed_ms, directionFromDeg: f.wind.direction_from_deg, label: `from ${compass(f.wind.direction_from_deg)} · modelled · ${String(f.wind.valid_time_utc ?? '').slice(0, 16).replace('T', ' ')} UTC` }
      : null
    const vm = props.viewMode ?? 'scientific'
    if (isAnomalyView(vm, props.anomalyThermal)) {
      // 3D anomaly investigation modes (3D view / cross-section / thermal map)
      const field = fieldRef.current ?? fieldFromCells(props.result?.cells ?? [])
      const scene = mountAnomalyScene(viewer, {
        lat: f.lat,
        lon: f.lon,
        ref: f.ref,
        severity: normaliseSeverity(f.severity),
        footprint: f.footprint,
        display: displayRef.current,
        field,
        wind: props.layers.wind ? wind : null,
        mode: vm === 'cutaway' ? '3d' : vm === 'section' ? 'section' : 'thermal',
        section: props.section ?? { azimuthDeg: 90, offsetKm: 0 },
        style: plumeStyleRef.current,
        showPlume: props.layers.plume && f.visual.plume !== 'NONE',
        measuredLabel: measuredLabel(f),
        onProfile: (pr) => profileCb.current?.(pr),
        onInfo: (i) => infoCb.current?.(i),
      })
      anomalyRef.current = scene
      scene.ready.then((info) => {
        if (anomalyRef.current !== scene) return
        Object.assign(debugRef.current, {
          origin: { lat: info.lat, lon: info.lon, height: info.height },
          plumeOrigin: props.layers.plume ? { lat: info.lat, lon: info.lon, height: info.height } : null,
          plumeActive: props.layers.plume && vm !== 'thermal',
          windApplied: info.windApplied,
          windToDeg: info.windToDeg,
        })
        setHeightAtOrigin(info.height)
        scene.flyTo()
      })
      return () => {
        scene.dispose()
        if (anomalyRef.current === scene) anomalyRef.current = null
        infoCb.current?.(null)
      }
    }
    const handle = mountGroundPlume(viewer, {
      lat: f.source.lat,
      lon: f.source.lon,
      severity: normaliseSeverity(f.severity),
      intensity: f.visual.intensity,
      footprint: f.footprint,
      measuredLabel: measuredLabel(f),
      cutaway: props.viewMode === 'cutaway',
      wind,
      showWind: props.layers.wind,
      style: plumeStyleRef.current,
      // Only methane has an (illustrative) plume; other pollutants are shown as measured concentration cells only.
      showPlume: props.layers.plume && f.visual.plume !== 'NONE' && ['scientific', 'cutaway'].includes(props.viewMode ?? 'scientific'),
      originLabel: independent
        ? 'PLUME PHOTOGRAPHED HERE · by a sharper satellite (Carbon Mapper)'
        : `DRAWN FOR ILLUSTRATION · square centre, real source unknown${props.result?.historical ? ' · PAST DATA' : ''}`,
    })
    plumeRef.current = handle
    handle.ready.then((info) => {
      if (plumeRef.current !== handle) return
      Object.assign(debugRef.current, {
        origin: { lat: info.lat, lon: info.lon, height: info.height },
        plumeOrigin: props.layers.plume ? { lat: info.lat, lon: info.lon, height: info.height } : null,
        plumeActive: props.layers.plume,
        windApplied: info.windApplied,
        windToDeg: info.windToDeg,
      })
      setHeightAtOrigin(info.height)
    })
    return () => {
      handle.dispose()
      if (plumeRef.current === handle) plumeRef.current = null
    }
  }, [props.selected, props.layers.plume, props.layers.wind, terrainReady, props.result?.historical, props.viewMode, props.section?.azimuthDeg, props.section?.offsetKm, props.anomalyThermal, props.anomalyDisplay?.relief, props.anomalyDisplay?.geology, props.anomalyDisplay?.quality])

  // timeline frame changes update the measured field in place (no remount, the camera stays where it is)
  useEffect(() => {
    if (props.field) anomalyRef.current?.setField(props.field)
  }, [props.field])
  // thermal opacity / style / basemap are applied in place
  useEffect(() => {
    if (props.anomalyDisplay) anomalyRef.current?.setDisplay(props.anomalyDisplay)
  }, [props.anomalyDisplay])

  // ---- camera -----------------------------------------------------------
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !props.result) return
    const f = props.selected
    if (props.cameraTarget === 'aoi' || !f) {
      const b = props.result.location.bounds
      viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(b[0], b[1], b[2], b[3]), duration: 1.8 })
      return
    }
    if (props.cameraTarget === 'footprint') {
      // Orbit the cell centre (a Rectangle destination plus a tilt put the cell, and its plume, below the screen).
      const fp = f.footprint
      const ring = fp.slice(0, -1)
      const cLon = ring.reduce((a, p) => a + p[0], 0) / ring.length
      const cLat = ring.reduce((a, p) => a + p[1], 0) / ring.length
      const halfDiagM = Math.hypot((fp[2][0] - fp[0][0]) * 111_320 * Math.cos((cLat * Math.PI) / 180), (fp[2][1] - fp[0][1]) * 111_320) / 2
      const sphere = new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(cLon, cLat, (heightAtOrigin ?? 0) + 2500), halfDiagM)
      viewer.camera.flyToBoundingSphere(sphere, { offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-38), halfDiagM * 3.4), duration: 1.8 })
      return
    }
    if (anomalyRef.current && isAnomalyView(props.viewMode ?? 'scientific', props.anomalyThermal)) {
      anomalyRef.current.flyTo()
      return
    }
    let cancelled = false
    const go = (h: number) => !cancelled && !viewer.isDestroyed() && flyToGround(viewer, f.source.lat, f.source.lon, h, f.wind.available ? f.wind.direction_from_deg : null)
    if (heightAtOrigin != null) go(heightAtOrigin)
    else if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) go(0)
    else Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [Cesium.Cartographic.fromDegrees(f.source.lon, f.source.lat)]).then(([g]) => go(g.height ?? 0)).catch(() => go(0))
    return () => {
      cancelled = true
    }
    // heightAtOrigin intentionally omitted: it must not re-trigger a flight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.cameraNonce, props.result, props.selected?.ref, props.cameraTarget])

  const toggle2D = () => {
    const viewer = viewerRef.current
    if (!viewer || viewer.scene.mode === Cesium.SceneMode.MORPHING) return
    // Cesium resets the camera to its default view after a morph: remember the point at the
    // centre of the screen and return to it once the morph completes.
    const centre = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(viewer.canvas.clientWidth / 2, viewer.canvas.clientHeight / 2))
    const target = centre ? Cesium.Cartographic.fromCartesian(centre) : viewer.camera.positionCartographic.clone()
    const height = Math.min(8_000_000, Math.max(30_000, viewer.camera.positionCartographic.height * 3))
    const to2D = !is2D
    if (to2D) {
      // hide 3D Tiles before the projection changes; they are restored after returning to 3D
      twoDRef.current = true
      if (buildingsRef.current) buildingsRef.current.show = false
      if (photorealRef.current) photorealRef.current.show = false
      viewer.scene.globe.show = true // Photoreal hides the globe; 2D needs it
    }
    const removeListener = viewer.scene.morphComplete.addEventListener(() => {
      removeListener()
      if (viewer.isDestroyed()) return
      if (!to2D) {
        twoDRef.current = false
        if (photorealRef.current) {
          photorealRef.current.show = true
          viewer.scene.globe.show = false
        }
        if (buildingsRef.current) buildingsRef.current.show = propsRef.current.layers.buildings && !photorealRef.current
      }
      viewer.camera.setView({ destination: Cesium.Cartesian3.fromRadians(target.longitude, target.latitude, height) })
    })
    if (is2D) viewer.scene.morphTo3D(1.2)
    else viewer.scene.morphTo2D(1.2)
    debugRef.current.sceneMode = is2D ? '3D' : '2D'
    setIs2D(!is2D)
  }
  const reset = () => viewerRef.current?.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(78.5, 21, 16_000_000), duration: 1.4 })
  const fullscreen = async () => {
    if (expanded) {
      setExpanded(false)
      return
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (document.fullscreenEnabled && wrap.current) {
        // some embedded browsers neither grant nor reject the request: fall back if it has not taken effect
        await Promise.race([wrap.current.requestFullscreen(), new Promise((r) => setTimeout(r, 1000))])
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
    <div ref={wrap} className={`${expanded ? 'fixed inset-0 z-[80]' : 'relative h-full w-full'} gg-globe ${creditsOn ? 'gg-credits-on' : ''} bg-black`} data-expanded={expanded || undefined}>
      <div ref={host} className="absolute inset-0" data-testid="live-earth" />
      <button
        type="button"
        onClick={() => setCreditsOn((v) => !v)}
        aria-pressed={creditsOn}
        className="absolute bottom-[calc(var(--map-bottom,0px)+8px)] right-[calc(var(--map-right,0px)+8px)] z-20 rounded px-1.5 py-0.5 text-[10px] text-white/55 hover:text-white"
        title="Show map and imagery data attribution"
      >
        {creditsOn ? 'Hide credits' : 'Credits'}
      </button>
      <div className="absolute left-[var(--map-left,8px)] top-[var(--map-top,8px)] z-10 flex flex-wrap gap-1.5 transition-[left] duration-200 max-lg:left-3">
        <div className="glass flex overflow-hidden rounded-xl p-1">
          {MODES.map((m) => (
            <button key={m.id} title={m.id === 'photoreal' && anomalyActive ? 'Photoreal is off in the anomaly views: it hides the terrain that the measured footprint and cells are drawn on' : m.hint} data-mode={m.id} onClick={() => setMode(m.id)}
              disabled={m.id === 'photoreal' && (!ION_TOKEN || anomalyActive)}
              className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors disabled:opacity-30 ${mode === m.id ? 'bg-white text-forest-700 shadow-card' : 'text-muted hover:text-ink'}`}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="glass flex overflow-hidden rounded-xl p-1">
          <button className="rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-mist hover:text-ink" onClick={toggle2D} data-testid="toggle-2d">{is2D ? '3D' : '2D'}</button>
          <button className="rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-mist hover:text-ink" onClick={reset} title="Reset camera">Reset</button>
          <button className="rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-mist hover:text-ink" onClick={fullscreen} title={expanded ? 'Exit expanded view (Esc)' : 'Fullscreen'} data-testid="globe-fullscreen">{expanded ? <X size={14} /> : <Maximize2 size={14} />}</button>
        </div>
      </div>
      {sceneNote && <div className="absolute bottom-3 left-[var(--map-left,8px)] z-10 max-w-[60%] rounded-lg bg-white/90 shadow-glass px-2 py-1 font-mono text-[11px] text-amber-700">{sceneNote}</div>}
      {props.pickMode !== 'none' && (
        <div className="pointer-events-none absolute left-1/2 top-[124px] -translate-x-1/2 rounded-full border border-forest-200 bg-white/90 shadow-glass px-3 py-1 font-mono text-[11px] text-cyan-700">
          {props.pickMode === 'point' ? 'Click the globe to select coordinates' : 'Click two opposite corners to draw an area'}
        </div>
      )}
    </div>
  )
}
