import * as Cesium from 'cesium'
import { rampAt } from './pollutantRamps'

// Scientific anomaly scene for a selected finding, shared by every Cesium view (main globe, live workstation,
// historical ground view).
//
// MEASURED (drawn from data): the Sentinel-5P observation footprint (the analysed cell) and its measured value label.
// ILLUSTRATIVE (labelled as such): the vertical distribution of the column enhancement — a multi-layer translucent
// volume over the footprint, coloured on a scientific scale by the measured anomaly intensity, tilted downwind only
// when a real wind record exists — plus subtle drifting particles and, in cutaway mode, a vertical cross-section and
// a terrain block. Sentinel-5P measures the total column; it does not measure plume height, shape, emission rate or
// anything below ground, and nothing here depicts methane underground.

export type Severity = 'critical' | 'high' | 'moderate' | 'low'

export const SEVERITY_HEX: Record<Severity, string> = {
  critical: '#dc2626',
  high: '#f97316',
  moderate: '#eab308',
  low: '#3b82f6',
}

export function normaliseSeverity(value: string | null | undefined): Severity {
  const v = String(value ?? '').toLowerCase()
  return v === 'critical' || v === 'high' || v === 'moderate' ? v : 'low'
}

export const PLUME_DISCLAIMER =
  'Illustrative 3D representation — vertical structure and dispersion are not directly measured by Sentinel-5P. The geometry shows atmospheric anomaly intensity; it does not represent directly measured plume height, shape or emission rate.'

export interface PlumeWind {
  speedMs: number
  directionFromDeg: number
  label: string // e.g. "modelled · Open-Meteo · 2026-11-07 08:00 UTC"
}

export interface GroundPlumeOptions {
  lat: number
  lon: number
  severity: Severity
  intensity?: number // 0..1 from the measured anomaly (visual scale only)
  wind?: PlumeWind | null
  originLabel: string
  showWind?: boolean
  showPlume?: boolean
  /** Observation footprint ring [[lon, lat], …]; defaults to a 0.25° cell around the point. */
  footprint?: number[][]
  /** Measured value shown above the column, e.g. "XCH₄ 1,927 ppb · +18 ppb vs baseline". */
  measuredLabel?: string
  /** Cutaway mode: terrain block around the footprint and an illustrative vertical cross-section. */
  cutaway?: boolean
  /** Viewer-chosen display style. Visual only: it never changes any measured or modelled value. */
  style?: PlumeStyle
}

export interface PlumeStyle {
  opacity: number // 0..1 multiplier on alpha
  density: number // 0.25..1.5 multiplier on particle emission and layer count
}

export interface GroundPlumeHandle {
  ready: Promise<{ lat: number; lon: number; height: number; windApplied: boolean; windToDeg: number | null }>
  particleSystems: () => Cesium.ParticleSystem[]
  setStyle: (style: PlumeStyle) => void
  dispose: () => void
}

const LAYERS = 22
const TOP_M = 9000 // illustrative top of the drawn volume (troposphere, vertical scale illustrative); not a measured height

let puff: HTMLCanvasElement | null = null
function puffTexture(): HTMLCanvasElement {
  if (puff) return puff
  const size = 64
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  g.addColorStop(0, 'rgba(255,255,255,0.9)')
  g.addColorStop(0.45, 'rgba(255,255,255,0.35)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)
  puff = c
  return c
}

const sliceCache = new Map<string, HTMLCanvasElement>()
function sliceTexture(css: string): HTMLCanvasElement {
  const hit = sliceCache.get(css)
  if (hit) return hit
  const size = 128
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  const [r, g, b] = css.slice(4, -1).split(',').map(Number)
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  grad.addColorStop(0, `rgba(${r},${g},${b},0.42)`)
  grad.addColorStop(0.45, `rgba(${r},${g},${b},0.22)`)
  grad.addColorStop(0.8, `rgba(${r},${g},${b},0.06)`)
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)
  sliceCache.set(css, c)
  return c
}

