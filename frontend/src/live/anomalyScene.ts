import * as Cesium from 'cesium'
import { rampAt } from './pollutantRamps'
import type { PlumeStyle, PlumeWind } from './groundPlume'
import { mountTerrainBlock, QUALITY, STRATA, type Quality, type TerrainBlockHandle } from './terrainBlock'

// 3D anomaly investigation scene (live workstation and archive 3D view): three views of one selected anomaly on the real
// globe. Redesigned after docs/VISUALIZATION_FAILURE_AUDIT.md (2026-11-21).
//
//  3d       The observed Sentinel-5P footprint (the analysed 27.75 km cell) outlined on lit World Terrain; the measured
//           0.25° grid around it; above the footprint an ILLUSTRATIVE atmospheric volume (13 stacked translucent density
//           slices + faint drifting particles) whose colour is the footprint cell's MEASURED seasonal deviation.
//  section  A geographic transect drawn on the map through the anomaly (any azimuth / offset): the line, km ticks and
//           the measured cells it crosses. The profile (step segments over each crossed cell's footprint span — no
//           interpolation) is returned to the page, which draws it as a chart over the map.
//  thermal  Thermal-style anomaly map of the MEASURED cells (native 0.25° footprints, coloured on the calibrated
//           diverging scale, value labels); an "interpolated" option is available and labelled as such.
//
// QUANTITY: seasonal deviation (ppb) = cell XCH4 − the cell's seasonal baseline (pipeline rule) — the finding's own
// "Deviation". COLOUR: one archive-calibrated diverging scale for every view, frame and investigation
// (`/api/live/visual-calibration`, ±S with S = p99 of |deviation|), through a fixed signed-square-root transfer.
// Nothing below ground is drawn: Sentinel-5P measures a column total.

export type AnomalyMode = '3d' | 'section' | 'thermal'

export interface FieldCell {
  lat: number
  lon: number
  /** seasonal deviation of the cell in ppb (null cells are not passed) */
  v: number
  /** measured XCH4 of the cell (ppb) */
  value?: number | null
}

export interface AnomalyField {
  cells: FieldCell[]
  /** description of the frame, e.g. "30-day median to 2026-11-16" */
  label: string
  /** colour-scale half-range S (ppb) from the archive calibration; identical for every frame and investigation */
  scaleMax: number
  /** false: the wind record does not belong to this frame, so no downwind lean is drawn */
  windApplies?: boolean
}

export interface AnomalyDisplay {
  /** raised terrain block (3D view / Cross-Section): relief exaggeration, strata, quality, heatmap, animation */
  relief: number
  geology: boolean
  quality: Quality
  heatmap: boolean
  animate: boolean
  thermalOpacity: number
  /** measured native cells (default) or the labelled interpolated field */
  thermalStyle: 'cells' | 'interpolated'
  basemap: 'satellite' | 'dark'
}
export const DEFAULT_DISPLAY: AnomalyDisplay = { relief: 3, geology: true, quality: 'balanced', heatmap: true, animate: true, thermalOpacity: 0.85, thermalStyle: 'cells', basemap: 'satellite' }

export interface SectionSpec {
  /** azimuth of the transect, degrees from north (0 = S–N line, 90 = W–E line) */
  azimuthDeg: number
  /** offset of the transect from the anomaly, km (perpendicular to the line) */
  offsetKm: number
}

export interface TransectSegment {
  fromKm: number
  toKm: number
  v: number
  value: number | null
  own: boolean
}
export interface SectionProfile {
  azimuthDeg: number
  offsetKm: number
  lengthKm: number
  /** distance (km along the line) of the anomaly's projection */
  anomalyKm: number
  segments: TransectSegment[]
  scaleMax: number
}

export interface AnomalySceneInfo {
  mode: AnomalyMode
  subsurface: false
  clipping: 'none'
  sprites: number
  activeSprites: number
  layers: number
  fieldCells: number
  gridCells: number
  cellsDrawn: number
  scaleMax: number
  fieldMin: number | null
  fieldMax: number | null
  halfPeakAreaKm2: number | null
  contourSegments: number
  transect: { segments: number; lengthKm: number } | null
  marker: { lat: number; lon: number; height: number } | null
  beamTop: number | null
  footprint: number[][]
  plumeCentroid: { lat: number; lon: number } | null
  siteDeviation: number | null
  plumeIntensity: number
  thermalStyle: AnomalyDisplay['thermalStyle']
  thermalOpacity: number
  basemap: AnomalyDisplay['basemap']
  labels: number
  rasters: number
  block: { widthKm: number; lift: number; relief: number; gridVertices: number; walls: number; imagery: 'esri' | 'none'; geology: boolean; topAtSite: number; groundAtSite: number; annotations: number } | null
  quality: Quality
}

export interface AnomalySceneOptions {
  lat: number
  lon: number
  ref: string
  severity: string
  footprint: number[][]
  field: AnomalyField
  wind: PlumeWind | null
  mode: AnomalyMode
  section: SectionSpec
  display?: AnomalyDisplay
  style?: PlumeStyle
  showPlume: boolean
  measuredLabel?: string
  onProfile?: (p: SectionProfile) => void
  onInfo?: (i: AnomalySceneInfo) => void
}

export interface AnomalySceneHandle {
  ready: Promise<{ lat: number; lon: number; height: number; windApplied: boolean; windToDeg: number | null }>
  setField: (f: AnomalyField) => void
  setStyle: (s: PlumeStyle) => void
  setDisplay: (d: AnomalyDisplay) => void
  info: () => AnomalySceneInfo
  flyTo: () => void
  dispose: () => void
}

/** Fixed transfer from seasonal deviation (ppb) to [-1, 1]: signed square root on ±S, clipped. Same everywhere. */
export function normDeviation(v: number, S: number): number {
  const s = Math.max(1e-6, S)
  return Math.sign(v) * Math.sqrt(Math.min(Math.abs(v), s) / s)
}
/** ppb value at a normalised position t ∈ [-1, 1] (inverse of normDeviation), for legend ticks. */
export const devAt = (t: number, S: number) => Math.sign(t) * t * t * S

const SIGMA_M = 14_000
const FIELD_R = 60_000
const MIX_M = 2_000
const VEX = 14 // illustrative vertical exaggeration of the 2 km mixing layer (labelled in the scene)
const TOP = MIX_M * VEX
const SLICE_PX = 112
const SEC_W = 40_000

// ------------------------------------------------------------------------------------------------ noise & colour
function hash(n: number) {
  const s = Math.sin(n * 127.1) * 43758.5453
  return s - Math.floor(s)
}
function noise2(x: number, y: number) {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  const u = xf * xf * (3 - 2 * xf)
  const v = yf * yf * (3 - 2 * yf)
  const h = (a: number, b: number) => hash(a * 57 + b * 113)
  return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v
}
function fbm(x: number, y: number, oct = 4) {
  let a = 0.5
  let s = 0
  let f = 1
  for (let i = 0; i < oct; i++) {
    s += a * noise2(x * f, y * f)
    f *= 2.03
    a *= 0.5
  }
  return s / (1 - 0.5 ** oct)
}
function rng(seed: number) {
  let t = seed >>> 0
  return () => {
    t += 0x6d2b79f5
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}
const seedOf = (s: string) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261)

const luts: Record<string, Cesium.Color[]> = {}
function ramp(name: 'plume3d' | 'devpos' | 'devneg' | 'thermalRainbow' | 'inferno', t: number): Cesium.Color {
  let l = luts[name]
  if (!l) {
    l = []
    for (let i = 0; i < 256; i++) l.push(Cesium.Color.fromCssColorString(rampAt(name, i / 255)))
    luts[name] = l
  }
  return l[Math.max(0, Math.min(255, Math.round(t * 255)))]
}
/** Deviation colour on the calibrated transfer: above the seasonal baseline the thermal-style ramp (blue → red); at or
 * below the baseline a dark navy whose opacity grows with |deviation|. Same mapping in every view. */
const BELOW_BASELINE = Cesium.Color.fromCssColorString('#0b1a33') // parsed once (was parsed per pixel on the block top)
export function deviationColor(v: number, S: number): Cesium.Color {
  const t = normDeviation(v, S)
  return t > 0 ? ramp('inferno', 0.22 + 0.78 * t) : BELOW_BASELINE
}
export function deviationRGBA(v: number, S: number): [number, number, number, number] {
  const t = normDeviation(v, S)
  const c = deviationColor(v, S)
  return [c.red * 255, c.green * 255, c.blue * 255, t > 0 ? 0.06 + 0.34 * t * t : 0.05 + 0.1 * -t]
}

// ------------------------------------------------------------------------------------------------ textures
let puffDataUrl: string | null = null
function puffUrl(): string {
  if (puffDataUrl) return puffDataUrl
  const n = 64
  const c = document.createElement('canvas')
  c.width = c.height = n
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(n, n)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const r = Math.hypot(x / (n - 1) - 0.5, y / (n - 1) - 0.5) * 2
      const body = fbm(x / 11 + 3, y / 11 + 7, 3)
      const a = Math.pow(Math.max(0, 1 - r), 2.2) * (0.6 + 0.4 * body)
      const i = (y * n + x) * 4
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255
      img.data[i + 3] = Math.round(255 * a)
    }
  ctx.putImageData(img, 0, 0)
  puffDataUrl = c.toDataURL('image/png')
  return puffDataUrl
}

let pin: HTMLCanvasElement | null = null
function pinTexture(): HTMLCanvasElement {
  if (pin) return pin
  const w = 48
  const h = 70
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.fillStyle = 'rgba(0,0,0,0.35)'
  ctx.beginPath()
  ctx.ellipse(24, 66, 8, 2.6, 0, 0, Math.PI * 2)
  ctx.fill()
  const g = ctx.createLinearGradient(6, 3, 42, 46)
  g.addColorStop(0, '#ff6b6b')
  g.addColorStop(0.55, '#e11d27')
  g.addColorStop(1, '#8f0f17')
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.moveTo(24, 65)
  ctx.bezierCurveTo(19, 53, 4, 39, 4, 23)
  ctx.arc(24, 23, 20, Math.PI, 0)
  ctx.bezierCurveTo(44, 39, 29, 53, 24, 65)
  ctx.closePath()
  ctx.fill()
  ctx.lineWidth = 1.6
  ctx.strokeStyle = 'rgba(255,255,255,0.85)'
  ctx.stroke()
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.arc(24, 23, 7.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#e11d27'
  ctx.beginPath()
  ctx.arc(24, 23, 3.4, 0, Math.PI * 2)
  ctx.fill()
  pin = c
  return c
}

// ------------------------------------------------------------------------------------------------ helpers
function contourSegments(grid: Float32Array, nx: number, ny: number, level: number): [number, number, number, number][] {
  const segs: [number, number, number, number][] = []
  const at = (i: number, j: number) => grid[j * nx + i]
  const lerp = (a: number, b: number) => (level - a) / (b - a || 1e-9)
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = at(i, j)
      const b = at(i + 1, j)
      const c = at(i + 1, j + 1)
      const d = at(i, j + 1)
      if (![a, b, c, d].every(Number.isFinite)) continue
      const idx = (a >= level ? 8 : 0) | (b >= level ? 4 : 0) | (c >= level ? 2 : 0) | (d >= level ? 1 : 0)
      if (idx === 0 || idx === 15) continue
      const top: [number, number] = [i + lerp(a, b), j]
      const right: [number, number] = [i + 1, j + lerp(b, c)]
      const bottom: [number, number] = [i + lerp(d, c), j + 1]
      const left: [number, number] = [i, j + lerp(a, d)]
      const pairs: Record<number, [number, number][][]> = {
        1: [[left, bottom]], 2: [[bottom, right]], 3: [[left, right]], 4: [[top, right]], 5: [[left, top], [bottom, right]],
        6: [[top, bottom]], 7: [[left, top]], 8: [[left, top]], 9: [[top, bottom]], 10: [[top, right], [left, bottom]],
        11: [[top, right]], 12: [[left, right]], 13: [[bottom, right]], 14: [[left, bottom]],
      }
      for (const [p, q] of pairs[idx] ?? []) segs.push([p[0], p[1], q[0], q[1]])
    }
  return segs
}

async function sampleHeights(viewer: Cesium.Viewer, ll: [number, number][], fallback: number): Promise<number[]> {
  if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) return ll.map(() => fallback)
  try {
    const s = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, ll.map(([lo, la]) => Cesium.Cartographic.fromDegrees(lo, la)))
    return s.map((c) => (Number.isFinite(c.height) ? c.height : fallback))
  } catch {
    return ll.map(() => fallback)
  }
}

/** Outlined text without a background box (partly off-screen background boxes can render detached). */
const label = (text: string, o: Partial<Cesium.LabelGraphics.ConstructorOptions> = {}): Cesium.LabelGraphics.ConstructorOptions => ({
  text,
  font: '500 10.5px Inter, system-ui, sans-serif',
  fillColor: Cesium.Color.fromCssColorString('#e2e8f0'),
  style: Cesium.LabelStyle.FILL_AND_OUTLINE,
  outlineColor: Cesium.Color.fromCssColorString('#020617').withAlpha(0.9),
  outlineWidth: 3,
  disableDepthTestDistance: Number.POSITIVE_INFINITY,
  ...o,
})