/** Illustrative cross-section image: Gaussian across the footprint, decaying with height, sheared downwind. */
function sectionTexture(t: number, shear: number): HTMLCanvasElement {
  const w = 256
  const h = 160
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(w, h)
  for (let y = 0; y < h; y++) {
    const z = 1 - y / (h - 1) // 0 at ground, 1 at top
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1) - 0.5 - shear * z * 0.35
      const v = Math.exp(-(u * u) / (2 * (0.13 + z * 0.12) ** 2)) * Math.exp(-z * 2.4)
      const col = rampAt('anomaly', Math.min(1, v * (0.35 + t * 0.65)))
      const [r, g, b] = col.slice(4, -1).split(',').map(Number)
      const i = (y * w + x) * 4
      img.data[i] = r
      img.data[i + 1] = g
      img.data[i + 2] = b
      img.data[i + 3] = Math.round(255 * Math.min(0.92, 0.16 + v * 0.9))
    }
  }
  ctx.putImageData(img, 0, 0)
  return c
}

/** Earth-tone wall texture for the terrain block sides (no strata: the subsurface is not observed). */
let soil: HTMLCanvasElement | null = null
function soilTexture(): HTMLCanvasElement {
  if (soil) return soil
  const c = document.createElement('canvas')
  c.width = 4
  c.height = 128
  const ctx = c.getContext('2d')!
  const g = ctx.createLinearGradient(0, 0, 0, 128)
  g.addColorStop(0, '#5b4a36')
  g.addColorStop(0.08, '#4a3c2c')
  g.addColorStop(1, '#1a1611')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 4, 128)
  soil = c
  return c
}

export async function groundHeight(viewer: Cesium.Viewer, lat: number, lon: number): Promise<number> {
  if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) return 0
  try {
    const [c] = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [Cesium.Cartographic.fromDegrees(lon, lat)])
    return Number.isFinite(c.height) ? c.height : 0
  } catch {
    return 0
  }
}

function defaultFootprint(lat: number, lon: number, half = 0.125): number[][] {
  return [[lon - half, lat - half], [lon + half, lat - half], [lon + half, lat + half], [lon - half, lat + half], [lon - half, lat - half]]
}

export function mountGroundPlume(viewer: Cesium.Viewer, opts: GroundPlumeOptions): GroundPlumeHandle {
  const scene = viewer.scene
  const entities: Cesium.Entity[] = []
  const systems: Cesium.ParticleSystem[] = []
  const layerMats: { mat: Cesium.ColorMaterialProperty | Cesium.ImageMaterialProperty; color: Cesium.Color; alpha: number }[] = []
  let disposed = false
  let clipping: Cesium.ClippingPlaneCollection | null = null
  let restoreAtmosphere: (() => void) | null = null
  const t = Math.min(1, Math.max(0.15, opts.intensity ?? 0.6))
  let style: PlumeStyle = opts.style ?? { opacity: 1, density: 1 }
  const bases: { ps: Cesium.ParticleSystem; start: Cesium.Color; alpha: number; rate: number }[] = []
  const applyStyle = () => {
    const op = Math.max(0, Math.min(1, style.opacity))
    for (const b of bases) {
      if (b.ps.isDestroyed()) continue
      b.ps.startColor = b.start.withAlpha(b.alpha * op)
      b.ps.emissionRate = b.rate * Math.max(0.25, Math.min(1.5, style.density))
    }
    for (const l of layerMats) l.mat.color = new Cesium.ConstantProperty(l.color.withAlpha(l.alpha * op))  // ImageMaterial: multiplies the slice texture
  }
  const ring = (opts.footprint && opts.footprint.length >= 4 ? opts.footprint : defaultFootprint(opts.lat, opts.lon)).map(([x, y]) => [x, y])
  const cLon = ring.slice(0, -1).reduce((a, p) => a + p[0], 0) / (ring.length - 1)
  const cLat = ring.slice(0, -1).reduce((a, p) => a + p[1], 0) / (ring.length - 1)
  const mPerDegLat = 111_320
  const mPerDegLon = 111_320 * Math.cos((cLat * Math.PI) / 180)
  const halfW = Math.max(...ring.map((p) => Math.abs(p[0] - cLon) * mPerDegLon), 2000)

  const ready = groundHeight(viewer, opts.lat, opts.lon).then(async (h) => {
    if (disposed || viewer.isDestroyed()) return { lat: opts.lat, lon: opts.lon, height: h, windApplied: false, windToDeg: null }
    const origin = Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, h)
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(origin)
    const east = Cesium.Matrix4.multiplyByPointAsVector(enu, Cesium.Cartesian3.UNIT_X, new Cesium.Cartesian3())
    const north = Cesium.Matrix4.multiplyByPointAsVector(enu, Cesium.Cartesian3.UNIT_Y, new Cesium.Cartesian3())
    const up = Cesium.Matrix4.multiplyByPointAsVector(enu, Cesium.Cartesian3.UNIT_Z, new Cesium.Cartesian3())
    const wind = opts.showWind !== false ? opts.wind ?? null : null
    const toDeg = wind ? (wind.directionFromDeg + 180) % 360 : 90
    const toRad = Cesium.Math.toRadians(toDeg)
    const dirE = Math.sin(toRad)
    const dirN = Math.cos(toRad)
    const add = (e: Cesium.Entity.ConstructorOptions) => {
      const ent = viewer.entities.add(e)
      entities.push(ent)
      return ent
    }
    // base of the volume: the footprint's mean terrain height (sampled on its corners)
    let base = h
    if (!(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider)) {
      try {
        const s = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, ring.slice(0, -1).map(([x, y]) => Cesium.Cartographic.fromDegrees(x, y)))
        const hs = s.map((c) => c.height).filter((v) => Number.isFinite(v))
        if (hs.length) base = Math.min(h, ...hs)
      } catch {
        /* keep the origin height */
      }
    }
    if (disposed || viewer.isDestroyed()) return { lat: opts.lat, lon: opts.lon, height: h, windApplied: false, windToDeg: null }

    // ---- MEASURED: observation footprint outline (glow) ----------------------------------------------------
    add({
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()),
        clampToGround: true,
        width: 6,
        material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.25, color: Cesium.Color.fromCssColorString('#7dd3fc').withAlpha(0.95) }),
      },
    })

    if (opts.showPlume !== false) {
      // ---- ILLUSTRATIVE: multi-layer column volume over the footprint --------------------------------------
      const shear = wind ? Math.min(1.6, 0.35 + wind.speedMs / 6) : 0 // downwind offset per km of height (km/km)
      for (let k = 0; k < LAYERS; k++) {
        const z = k / (LAYERS - 1) // 0 ground … 1 top
        const height = base + 120 + z * TOP_M
        const shrink = 0.95 - Math.pow(z, 0.8) * 0.62 // taper with height
        const offM = shear * z * TOP_M * 0.45
        const pts = ring.map(([x, y]) => {
          const dx = (x - cLon) * shrink + (dirE * offM) / mPerDegLon
          const dy = (y - cLat) * shrink + (dirN * offM) / mPerDegLat
          return [cLon + dx, cLat + dy]
        })
        const css = rampAt('anomaly', Math.max(0, t * (1 - z * 0.9)))
        // soft slice: dense in the centre, transparent at the footprint edge -> continuous volume without hard edges
        const alpha = Math.min(1, (z < 0.08 ? 0.3 : 0.62 - z * 0.42) * (0.6 + t * 0.4))
        const mat = new Cesium.ImageMaterialProperty({ image: sliceTexture(css), transparent: true, color: Cesium.Color.WHITE.withAlpha(alpha) })
        layerMats.push({ mat, color: Cesium.Color.WHITE, alpha })
        add({
          polygon: {
            hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(pts.flat())),
            height,
            extrudedHeight: height + TOP_M / LAYERS * 0.35,
            material: mat,
            outline: false,
            closeTop: true,
            closeBottom: true,
          },
        })
      }
      // ground concentration halo (soft, inside the footprint) at the base
      const halo = new Cesium.ColorMaterialProperty(Cesium.Color.fromCssColorString(rampAt('anomaly', t)).withAlpha(0.1))
      layerMats.push({ mat: halo, color: Cesium.Color.fromCssColorString(rampAt('anomaly', t)), alpha: 0.1 })
      add({ position: Cesium.Cartesian3.fromDegrees(cLon, cLat, base), ellipse: { semiMajorAxis: halfW * 0.78, semiMinorAxis: halfW * 0.78, material: halo, classificationType: Cesium.ClassificationType.BOTH } })

      // ---- subtle particle motion (three systems: low haze, mid column, upper drift) ------------------------
      const image = puffTexture()
      const scratch = new Cesium.Cartesian3()
      const drift = wind
        ? Cesium.Cartesian3.add(
            Cesium.Cartesian3.multiplyByScalar(east, dirE * Math.min(wind.speedMs, 12) * 8, new Cesium.Cartesian3()),
            Cesium.Cartesian3.multiplyByScalar(north, dirN * Math.min(wind.speedMs, 12) * 8, new Cesium.Cartesian3()),
            new Cesium.Cartesian3(),
          )
        : null
      const make = (o: { rate: number; life: [number, number]; speed: [number, number]; size: [number, number]; radius: number; alpha: number; tint: number; lift: number }) => {
        const start = Cesium.Color.fromCssColorString(rampAt('anomaly', Math.max(0, t - o.tint)))
        const ps = new Cesium.ParticleSystem({
          image,
          modelMatrix: enu,
          emitter: new Cesium.CircleEmitter(o.radius),
          emissionRate: o.rate,
          minimumParticleLife: o.life[0],
          maximumParticleLife: o.life[1],
          minimumSpeed: o.speed[0],
          maximumSpeed: o.speed[1],
          minimumImageSize: new Cesium.Cartesian2(o.size[0], o.size[0]),
          maximumImageSize: new Cesium.Cartesian2(o.size[1], o.size[1]),
          sizeInMeters: true,
          startScale: 1,
          endScale: 2.2,
          startColor: start.withAlpha(o.alpha),
          endColor: Cesium.Color.WHITE.withAlpha(0),
          lifetime: 30,
          loop: true,
          updateCallback: (p: Cesium.Particle, dt: number) => {
            Cesium.Cartesian3.multiplyByScalar(p.velocity, 1 - 0.05 * dt, p.velocity)
            Cesium.Cartesian3.add(p.velocity, Cesium.Cartesian3.multiplyByScalar(up, o.lift * dt, scratch), p.velocity)
            if (drift) Cesium.Cartesian3.add(p.velocity, Cesium.Cartesian3.multiplyByScalar(drift, dt * 0.08, scratch), p.velocity)
          },
        })
        scene.primitives.add(ps)
        systems.push(ps)
        bases.push({ ps, start, alpha: o.alpha, rate: o.rate })
      }
      make({ rate: 14, life: [16, 26], speed: [10, 24], size: [700, 1300], radius: halfW * 0.55, alpha: 0.22, tint: 0, lift: 6 })
      make({ rate: 10, life: [20, 32], speed: [30, 60], size: [1100, 1900], radius: halfW * 0.4, alpha: 0.14, tint: 0.25, lift: 10 })
      make({ rate: 7, life: [24, 36], speed: [50, 90], size: [1500, 2600], radius: halfW * 0.3, alpha: 0.09, tint: 0.45, lift: 12 })
      applyStyle()

      // labels: measured value at the top, illustrative note at the side
      if (opts.measuredLabel) {
        add({
          position: Cesium.Cartesian3.fromDegrees(cLon, cLat, base + TOP_M + 900),
          label: {
            text: opts.measuredLabel,
            font: '600 13px Inter, system-ui, sans-serif',
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString('#0a1424').withAlpha(0.88),
            backgroundPadding: new Cesium.Cartesian2(9, 6),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 400_000),
          },
        })
      }
      add({
        position: Cesium.Cartesian3.fromDegrees(ring[1][0], ring[1][1], base + TOP_M * 0.55),
        label: {
          text: 'ILLUSTRATIVE vertical structure',
          font: '500 11px Inter, system-ui, sans-serif',
          fillColor: Cesium.Color.fromCssColorString('#fde68a'),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#1c1606').withAlpha(0.82),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 260_000),
        },
      })
    }

    // origin marker at the analysed position (cell centre or independent detection)
    add({
      position: origin,
      point: { pixelSize: 9, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.fromCssColorString('#0ea5e9'), outlineWidth: 3,
               heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: {
        text: opts.originLabel,
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#0a1424').withAlpha(0.85),
        font: '500 10px Inter, system-ui, sans-serif',
        pixelOffset: new Cesium.Cartesian2(0, 20),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 40_000),
      },
    })

    // ---- MODELLED: wind arrow (only with a real wind record) ---------------------------------------------------
    if (wind) {
      const b0 = Cesium.Cartesian3.fromDegrees(cLon, cLat, base + 300)
      const len = halfW * 1.1
      const tip = Cesium.Cartesian3.add(
        b0,
        Cesium.Cartesian3.add(
          Cesium.Cartesian3.multiplyByScalar(east, dirE * len, new Cesium.Cartesian3()),
          Cesium.Cartesian3.multiplyByScalar(north, dirN * len, new Cesium.Cartesian3()),
          new Cesium.Cartesian3(),
        ),
        new Cesium.Cartesian3(),
      )
      add({ polyline: { positions: [b0, tip], width: 18, material: new Cesium.PolylineArrowMaterialProperty(Cesium.Color.fromCssColorString('#e0f2fe').withAlpha(0.95)) } })
      add({
        position: tip,
        label: {
          text: `Wind ${wind.speedMs.toFixed(1)} m/s · ${wind.label}`,
          font: '600 11px Inter, system-ui, sans-serif',
          fillColor: Cesium.Color.fromCssColorString('#e0f2fe'),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#06223a').withAlpha(0.85),
          pixelOffset: new Cesium.Cartesian2(0, -14),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 300_000),
        },
      })
    }

    // ---- CUTAWAY: terrain block + illustrative vertical cross-section ----------------------------------------
    if (opts.cutaway) {
      const half = halfW * 1.15
      const planes = [
        new Cesium.ClippingPlane(new Cesium.Cartesian3(1, 0, 0), half),
        new Cesium.ClippingPlane(new Cesium.Cartesian3(-1, 0, 0), half),
        new Cesium.ClippingPlane(new Cesium.Cartesian3(0, 1, 0), half),
        new Cesium.ClippingPlane(new Cesium.Cartesian3(0, -1, 0), half),
      ]
      clipping = new Cesium.ClippingPlaneCollection({ modelMatrix: enu, planes, unionClippingRegions: true, edgeWidth: 2, edgeColor: Cesium.Color.fromCssColorString('#38bdf8') })
      scene.globe.clippingPlanes = clipping
      // the clipped-away globe would otherwise show the bright sky atmosphere through the hole
      const prev = { sky: scene.skyAtmosphere?.show, fog: scene.fog.enabled, ground: scene.globe.showGroundAtmosphere }
      if (scene.skyAtmosphere) scene.skyAtmosphere.show = false
      scene.fog.enabled = false
      scene.globe.showGroundAtmosphere = false
      restoreAtmosphere = () => {
        if (scene.skyAtmosphere && prev.sky !== undefined) scene.skyAtmosphere.show = prev.sky
        scene.fog.enabled = prev.fog
        scene.globe.showGroundAtmosphere = prev.ground
      }
      // block sides follow the real terrain profile (sampled) down to a fixed depth; the subsurface is not observed
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([sx, sy]) => [opts.lon + (sx * half) / mPerDegLon, opts.lat + (sy * half) / mPerDegLat])
      for (let side = 0; side < 4; side++) {
        const [a, b] = [corners[side], corners[side + 1]]
        const n = 24
        const pts = Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
        let hs = pts.map(() => base)
        if (!(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider)) {
          try {
            const s = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, pts.map(([x, y]) => Cesium.Cartographic.fromDegrees(x, y)))
            hs = s.map((c) => (Number.isFinite(c.height) ? c.height : base))
          } catch {
            /* flat block */
          }
        }
        if (disposed || viewer.isDestroyed()) break
        const bottom = Math.min(...hs) - 2500
        add({
          wall: {
            positions: Cesium.Cartesian3.fromDegreesArray(pts.flat()),
            maximumHeights: hs,
            minimumHeights: hs.map(() => bottom),
            material: new Cesium.ImageMaterialProperty({ image: soilTexture(), repeat: new Cesium.Cartesian2(1, 1) }),
          },
        })
      }
      add({
        position: Cesium.Cartesian3.fromDegrees((corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2, base - 1300),
        label: {
          text: 'Terrain block · elevation from World Terrain · subsurface not observed',
          font: '500 11px Inter, system-ui, sans-serif',
          fillColor: Cesium.Color.fromCssColorString('#cbd5e1'),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#0a1424').withAlpha(0.8),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
      // vertical cross-section through the column along the wind axis (or west–east without wind)
      const s0 = [cLon - (dirE * half) / mPerDegLon, cLat - (dirN * half) / mPerDegLat]
      const s1 = [cLon + (dirE * half) / mPerDegLon, cLat + (dirN * half) / mPerDegLat]
      const steps = 12
      const sec = Array.from({ length: steps + 1 }, (_, i) => [s0[0] + ((s1[0] - s0[0]) * i) / steps, s0[1] + ((s1[1] - s0[1]) * i) / steps])
      add({
        wall: {
          positions: Cesium.Cartesian3.fromDegreesArray(sec.flat()),
          maximumHeights: sec.map(() => base + TOP_M),
          minimumHeights: sec.map(() => base + 60),
          material: new Cesium.ImageMaterialProperty({ image: sectionTexture(t, wind ? Math.min(1.5, wind.speedMs / 5) : 0), transparent: true }),
        },
      })
      add({
        position: Cesium.Cartesian3.fromDegrees(s1[0], s1[1], base + TOP_M * 0.8),
        label: {
          text: 'Cross-section · ILLUSTRATIVE (column total measured; vertical profile not observed)',
          font: '500 11px Inter, system-ui, sans-serif',
          fillColor: Cesium.Color.fromCssColorString('#fde68a'),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#1c1606').withAlpha(0.82),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
    }
    return { lat: opts.lat, lon: opts.lon, height: h, windApplied: Boolean(wind && opts.showPlume !== false), windToDeg: wind ? toDeg : null }
  })

  return {
    ready,
    particleSystems: () => systems,
    setStyle: (next: PlumeStyle) => {
      style = next
      applyStyle()
    },
    dispose: () => {
      disposed = true
      if (viewer.isDestroyed()) return
      entities.forEach((e) => viewer.entities.remove(e))
      systems.forEach((ps) => {
        if (!ps.isDestroyed()) scene.primitives.remove(ps)
      })
      if (clipping && scene.globe.clippingPlanes === clipping) {
        scene.globe.clippingPlanes = undefined as unknown as Cesium.ClippingPlaneCollection
        restoreAtmosphere?.()
        restoreAtmosphere = null
      }
      clipping = null
      entities.length = 0
      systems.length = 0
      bases.length = 0
      layerMats.length = 0
    },
  }
}

/** Fly to an anomaly: framed on the footprint, oblique, looking downwind when wind exists. */
export function flyToGround(viewer: Cesium.Viewer, lat: number, lon: number, height: number, windFromDeg?: number | null, range = 48_000) {
  const target = Cesium.Cartesian3.fromDegrees(lon, lat, height + 3000)
  const heading = windFromDeg != null ? Cesium.Math.toRadians(((windFromDeg + 180) % 360) - 90) : Cesium.Math.toRadians(25)
  viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 4000), {
    offset: new Cesium.HeadingPitchRange(heading, Cesium.Math.toRadians(-12), range),
    duration: 2.4,
  })
}