// ------------------------------------------------------------------------------------------------ scene
export function mountAnomalyScene(viewer: Cesium.Viewer, opts: AnomalySceneOptions): AnomalySceneHandle {
  const scene = viewer.scene
  const fieldPrims: (Cesium.Primitive | Cesium.GroundPrimitive | Cesium.GroundPolylinePrimitive)[] = []
  const entities: Cesium.Entity[] = []
  const fieldEntities: Cesium.Entity[] = []
  const sliceEntities: Cesium.Entity[] = []
  let sprites: Cesium.BillboardCollection | null = null
  let disposed = false
  let field = opts.field
  let display: AnomalyDisplay = { ...DEFAULT_DISPLAY, ...(opts.display ?? {}) }
  let style: PlumeStyle = opts.style ?? { opacity: 1, density: 1 }
  let height = 0
  let removeTick: (() => void) | null = null
  let restore: (() => void) | null = null
  let imageryBase: { layer: Cesium.ImageryLayer; b: number; c: number; s: number } | null = null

  const mLat = 111_320
  const mLon = 111_320 * Math.cos((opts.lat * Math.PI) / 180)
  const toLL = (x: number, y: number): [number, number] => [opts.lon + x / mLon, opts.lat + y / mLat]
  const toXY = (lat: number, lon: number): [number, number] => [(lon - opts.lon) * mLon, (lat - opts.lat) * mLat]

  const ring = (opts.footprint?.length >= 4 ? opts.footprint : [
    [opts.lon - 0.125, opts.lat - 0.125], [opts.lon + 0.125, opts.lat - 0.125], [opts.lon + 0.125, opts.lat + 0.125], [opts.lon - 0.125, opts.lat + 0.125], [opts.lon - 0.125, opts.lat - 0.125],
  ]).map(([lo, la]) => [lo, la])
  const open = ring.slice(0, -1).map(([lo, la]) => toXY(la, lo))
  const fcx = open.reduce((a, p) => a + p[0], 0) / open.length
  const fcy = open.reduce((a, p) => a + p[1], 0) / open.length
  const hFoot = (Math.max(...open.map((p) => Math.abs(p[0] - fcx))) + Math.max(...open.map((p) => Math.abs(p[1] - fcy)))) / 2
  const cellDegLon = Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]))
  const cellDegLat = Math.max(...ring.map((p) => p[1])) - Math.min(...ring.map((p) => p[1]))

  const q = QUALITY[display.quality ?? 'balanced']
  const N_LAYERS = q.slices
  const N_SPRITES = q.particles
  let block: TerrainBlockHandle | null = null
  let liftAt = 0 // block top above the terrain at the anomaly (m); the plume, pin and labels stand on the block
  let topAt: ((lon: number, lat: number) => number) | null = null
  const blockEntities: Cesium.Entity[] = []
  const info: AnomalySceneInfo = {
    mode: opts.mode, subsurface: false, clipping: 'none', sprites: 0, activeSprites: 0, layers: 0, fieldCells: 0, gridCells: 0,
    cellsDrawn: 0, scaleMax: field.scaleMax, fieldMin: null, fieldMax: null, halfPeakAreaKm2: null, contourSegments: 0, transect: null,
    marker: null, beamTop: null, footprint: ring, plumeCentroid: null, siteDeviation: null, plumeIntensity: 0,
    thermalStyle: display.thermalStyle, thermalOpacity: display.thermalOpacity, basemap: display.basemap, labels: 0, rasters: 0,
    block: null, quality: display.quality ?? 'balanced',
  }

  const wind = opts.wind
  const windTo = wind ? (wind.directionFromDeg + 180) % 360 : null
  const wE = windTo != null ? Math.sin(Cesium.Math.toRadians(windTo)) : 0
  const wN = windTo != null ? Math.cos(Cesium.Math.toRadians(windTo)) : 1
  const leanOf = (applies: boolean) => (wind && applies ? Math.min(16_000, wind.speedMs * 2_400) : 0)
  const leanNow = () => leanOf(field.windApplies !== false)

  const viewHeading = (() => {
    if (opts.mode !== '3d' || windTo == null) return 0 // north up
    const a = (windTo + 90) % 360
    const b = (windTo + 270) % 360
    const off = (h: number) => Math.min(h, 360 - h)
    return off(a) <= off(b) ? a : b
  })()
  // transect frame: d = along the line, n = perpendicular (offset direction)
  const az = Cesium.Math.toRadians(opts.section.azimuthDeg)
  const dx = Math.sin(az)
  const dy = Math.cos(az)
  const nx = dy
  const ny = -dx
  const off = opts.section.offsetKm * 1000

  // ---- measured field -------------------------------------------------------------------------------------------------
  let cellXY: { x: number; y: number; v: number; lat: number; lon: number; value?: number | null }[] = []
  let c0 = 0
  const prepField = () => {
    cellXY = field.cells.map((c) => {
      const [x, y] = toXY(c.lat, c.lon)
      return { x, y, v: c.v, lat: c.lat, lon: c.lon, value: c.value }
    })
    info.fieldCells = field.cells.length
    info.scaleMax = field.scaleMax
    const own = cellXY.reduce<{ d: number; v: number } | null>((best, c) => {
      const d = Math.hypot(c.x - fcx, c.y - fcy)
      return d < 6_000 && (!best || d < best.d) ? { d, v: c.v } : best
    }, null)
    info.siteDeviation = own ? Math.round(own.v * 1000) / 1000 : null
    // volume intensity: the footprint cell's measured seasonal deviation on the calibrated transfer (positive only)
    c0 = own ? Math.max(0, normDeviation(own.v, field.scaleMax)) : 0
    info.plumeIntensity = Math.round(c0 * 1000) / 1000
  }
  const sample = (x: number, y: number) => {
    let sw = 0
    let s = 0
    for (const c of cellXY) {
      const w = Math.exp(-((c.x - x) ** 2 + (c.y - y) ** 2) / (2 * SIGMA_M * SIGMA_M))
      sw += w
      s += w * c.v
    }
    return { v: sw > 1e-9 ? s / sw : 0, cover: Math.min(1, sw / 0.55) }
  }
  prepField()

  // ---- illustrative volume (centred on the footprint) -------------------------------------------------------------------
  const shiftAt = (zf: number, lean = leanNow()): [number, number] => {
    const L = lean * Math.pow(zf, 1.15)
    return [wE * L, wN * L]
  }
  const densityRel = (x: number, y: number, z: number, lean = leanNow()) => {
    const zf = Math.max(0, Math.min(1, z / TOP))
    const [sx, sy] = shiftAt(zf, lean)
    const px = x - fcx - sx
    const py = y - fcy - sy
    const windy = lean > 0
    const along = windy ? px * wE + py * wN : px
    const cross = windy ? -px * wN + py * wE : py
    const s = 1 - 0.42 * Math.pow(zf, 0.9)
    const e = windy ? 1 + 0.9 * zf : 1
    const u = along / (hFoot * 1.02 * s * e)
    const v = cross / (hFoot * 1.02 * s)
    const r = Math.sqrt(u * u + v * v)
    const P = Math.exp(-Math.pow(r, 2.6))
    const T = fbm(x / 6_000 + zf * 1.7 + 13, y / 6_000 - zf * 1.1, 4)
    const F = fbm(x / 1_900 + 3 + zf * 3, y / 1_900 - zf * 2, 3)
    const V = Math.exp(-Math.pow(zf / 0.68, 1.6))
    const billow = Math.pow(T, 1.4 + 0.8 * zf) * 1.55
    return Math.min(1, P * V * (0.22 + billow) * (0.7 + 0.45 * F))
  }
  const sliceHeights = Array.from({ length: N_LAYERS }, (_, k) => 90 + Math.pow(k / (N_LAYERS - 1), 1.4) * TOP * 0.45)
  const sliceCache = new Map<number, { z: number; zf: number; R: number; cx: number; cy: number; d: Float32Array; box: { i0: number; i1: number; j0: number; j1: number } | null }[]>()
  // One slice set (entities + their canvases) per wind lean, kept for the scene's life. Playback alternates between the
  // archive frames (no wind → lean 0) and the latest frame (lean from the modelled wind); destroying and rebuilding the
  // entities on every flip created new Materials and linked new shader programs (profiled on the RTX 3050). Now the
  // inactive set is only hidden (a per-instance show attribute, no re-batch, no compile).
  interface SliceSet { ents: Cesium.Entity[]; imgs: HTMLCanvasElement[]; op: number }
  const sliceSets = new Map<number, SliceSet>()
  let sliceSetsLift = -1
  const clearSlices = () => {
    sliceEntities.forEach((e) => viewer.entities.remove(e))
    sliceEntities.length = 0
    sliceSets.clear()
  }
  const showSliceSet = (lean: number | null) => {
    for (const [l, set] of sliceSets) for (const e of set.ents) e.show = l === lean
  }
  // Measured on an RTX 3050 laptop (docs/HARDWARE_PERFORMANCE.md): the 3D view was GPU-bound (3D engine ~100 %) and
  // timeline playback hitched on every frame change. Two fixes that keep the image identical:
  //  * each slice texture/rectangle is cropped to the extent where the density is visible (no fully transparent
  //    fragments are rasterised: fewer overdrawn pixels for the 13 stacked translucent layers);
  //  * the slices are rebuilt only when the rendered intensity changes by at least 1/32 (quantised), the lean or the
  //    display style changes — consecutive timeline frames with the same quantised intensity reuse the textures.
  let lastSliceKey = ''
  const drawSlices = () => {
    const op = Math.max(0, Math.min(1, style.opacity))
    const layerA = 0.4 * Math.max(0.3, Math.min(1.4, style.density))
    const cq = Math.round(c0 * 32) / 32
    const lean = leanNow()
    const key = `${opts.showPlume && opts.mode === '3d' && cq > 0}|${cq}|${lean}|${op}|${layerA}|${Math.round(liftAt)}`
    if (key === lastSliceKey) return
    lastSliceKey = key
    if (!opts.showPlume || opts.mode !== '3d' || cq <= 0) {
      showSliceSet(null)
      info.layers = 0
      return
    }
    const n = SLICE_PX
    const grids = gridsFor(lean)
    if (sliceSetsLift !== liftAt) {
      clearSlices()
      sliceSetsLift = liftAt
    }
    let set = sliceSets.get(lean)
    const rebuild = !set
    if (!set) {
      set = { ents: [], imgs: [], op: 1 }
      sliceSets.set(lean, set)
    }
    const cur = set
    showSliceSet(lean)
    let k = 0
    info.layers = 0
    for (const { z, zf, R, cx, cy, d: grid, box } of grids) {
      if (!box) continue
      const bw = box.i1 - box.i0 + 1
      const bh = box.j1 - box.j0 + 1
      const cv = document.createElement('canvas')
      cv.width = bw
      cv.height = bh
      const ctx = cv.getContext('2d')!
      const img = ctx.createImageData(bw, bh)
      for (let j = box.j0; j <= box.j1; j++)
        for (let i = box.i0; i <= box.i1; i++) {
          const d = grid[j * n + i]
          if (d < 0.015) continue
          const col = ramp('inferno', 0.18 + 0.8 * Math.min(1, d * cq * 1.05))
          const lit = Math.min(1.25, 0.78 + 0.32 * zf + 0.18 * d)
          const q = ((j - box.j0) * bw + (i - box.i0)) * 4
          img.data[q] = Math.min(255, col.red * 255 * lit)
          img.data[q + 1] = Math.min(255, col.green * 255 * lit)
          img.data[q + 2] = Math.min(255, col.blue * 255 * lit)
          img.data[q + 3] = Math.round(255 * Math.min(0.62, layerA * Math.pow(d, 1.1) * (0.7 + 0.3 * cq)))
        }
      ctx.putImageData(img, 0, 0)
      cur.imgs[k] = cv
      cur.op = op
      if (rebuild) {
        // cropped rectangle: pixel (i, j) spans [cx − R + i·2R/n, …] east and [cy + R − j·2R/n, …] north
        const px = (2 * R) / n
        const [w, s0] = toLL(cx - R + box.i0 * px, cy + R - (box.j1 + 1) * px)
        const [e, nn] = toLL(cx - R + (box.i1 + 1) * px, cy + R - box.j0 * px)
        const ent = viewer.entities.add({
          rectangle: {
            coordinates: Cesium.Rectangle.fromDegrees(w, s0, e, nn),
            height: height + liftAt + z,
            // one Material per slice for its whole life: texture and opacity arrive through callbacks, so a timeline frame
            // change only updates uniforms (a new Material would get new uniform names and recompile the shaders)
            material: new Cesium.ImageMaterialProperty({
              image: new Cesium.CallbackProperty(((idx: number) => () => cur.imgs[idx])(k), false) as unknown as Cesium.Property,
              transparent: true,
              color: new Cesium.CallbackProperty((_t, res) => Cesium.Color.clone(Cesium.Color.WHITE, res).withAlpha(cur.op, res), false) as unknown as Cesium.Property,
            }),
          },
        })
        cur.ents.push(ent)
        sliceEntities.push(ent)
      }
      k++
      info.layers += 1
    }
    // pre-compute the other lean's density grids in idle time, so the first flip during playback has no CPU stall
    if (lean > 0 && !sliceCache.has(0)) idle(() => { if (!disposed) gridsFor(0) })
    else if (lean === 0 && wind && !sliceCache.has(leanOf(true))) idle(() => { if (!disposed) gridsFor(leanOf(true)) })
  }
  const idle = (f: () => void) => {
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
    if (ric) ric(f, { timeout: 4000 })
    else setTimeout(f, 300)
  }
  const gridsFor = (lean: number) => {
    const n = SLICE_PX
    let grids = sliceCache.get(lean)
    if (!grids) {
      grids = sliceHeights.map((z) => {
        const zf = z / TOP
        const [sx, sy] = shiftAt(zf, lean)
        const R = hFoot * 2.3 * (lean > 0 ? 1 + 0.9 * zf : 1)
        const cx = fcx + sx
        const cy = fcy + sy
        const d = new Float32Array(n * n)
        let i0 = n, i1 = -1, j0 = n, j1 = -1
        for (let j = 0; j < n; j++)
          for (let i = 0; i < n; i++) {
            const v = densityRel(cx - R + ((i + 0.5) / n) * 2 * R, cy + R - ((j + 0.5) / n) * 2 * R, z, lean)
            d[j * n + i] = v
            if (v >= 0.015) {
              if (i < i0) i0 = i
              if (i > i1) i1 = i
              if (j < j0) j0 = j
              if (j > j1) j1 = j
            }
          }
        return { z, zf, R, cx, cy, d, box: i1 >= 0 ? { i0, i1, j0, j1 } : null }
      })
      sliceCache.set(lean, grids)
    }
    return grids
  }

  interface Sprite { x: number; y: number; z: number; d: number; phase: number; rate: number; size: number; rot: number; on: boolean }
  let spriteData: Sprite[] = []
  const spriteCache = new Map<number, { data: Sprite[]; centroid: { lat: number; lon: number } | null }>()
  const buildSprites = () => {
    const hit = spriteCache.get(leanNow())
    if (hit) {
      spriteData = hit.data
      info.activeSprites = c0 > 0 ? hit.data.filter((s) => s.on).length : 0
      info.plumeCentroid = hit.centroid
      return
    }
    const r = rng(seedOf(opts.ref))
    const out: Sprite[] = []
    const box = hFoot * 2.4
    let sx = 0
    let sy = 0
    let sn = 0
    for (let i = 0; i < N_SPRITES; i++) {
      let s: Sprite | null = null
      for (let k = 0; k < 30 && !s; k++) {
        // illustrative column: radius grows with height (base ≈ ¼ footprint, top ≈ footprint), Gaussian across it
        const zf = Math.pow(r(), 0.9)
        const z = zf * TOP
        const [shx, shy] = shiftAt(zf)
        const R = hFoot * (0.22 + 0.85 * Math.pow(zf, 0.8))
        const a = r() * Math.PI * 2
        const rr = Math.sqrt(-2 * Math.log(Math.max(1e-6, r()))) * 0.5 * R
        const tw = 0.6 + 0.8 * fbm(Math.cos(a) * 1.3 + zf * 3, Math.sin(a) * 1.3 - zf * 2, 3) // billowing outline
        const x = fcx + shx + Math.cos(a) * rr * tw
        const y = fcy + shy + Math.sin(a) * rr * tw
        const radial = Math.exp(-((rr * tw) ** 2) / (2 * (0.55 * R) ** 2))
        const d = Math.min(1, radial * (1 - 0.75 * zf) + 0.08)
        void box
        s = { x, y, z, d, phase: r(), rate: 1 / (22 + r() * 26), size: (1_100 + r() * 1_600) * (0.7 + 1.4 * zf), rot: r() * Math.PI * 2, on: true }
        if (z < 900) {
          sx += x
          sy += y
          sn++
        }
      }
      out.push(s ?? { x: 0, y: 0, z: 0, d: 0, phase: 0, rate: 0, size: 0, rot: 0, on: false })
    }
    spriteData = out
    info.activeSprites = c0 > 0 ? out.filter((s) => s.on).length : 0
    info.plumeCentroid = sn ? (() => {
      const [lo, la] = toLL(sx / sn, sy / sn)
      return { lat: la, lon: lo }
    })() : null
    spriteCache.set(leanNow(), { data: out, centroid: info.plumeCentroid })
  }

  // ---- ground layers -----------------------------------------------------------------------------------------------------
  const clearField = () => {
    fieldPrims.forEach((p) => {
      if (!p.isDestroyed()) scene.primitives.remove(p)
    })
    fieldPrims.length = 0
    fieldEntities.forEach((e) => viewer.entities.remove(e))
    fieldEntities.length = 0
  }
  const cellRect = (c: { lat: number; lon: number }) =>
    Cesium.Rectangle.fromDegrees(c.lon - cellDegLon / 2, c.lat - cellDegLat / 2, c.lon + cellDegLon / 2, c.lat + cellDegLat / 2)
  const polyPrim = (segments: { pts: Cesium.Cartesian3[]; color: Cesium.Color; width: number }[]) => {
    if (!segments.length) return
    const p = new Cesium.GroundPolylinePrimitive({
      geometryInstances: segments.map((s) => new Cesium.GeometryInstance({
        geometry: new Cesium.GroundPolylineGeometry({ positions: s.pts, width: s.width }),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(s.color) },
      })),
      appearance: new Cesium.PolylineColorAppearance(),
      asynchronous: true,
    })
    scene.primitives.add(p)
    fieldPrims.push(p)
  }
  const cellOutline = (c: { lat: number; lon: number }) => {
    const r = cellRect(c)
    return [[r.west, r.south], [r.east, r.south], [r.east, r.north], [r.west, r.north], [r.west, r.south]].map(([a, b]) => Cesium.Cartesian3.fromRadians(a, b))
  }
  const applyBasemap = () => {
    if (!imageryBase || imageryBase.layer.isDestroyed()) return
    const L = imageryBase.layer
    // full-clarity imagery; only the explicit "overlay only" option darkens it
    const dark = opts.mode === 'thermal' && display.basemap === 'dark'
    L.brightness = dark ? 0.3 : imageryBase.b
    L.contrast = dark ? 1.1 : imageryBase.c
    L.saturation = dark ? 0 : imageryBase.s
  }

  let gridKey = ''
  const drawField = () => {
    if (disposed || viewer.isDestroyed()) return
    if (opts.mode === '3d') {
      // the 3D view's ground layer is the measured grid outline only: unchanged cell set → keep the primitive
      const key = field.cells.map((c) => `${c.lat.toFixed(4)},${c.lon.toFixed(4)}`).sort().join(';')
      const vs3 = cellXY.map((c) => c.v)
      info.fieldMin = vs3.length ? Math.min(...vs3) : null
      info.fieldMax = vs3.length ? Math.max(...vs3) : null
      info.gridCells = field.cells.length
      // the outline primitive depends only on WHICH cells exist (not their values or the frame label): rebuilding it on
      // every timeline frame created a new GroundPolylinePrimitive and linked new shader programs (profiled on the
      // RTX 3050: getProgramParameter ≈ 215 ms per 7 s of 4× playback). Unchanged cell set → only the block top repaints.
      const key2 = `${key}|${display.heatmap}`
      if (key2 === gridKey && fieldPrims.length) {
        block?.setHeatmap(blockCells(), display.heatmap)
        return
      }
      gridKey = key2
    }
    clearField()
    info.thermalStyle = display.thermalStyle
    info.thermalOpacity = display.thermalOpacity
    info.basemap = display.basemap
    info.cellsDrawn = 0
    info.rasters = 0
    info.contourSegments = 0
    info.halfPeakAreaKm2 = null
    applyBasemap()
    const S = Math.max(1, field.scaleMax)
    const vs = cellXY.map((c) => c.v)
    info.fieldMin = vs.length ? Math.min(...vs) : null
    info.fieldMax = vs.length ? Math.max(...vs) : null
    if (opts.mode === '3d') {
      // the measured cells are painted on the raised block's top (block.setHeatmap); outside the block: faint outlines
      polyPrim(field.cells.filter((c) => !inBlock(c)).map((c) => ({ pts: cellOutline(c), color: Cesium.Color.WHITE.withAlpha(0.14), width: 1 })))
      info.gridCells = field.cells.length
      block?.setHeatmap(blockCells(), display.heatmap)
      return
    }
    if (opts.mode === 'section') {
      polyPrim(field.cells.filter((c) => !inBlock(c)).map((c) => ({ pts: cellOutline(c), color: Cesium.Color.WHITE.withAlpha(0.12), width: 1 })))
      info.gridCells = field.cells.length
      block?.setHeatmap(blockCells(), display.heatmap)
      drawTransect()
      return
    }
    // ---- THERMAL MAP: measured cells on the calibrated diverging scale ----
    const op = Math.max(0.1, Math.min(1, display.thermalOpacity))
    if (display.thermalStyle === 'cells') {
      for (const c of field.cells) {
        const t = Math.abs(normDeviation(c.v, S))
        fieldEntities.push(viewer.entities.add({
          rectangle: {
            coordinates: cellRect(c),
            material: Cesium.Color.clone(deviationColor(c.v, S)).withAlpha(op * (0.22 + 0.7 * t)),
            classificationType: Cesium.ClassificationType.TERRAIN,
          },
        }))
        info.cellsDrawn++
      }
      polyPrim(field.cells.map((c) => ({ pts: cellOutline(c), color: Cesium.Color.fromCssColorString('#0b1220').withAlpha(0.55), width: 1.2 })))
    } else {
      // labelled INTERPOLATED option (Gaussian between cell centres); measured cell values stay labelled on top
      const px = 256
      const cv = document.createElement('canvas')
      cv.width = cv.height = px
      const ctx = cv.getContext('2d')!
      const img = ctx.createImageData(px, px)
      for (let j = 0; j < px; j++)
        for (let i = 0; i < px; i++) {
          const f = sample(-FIELD_R + ((i + 0.5) / px) * 2 * FIELD_R, FIELD_R - ((j + 0.5) / px) * 2 * FIELD_R)
          const col = deviationColor(f.v, S)
          const t = Math.abs(normDeviation(f.v, S))
          const k = (j * px + i) * 4
          img.data[k] = col.red * 255
          img.data[k + 1] = col.green * 255
          img.data[k + 2] = col.blue * 255
          img.data[k + 3] = Math.round(255 * op * Math.min(1, Math.max(0, (f.cover - 0.3) / 0.4)) * (0.2 + 0.7 * t))
        }
      ctx.putImageData(img, 0, 0)
      const [w, s] = toLL(-FIELD_R, -FIELD_R)
      const [e, n] = toLL(FIELD_R, FIELD_R)
      fieldEntities.push(viewer.entities.add({
        rectangle: { coordinates: Cesium.Rectangle.fromDegrees(w, s, e, n), material: new Cesium.ImageMaterialProperty({ image: cv, transparent: true }), classificationType: Cesium.ClassificationType.TERRAIN },
      }))
      info.rasters = 1
      // half-peak contour of the interpolated field (positive peak)
      const peak = Math.max(0, ...vs)
      if (peak > 0) {
        const g = 100
        const grid = new Float32Array(g * g)
        for (let j = 0; j < g; j++)
          for (let i = 0; i < g; i++) {
            const s2 = sample(-FIELD_R + (i / (g - 1)) * 2 * FIELD_R, FIELD_R - (j / (g - 1)) * 2 * FIELD_R)
            grid[j * g + i] = s2.cover > 0.5 ? s2.v : Number.NaN
          }
        const toPos = (gi: number, gj: number) => Cesium.Cartesian3.fromDegrees(...toLL(-FIELD_R + (gi / (g - 1)) * 2 * FIELD_R, FIELD_R - (gj / (g - 1)) * 2 * FIELD_R))
        const segs = contourSegments(grid, g, g, peak / 2)
        polyPrim(segs.map(([a, b, c, d]) => ({ pts: [toPos(a, b), toPos(c, d)], color: Cesium.Color.fromCssColorString('#fff7e6'), width: 2 })))
        info.contourSegments = segs.length
        let cnt = 0
        for (let gy = -FIELD_R; gy < FIELD_R; gy += 1000)
          for (let gx = -FIELD_R; gx < FIELD_R; gx += 1000) {
            const s3 = sample(gx + 500, gy + 500)
            if (s3.cover > 0.5 && s3.v >= peak / 2) cnt++
          }
        info.halfPeakAreaKm2 = cnt
      }
    }
    // measured value of every cell, readable
    let nl = 0
    for (const c of cellXY) {
      const own = Math.hypot(c.x - fcx, c.y - fcy) < 6_000
      fieldEntities.push(viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(c.lon, c.lat, height + 30),
        label: label(`${c.v > 0 ? '+' : ''}${c.v.toFixed(1)}`, {
          font: `${own ? 700 : 600} ${own ? 12.5 : 11.5}px Inter, system-ui, sans-serif`,
          fillColor: Cesium.Color.WHITE,
          outlineWidth: 4,
          pixelOffset: own ? new Cesium.Cartesian2(0, 16) : new Cesium.Cartesian2(0, 0),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 420_000),
        }),
      }))
      nl++
    }
    info.labels = nl
    ;(window as unknown as { __gaspThermalField?: unknown }).__gaspThermalField = {
      cells: field.cells.length, min: info.fieldMin, max: info.fieldMax, scaleMax: S, quantity: 'seasonal deviation (ppb)',
      frame: field.label, style: display.thermalStyle, opacity: op, basemap: display.basemap, cellsDrawn: info.cellsDrawn, rasters: info.rasters,
    }
  }

  // ---- transect (section mode) ------------------------------------------------------------------------------------------
  const transectProfile = (): SectionProfile => {
    // step segments: for each sample along the line, the measured cell whose footprint contains it (or a gap)
    const step = 500
    const segs: TransectSegment[] = []
    let cur: TransectSegment | null = null
    let curKey = ''
    for (let s = -SEC_W; s <= SEC_W; s += step) {
      const x = nx * off + dx * s
      const y = ny * off + dy * s
      const [lo, la] = toLL(x, y)
      const cell = field.cells.find((c) => Math.abs(c.lon - lo) <= cellDegLon / 2 && Math.abs(c.lat - la) <= cellDegLat / 2)
      const key = cell ? `${cell.lat},${cell.lon}` : ''
      if (key !== curKey) {
        if (cur) segs.push(cur)
        cur = cell ? { fromKm: s / 1000, toKm: s / 1000, v: cell.v, value: cell.value ?? null, own: Math.abs(cell.lat - opts.lat) < 1e-3 && Math.abs(cell.lon - opts.lon) < 1e-3 } : null
        curKey = key
      }
      if (cur) cur.toKm = (s + step) / 1000
    }
    if (cur) segs.push(cur)
    // the anomaly's position projected on the line
    return { azimuthDeg: opts.section.azimuthDeg, offsetKm: opts.section.offsetKm, lengthKm: (2 * SEC_W) / 1000, anomalyKm: (fcx * dx + fcy * dy) / 1000, segments: segs, scaleMax: field.scaleMax }
  }
  const drawTransect = () => {
    const prof = transectProfile()
    const pts = [-SEC_W, SEC_W].map((s) => Cesium.Cartesian3.fromDegrees(...toLL(nx * off + dx * s, ny * off + dy * s)))
    if (topAt) {
      // on the raised block the transect follows the block's top surface (a 3D polyline, not ground-clamped)
      const line: number[] = []
      for (let s2 = -SEC_W; s2 <= SEC_W; s2 += 1000) {
        const [lo, la] = toLL(nx * off + dx * s2, ny * off + dy * s2)
        line.push(lo, la, (inBlockLL(lo, la) ? topAt(lo, la) : height) + 60)
      }
      fieldEntities.push(viewer.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights(line), width: 3.5, material: Cesium.Color.fromCssColorString('#f8fafc') } }))
    }
    // crossed cells highlighted with their deviation colour; the transect line on top
    polyPrim([
      ...prof.segments.map((sg) => {
        const c = field.cells.find((cc) => cc.v === sg.v && (cc.value ?? null) === sg.value)
        return c ? { pts: cellOutline(c), color: Cesium.Color.clone(deviationColor(sg.v, field.scaleMax)).withAlpha(0.95), width: 2.4 } : null
      }).filter((x): x is { pts: Cesium.Cartesian3[]; color: Cesium.Color; width: number } => Boolean(x)),
      ...(topAt ? [] : [{ pts, color: Cesium.Color.fromCssColorString('#f8fafc'), width: 3 }]),
    ])
    for (const km of [-40, -20, 0, 20, 40]) {
      const [lo, la] = toLL(nx * off + dx * km * 1000, ny * off + dy * km * 1000)
      fieldEntities.push(viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(lo, la, (topAt && inBlockLL(lo, la) ? topAt(lo, la) : height) + 80),
        point: { pixelSize: 5, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.fromCssColorString('#020617'), outlineWidth: 1.5, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: label(`${km > 0 ? '+' : ''}${km} km`, { pixelOffset: new Cesium.Cartesian2(0, -12), fillColor: Cesium.Color.fromCssColorString('#cbd5e1') }),
      }))
    }
    info.transect = { segments: prof.segments.length, lengthKm: prof.lengthKm }
    opts.onProfile?.(prof)
  }

  // ---- particle animation -------------------------------------------------------------------------------------------------
  const buildSpriteCollection = (enu: Cesium.Matrix4) => {
    if (!opts.showPlume || opts.mode !== '3d') return
    // OPAQUE_AND_TRANSLUCENT: the translucent pass does not write depth, so particles never punch holes into the slices
    sprites = scene.primitives.add(new Cesium.BillboardCollection({ blendOption: Cesium.BlendOption.OPAQUE_AND_TRANSLUCENT })) as Cesium.BillboardCollection
    const img = puffUrl()
    for (let i = 0; i < N_SPRITES; i++) sprites.add({ image: img, sizeInMeters: true, width: 1, height: 1, color: Cesium.Color.TRANSPARENT, position: Cesium.Cartesian3.ZERO })
    info.sprites = N_SPRITES
    const invEnu = Cesium.Matrix4.inverseTransformation(enu, new Cesium.Matrix4())
    const camLocal = new Cesium.Cartesian3()
    const local = new Cesium.Cartesian3()
    const world = new Cesium.Cartesian3()
    const col = new Cesium.Color()
    let order = spriteData.map((_, i) => i)
    let frame = 0
    const t0 = performance.now()
    const tick = () => {
      if (!sprites || sprites.isDestroyed()) return
      // no measured plume in this frame: hide the whole collection. Hiding 1,100 billboards one by one left the collection
      // active, and frames with zero intensity ran at 16 fps on an RTX 3050 (144 fps with the collection hidden;
      // isolated by hiding each scene primitive in turn).
      const anyPlume = c0 > 0 && spriteData.some((s) => s.on)
      if (sprites.show !== anyPlume) sprites.show = anyPlume
      if (!anyPlume) return
      if (!display.animate) return
      if (frame % 2 === 1) {
        frame++
        return
      }
      const t = (performance.now() - t0) / 1000
      if (frame++ % 16 === 0) {
        Cesium.Matrix4.multiplyByPoint(invEnu, viewer.camera.positionWC, camLocal)
        const d = spriteData.map((s) => (s.on ? (s.x - camLocal.x) ** 2 + (s.y - camLocal.y) ** 2 + (s.z - camLocal.z) ** 2 : -1))
        order = order.slice().sort((a, b) => d[b] - d[a])
      }
      const op = Math.max(0, Math.min(1, style.opacity))
      const dens = Math.max(0.25, Math.min(1.5, style.density))
      const drift = leanNow() > 0 ? Math.min(2_500, (wind?.speedMs ?? 0) * 420) : 0
      for (let slot = 0; slot < order.length; slot++) {
        const idx = order[slot]
        const s = spriteData[idx]
        const b = sprites.get(slot)
        if (!s || !s.on || c0 <= 0 || (idx % 100) / 100 >= dens / 1.5 + 0.34) {
          b.show = false
          continue
        }
        const ph = (s.phase + t * s.rate) % 1
        const z = s.z + 1_800 * ph
        const [a0x, a0y] = shiftAt(s.z / TOP)
        const [a1x, a1y] = shiftAt(Math.min(1, z / TOP))
        const x = s.x + (a1x - a0x) + wE * drift * ph + (noise2(s.x / 6_000 + t * 0.02, s.y / 6_000) - 0.5) * 2_400
        const y = s.y + (a1y - a0y) + wN * drift * ph + (noise2(s.y / 6_000 - t * 0.017, s.x / 6_000 + 4) - 0.5) * 2_400
        b.show = true
        local.x = x
        local.y = y
        local.z = 90 + z
        b.position = Cesium.Matrix4.multiplyByPoint(enu, local, world)
        Cesium.Color.clone(ramp('inferno', 0.25 + 0.72 * Math.min(1, s.d * c0 * 1.05)), col)
        col.alpha = 0.16 * Math.pow(Math.sin(Math.PI * ph), 1.1) * op * (0.35 + 0.65 * s.d) * (0.75 + 0.25 * c0)
        b.color = col
        const sz = s.size * (0.8 + 0.7 * ph)
        b.width = sz
        b.height = sz
        b.rotation = s.rot + t * 0.008
      }
    }
    removeTick = scene.preUpdate.addEventListener(tick)
  }

  // ---- marker, footprint, tags ------------------------------------------------------------------------------------------
  const addMarker = () => {
    const base = Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, height + liftAt + 30)
    // scientific marker: a ringed point exactly at the anomaly coordinates (the analysed cell centre) with its ID and
    // severity above it. Point primitives render at their anchor; the former pin billboard image drifted off its anchor
    // at oblique camera angles.
    entities.push(viewer.entities.add({
      position: base,
      point: { pixelSize: 11, color: Cesium.Color.fromCssColorString('#ef4444'), outlineColor: Cesium.Color.WHITE, outlineWidth: 2.5, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: label(`${opts.ref} · ${String(opts.severity || '').toUpperCase()}`, {
        font: '700 11px Inter, system-ui, sans-serif',
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        style: Cesium.LabelStyle.FILL,
        backgroundColor: Cesium.Color.fromCssColorString('#7f1d1d').withAlpha(0.9),
        backgroundPadding: new Cesium.Cartesian2(6, 3),
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        pixelOffset: new Cesium.Cartesian2(0, -12),
      }),
    }))
    let nLabels = 1
    // MEASURED: the observed footprint (analysed cell)
    if (topAt) {
      // the observed footprint drawn on the block's top surface (densified along each edge)
      const ptsH: number[] = []
      for (let k = 0; k < ring.length - 1; k++) {
        const [a0, b0] = ring[k]
        const [a1, b1] = ring[k + 1]
        for (let m = 0; m <= 24; m++) {
          const lo = a0 + ((a1 - a0) * m) / 24
          const la = b0 + ((b1 - b0) * m) / 24
          ptsH.push(lo, la, topAt(lo, la) + 70)
        }
      }
      entities.push(viewer.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights(ptsH), width: 3, material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.WHITE.withAlpha(0.95), dashLength: 14 }) } }))
    } else {
      entities.push(viewer.entities.add({
        polyline: { positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), clampToGround: true, width: 3.5, material: Cesium.Color.fromCssColorString('#e0f2fe').withAlpha(0.95) },
      }))
    }
    if (opts.mode === '3d') {
      const top = height + liftAt + TOP + 800
      entities.push(viewer.entities.add({
        polyline: { positions: [base, Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, top)], width: 1, material: Cesium.Color.WHITE.withAlpha(0.45) },
      }))
      info.beamTop = top
      // label under the footprint's camera-facing edge (centred, below the line) so it never covers the site marker;
      // follows the live camera heading so it stays on the near side when the user orbits
      const corners = ring.slice(0, -1)
      const fpPos = byCam((hh) => {
        const near = (p: number[]) => { const [x, y] = toXY(p[1], p[0]); return -(x * Math.sin(hh) + y * Math.cos(hh)) }
        const sorted = [...corners].sort((a, b) => near(b) - near(a))
        const nl = [(sorted[0][0] + sorted[1][0]) / 2, (sorted[0][1] + sorted[1][1]) / 2]
        return Cesium.Cartesian3.fromDegrees(nl[0], nl[1], (topAt ? topAt(nl[0], nl[1]) : height) + 120)
      })
      entities.push(viewer.entities.add({
        position: new Cesium.CallbackPositionProperty(fpPos, false),
        label: label('Sentinel-5P footprint · 27.75 km · measured', { verticalOrigin: Cesium.VerticalOrigin.TOP, pixelOffset: new Cesium.Cartesian2(0, 8), distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 400_000) }),
      }))
      nLabels++
      if (opts.showPlume && c0 > 0) {
        entities.push(viewer.entities.add({
          position: Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, top),
          label: label(`Methane plume · ILLUSTRATIVE vertical structure (2 km layer, ×${VEX})`, { fillColor: Cesium.Color.fromCssColorString('#fde68a'), pixelOffset: new Cesium.Cartesian2(0, -12), distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 600_000) }),
        }))
        nLabels++
      }
    }
    info.labels = (opts.mode === 'thermal' ? info.labels : 0) + nLabels
    info.marker = { lat: opts.lat, lon: opts.lon, height: height + liftAt }
  }

  // ---- camera-facing annotation placement ------------------------------------------------------------------------------------
  // Which block edges / faces face the camera depends only on the sign pattern of the live heading, so a value is computed
  // once per heading quadrant and reused every frame (no geometry churn while the camera moves within a quadrant).
  function camKey(h: number) {
    const c = Math.cos(h)
    const s = Math.sin(h)
    return `${c >= 0 ? 1 : 0}${s >= 0 ? 1 : 0}${Math.abs(c) >= Math.abs(s) ? 1 : 0}`
  }
  function byCam<T>(f: (headingRad: number) => T) {
    const cache = new Map<string, T>()
    return () => {
      const h = viewer.isDestroyed() ? 0 : viewer.camera.heading
      const k = camKey(h)
      let v = cache.get(k)
      if (v === undefined) { v = f(h); cache.set(k, v) }
      return v
    }
  }

  // ---- raised block helpers --------------------------------------------------------------------------------------------------
  function blockBBox(): [number, number, number, number] {
    const [clo, cla] = toLL(fcx, fcy)
    return [clo - 1.5 * cellDegLon, cla - 1.5 * cellDegLat, clo + 1.5 * cellDegLon, cla + 1.5 * cellDegLat]
  }
  function inBlockLL(lon: number, lat: number) {
    const [w0, s0, e0, n0] = blockBBox()
    return lon >= w0 && lon <= e0 && lat >= s0 && lat <= n0
  }
  function inBlock(c: { lat: number; lon: number }) {
    return Boolean(topAt) && inBlockLL(c.lon, c.lat)
  }
  function blockCells() {
    const [w0, s0, e0, n0] = blockBBox()
    const pad = 0.6 * cellDegLon
    return field.cells.filter((c) => c.lon > w0 - pad && c.lon < e0 + pad && c.lat > s0 - pad && c.lat < n0 + pad).map((c) => ({ lat: c.lat, lon: c.lon, v: c.v }))
  }
  function addBlockAnnotations(bb: [number, number, number, number], baseHeight: number) {
    const [w0, s0, e0, n0] = bb
    const ground = baseHeight - (info.block?.lift ?? 0) // the surrounding terrain level (block's lowest point minus lift)
    const wKm = info.block?.widthKm ?? 0
    const hKm = (n0 - s0) * 111.32
    const add = (e: Cesium.Entity.ConstructorOptions) => { blockEntities.push(viewer.entities.add(e)); if (info.block) info.block.annotations++ }
    // MEASURED dimension lines following the block's top rim on the two edges that face the camera (a flat line at ground
    // level sank into hills / floated, and a label on the far edge showed through the block because labels are not
    // depth-tested). Sampled along the real rim height, with short ticks dropping down the face at each end.
    // The edges are chosen from the LIVE camera heading (cached per heading quadrant), so they stay on the near side
    // when the user orbits.
    const rimZ = (lon: number, lat: number) => (topAt ? topAt(lon, lat) : baseHeight) + 120
    type Edge = (h: number) => [[number, number], [number, number]]
    const mat = Cesium.Color.WHITE.withAlpha(0.85)
    const drop = Math.max(600, (info.block?.lift ?? 0) * 0.5)
    const dim = (edge: Edge, text: string) => {
      const N = 32
      add({ polyline: { width: 1.4, material: mat, positions: new Cesium.CallbackProperty(byCam((h) => {
        const [a, b] = edge(h)
        const pts: number[] = []
        for (let i = 0; i <= N; i++) {
          const lon = a[0] + ((b[0] - a[0]) * i) / N
          const lat = a[1] + ((b[1] - a[1]) * i) / N
          pts.push(lon, lat, rimZ(lon, lat))
        }
        return Cesium.Cartesian3.fromDegreesArrayHeights(pts)
      }), false) } })
      for (const end of [0, 1]) {
        add({ polyline: { width: 1.4, material: mat, positions: new Cesium.CallbackProperty(byCam((h) => {
          const p = edge(h)[end]
          const z = rimZ(p[0], p[1])
          return Cesium.Cartesian3.fromDegreesArrayHeights([p[0], p[1], z, p[0], p[1], z - drop])
        }), false) } })
      }
      add({
        position: new Cesium.CallbackPositionProperty(byCam((h) => {
          const [a, b] = edge(h)
          const m: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
          return Cesium.Cartesian3.fromDegrees(m[0], m[1], rimZ(m[0], m[1]))
        }), false),
        label: label(text, { font: '500 11.5px Inter, system-ui, sans-serif', fillColor: Cesium.Color.fromCssColorString('#f1f5f9'), verticalOrigin: Cesium.VerticalOrigin.TOP, pixelOffset: new Cesium.Cartesian2(0, 6) }),
      })
    }
    if (opts.mode === '3d') {
      // (the Cross-Section has its own km axis in the transect chart)
      // camera looks north → it stands south → the south edge faces it
      dim((h) => { const y = Math.cos(h) >= 0 ? s0 : n0; return [[w0, y], [e0, y]] }, `${wKm.toFixed(1)} km`)
      dim((h) => { const x = Math.sin(h) >= 0 ? w0 : e0; return [[x, s0], [x, n0]] }, `${hKm.toFixed(1)} km`)
    }
    if (display.geology && opts.mode === '3d') {
      // one quiet note on the exposed face; the strata key is in the panel
      // on the near face that most squarely faces the camera (a foreshortened face let the text spill onto the terrain)
      add({
        position: new Cesium.CallbackPositionProperty(byCam((h) => {
          const ns = Math.abs(Math.cos(h)) >= Math.abs(Math.sin(h))
          const fp: [number, number] = ns ? [(w0 + e0) / 2, Math.cos(h) >= 0 ? s0 : n0] : [Math.sin(h) >= 0 ? w0 : e0, (s0 + n0) / 2]
          return Cesium.Cartesian3.fromDegrees(fp[0], fp[1], ground - 40)
        }), false),
        label: label('Strata ILLUSTRATIVE · not local geology · not to scale', { pixelOffset: new Cesium.Cartesian2(0, -8), fillColor: Cesium.Color.fromCssColorString('#d6c7a8'), font: '500 10.5px Inter, system-ui, sans-serif' }),
      })
    }
  }

  // ---- camera --------------------------------------------------------------------------------------------------------------
  const flyTo = () => {
    if (viewer.isDestroyed()) return
    const [clo, cla] = toLL(fcx, fcy)
    const wM = (info.block?.widthKm ?? 83) * 1000
    let target = Cesium.Cartesian3.fromDegrees(clo, cla, height + liftAt + TOP * 0.22)
    let pitch = -19
    let range = wM * 2.35
    if (opts.mode === 'section') {
      // side-on: looking along the transect's normal, low angle, so the block's face and the transect read as a section
      const [lo, la] = toLL(nx * off, ny * off)
      target = Cesium.Cartesian3.fromDegrees(lo, la, height + liftAt * 0.2)
      pitch = -7
      range = wM * 1.95
    } else if (opts.mode === 'thermal') {
      target = Cesium.Cartesian3.fromDegrees(clo, cla, height)
      pitch = -80
      range = 125_000
    }
    const heading = opts.mode === 'section' ? (opts.section.azimuthDeg + 90) % 360 : viewHeading
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 1000), {
      offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(heading), Cesium.Math.toRadians(pitch), range),
      duration: 2.0,
    })
  }

  // ---- mount -----------------------------------------------------------------------------------------------------------------
  const ready = sampleHeights(viewer, [[opts.lon, opts.lat]], 0).then(async ([h]) => {
    height = h
    if (opts.mode !== 'thermal' && !disposed && !viewer.isDestroyed()) {
      // raised terrain block: the 3 × 3 measured cells around the anomaly (a 0.75° square centred on its cell)
      const bb = blockBBox()
      const wKm = (bb[2] - bb[0]) * 111.32 * Math.cos((opts.lat * Math.PI) / 180)
      block = mountTerrainBlock(viewer, {
        bbox: bb, cells: blockCells(), cellDeg: cellDegLon, colorOf: (v) => deviationRGBA(v, field.scaleMax),
        // isolines at fixed points of the shared √ scale: +S/16, +S/4, +S·9/16 (≈ +2.1, +8.5, +19 ppb for S = 34)
        isoLevels: [field.scaleMax / 16, field.scaleMax / 4, (field.scaleMax * 9) / 16],
        relief: display.relief, lift: wKm * 1000 * 0.075, quality: display.quality, showGeology: display.geology, showHeatmap: display.heatmap,
      })
      const br = await block.ready
      if (disposed || viewer.isDestroyed()) return { lat: opts.lat, lon: opts.lon, height: h, windApplied: false, windToDeg: windTo }
      topAt = br.topAt
      liftAt = br.topAt(opts.lon, opts.lat) - h
      const bi = block.info()
      info.block = { ...bi, geology: display.geology, topAtSite: br.topAt(opts.lon, opts.lat), groundAtSite: h, annotations: 0 }
      addBlockAnnotations(bb, br.baseHeight)
    }
    const done = { lat: opts.lat, lon: opts.lon, height: h, windApplied: Boolean(wind && opts.showPlume && opts.mode === '3d' && field.windApplies !== false), windToDeg: windTo }
    if (disposed || viewer.isDestroyed()) return done
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, h + liftAt))
    const sunLocal = Cesium.Cartesian3.normalize(new Cesium.Cartesian3(0.55, 0.62, -0.56), new Cesium.Cartesian3())
    const prev = { light: scene.light, lighting: scene.globe.enableLighting, dyn: scene.globe.dynamicAtmosphereLighting, fade: scene.globe.lightingFadeOutDistance }
    if (opts.mode !== 'thermal') {
      // lit terrain (hill shading) under a fixed low sun, consistent at any local time; restored on dispose
      scene.light = new Cesium.DirectionalLight({ direction: Cesium.Matrix4.multiplyByPointAsVector(enu, sunLocal, new Cesium.Cartesian3()), intensity: 2.0 })
      scene.globe.enableLighting = true
      scene.globe.dynamicAtmosphereLighting = false
      scene.globe.lightingFadeOutDistance = 6.5e6
    }
    const layer = viewer.imageryLayers.length ? viewer.imageryLayers.get(0) : null
    if (layer) imageryBase = { layer, b: layer.brightness, c: layer.contrast, s: layer.saturation }
    restore = () => {
      scene.light = prev.light
      scene.globe.enableLighting = prev.lighting
      scene.globe.dynamicAtmosphereLighting = prev.dyn
      scene.globe.lightingFadeOutDistance = prev.fade
      if (imageryBase && !imageryBase.layer.isDestroyed()) {
        imageryBase.layer.brightness = imageryBase.b
        imageryBase.layer.contrast = imageryBase.c
        imageryBase.layer.saturation = imageryBase.s
      }
    }
    buildSprites()
    drawField()
    drawSlices()
    addMarker()
    buildSpriteCollection(enu)
    opts.onInfo?.({ ...info })
    return done
  })

  return {
    ready,
    setField: (f: AnomalyField) => {
      field = f
      prepField()
      buildSprites()
      drawField()
      drawSlices()
      opts.onInfo?.({ ...info })
    },
    setStyle: (s: PlumeStyle) => {
      style = s
      drawSlices()
    },
    setDisplay: (d: AnomalyDisplay) => {
      const redraw = d.thermalOpacity !== display.thermalOpacity || d.thermalStyle !== display.thermalStyle || d.basemap !== display.basemap || d.heatmap !== display.heatmap
      display = { ...d }
      if (redraw) {
        drawField()
        opts.onInfo?.({ ...info })
      }
    },
    info: () => ({ ...info, activeSprites: c0 > 0 ? spriteData.filter((s) => s.on).length : 0, block: info.block && block ? { ...info.block, imagery: block.info().imagery } : info.block }),
    flyTo,
    dispose: () => {
      disposed = true
      removeTick?.()
      removeTick = null
      if (viewer.isDestroyed()) return
      clearField()
      clearSlices()
      entities.forEach((e) => viewer.entities.remove(e))
      entities.length = 0
      blockEntities.forEach((e) => viewer.entities.remove(e))
      blockEntities.length = 0
      block?.dispose()
      block = null
      if (sprites && !sprites.isDestroyed()) scene.primitives.remove(sprites)
      sprites = null
      restore?.()
      restore = null
      ;(window as unknown as { __gaspThermalField?: unknown }).__gaspThermalField = undefined
    },
  }
}
