import * as Cesium from 'cesium'

// Raised terrain block ("cutaway") for the 3D anomaly views: a square of the real Earth around the anomaly — real World
// Terrain heights (vertical relief exaggerated by a user-set factor) textured with the real Esri World Imagery of that
// square, with the MEASURED seasonal deviation of the Sentinel-5P cells drawn over it — lifted above the surrounding
// terrain so its four vertical faces are exposed. The faces show ILLUSTRATIVE geological strata (labelled: not local
// geology, depth not to scale). Nothing below the ground is measured and no methane is drawn inside the block.
//
// GPU: the top surface is one custom triangle mesh (Primitive, MaterialAppearance, per-vertex normals for lighting),
// the faces are WallGeometry primitives sharing one strata texture, all built once per block and reused.

export type Quality = 'high' | 'balanced' | 'performance'
export const QUALITY: Record<Quality, { grid: number; texture: number; slices: number; particles: number }> = {
  high: { grid: 96, texture: 2048, slices: 16, particles: 1600 },
  balanced: { grid: 64, texture: 1536, slices: 12, particles: 1100 },
  performance: { grid: 40, texture: 1024, slices: 8, particles: 600 },
}

export interface BlockCell { lat: number; lon: number; v: number }

export interface TerrainBlockOptions {
  /** block square in degrees (west, south, east, north) */
  bbox: [number, number, number, number]
  /** measured seasonal deviation of the cells inside the block (drawn on the top texture) */
  cells: BlockCell[]
  /** cell size in degrees (cell outlines on the top texture) */
  cellDeg: number
  /** colour of a deviation value (the calibrated scale shared by every view) */
  colorOf: (v: number) => [number, number, number, number]
  /** vertical exaggeration of the real terrain relief inside the block */
  relief: number
  /** lift of the block's lowest terrain point above the surrounding terrain (m, illustrative) */
  lift: number
  quality: Quality
  showGeology: boolean
  showHeatmap: boolean
  /** isoline levels (same units as cell values) drawn on the block top */
  isoLevels?: number[]
}

export interface TerrainBlockHandle {
  ready: Promise<{ baseHeight: number; topAt: (lon: number, lat: number) => number; widthKm: number }>
  setHeatmap: (cells: BlockCell[], show: boolean) => void
  info: () => { gridVertices: number; walls: number; imagery: 'esri' | 'none'; widthKm: number; lift: number; relief: number }
  dispose: () => void
}

/** Illustrative strata (top = ground surface): topsoil, alluvium/sediment, porous sand, siltstone/shale, limestone, bedrock. */
// marching-squares segments per case, as pairs of edges (0 top, 1 right, 2 bottom, 3 left)
const ISO_SEGS: number[][] = [[], [3, 2], [2, 1], [3, 1], [0, 1], [3, 0, 2, 1], [0, 2], [3, 0], [3, 0], [0, 2], [0, 1, 3, 2], [0, 1], [3, 1], [2, 1], [3, 2], []]

export const STRATA: { name: string; top: number; color: string }[] = [
  { name: 'Topsoil', top: 0, color: '#4a3b2c' },
  { name: 'Sedimentary deposits', top: 0.07, color: '#73604a' },
  { name: 'Sandy / porous layer', top: 0.25, color: '#9a8566' },
  { name: 'Siltstone / shale', top: 0.43, color: '#6c6359' },
  { name: 'Rock formation', top: 0.61, color: '#5a5550' },
  { name: 'Bedrock', top: 0.8, color: '#37343a' },
]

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

let strataCanvas: HTMLCanvasElement | null = null
/** Layered rock texture with grain, pebbles and undulating, horizontally periodic boundaries. */
function strataTexture(): HTMLCanvasElement {
  if (strataCanvas) return strataCanvas
  const w = 1024
  const h = 512
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(w, h)
  const cols = STRATA.map((s) => Cesium.Color.fromCssColorString(s.color))
  for (let x = 0; x < w; x++) {
    const u = (x / w) * Math.PI * 2
    for (let y = 0; y < h; y++) {
      const d = y / (h - 1)
      const warp = 0.025 * Math.sin(u * 3 + d * 7) + 0.02 * (fbm(Math.cos(u) * 2.5 + d * 5, Math.sin(u) * 2.5, 4) - 0.5)
      const dd = d + warp
      let k = 0
      while (k + 1 < STRATA.length && dd >= STRATA[k + 1].top) k++
      const col = cols[k]
      const grain = fbm(x / 2.6 + k * 31, y / 1.7, 3)
      const coarse = fbm(x / 18 + k * 7, y / 9, 3)
      const bedding = 0.07 * Math.sin((dd * 120 + coarse * 2.5) * Math.PI)
      const pebble = k === 2 || k === 1 ? (noise2(x / 3.3, y / 3.3) > 0.86 ? 0.25 : 0) : 0
      const shade = (0.72 + 0.32 * grain + 0.12 * coarse + bedding + pebble) * (1 - d * 0.28)
      const edge = Math.abs(dd - STRATA[k].top) < 0.004 && k > 0 ? 0.6 : 1
      const i = (y * w + x) * 4
      img.data[i] = Math.min(255, col.red * 255 * shade * edge)
      img.data[i + 1] = Math.min(255, col.green * 255 * shade * edge)
      img.data[i + 2] = Math.min(255, col.blue * 255 * shade * edge)
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  // darker grass/soil cap under the surface edge
  const g = ctx.createLinearGradient(0, 0, 0, h * 0.04)
  g.addColorStop(0, 'rgba(30,45,20,0.85)')
  g.addColorStop(1, 'rgba(30,45,20,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h * 0.04)
  strataCanvas = c
  return c
}

let shadowCanvas: HTMLCanvasElement | null = null
function shadowTexture(): HTMLCanvasElement {
  if (shadowCanvas) return shadowCanvas
  const n = 256
  const c = document.createElement('canvas')
  c.width = c.height = n
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(n, n)
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = Math.abs(i / (n - 1) - 0.5) * 2
      const y = Math.abs(j / (n - 1) - 0.5) * 2
      const r = Math.max(x, y)
      const a = Math.max(0, Math.min(1, (1 - r) / 0.28))
      const k = (j * n + i) * 4
      img.data[k + 3] = Math.round(255 * 0.55 * a * a)
    }
  ctx.putImageData(img, 0, 0)
  shadowCanvas = c
  return c
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => res(im)
    im.onerror = () => res(null)
    im.src = url
    window.setTimeout(() => res(null), 20_000)
  })
}

export function mountTerrainBlock(viewer: Cesium.Viewer, o: TerrainBlockOptions): TerrainBlockHandle {
  const scene = viewer.scene
  const prims: Cesium.Primitive[] = []
  const entities: Cesium.Entity[] = []
  let disposed = false
  let topCanvas: HTMLCanvasElement | null = null
  const bufs: (HTMLCanvasElement | null)[] = [null, null]
  let bufIdx = 1
  let paintKey = ''
  let wCache: { key: string; wts: Float32Array; wsum: Float32Array } | null = null
  let imagery: HTMLImageElement | null = null
  let topMaterial: Cesium.Material | null = null
  const q = QUALITY[o.quality]
  const [w, s, e, n] = o.bbox
  const N = q.grid
  const midLat = (s + n) / 2
  const widthKm = ((e - w) * 111.32 * Math.cos((midLat * Math.PI) / 180))
  const st = { gridVertices: N * N, walls: 0, imagery: 'none' as 'esri' | 'none', widthKm, lift: o.lift, relief: o.relief }

  // top texture = real imagery + measured deviation heatmap (bilinear between cell centres, cell outlines)
  const paintTop = (cells: BlockCell[], show: boolean) => {
    const px = q.texture
    // skip identical repaints (timeline frames whose block cells did not change, repeated toggles)
    const key = `${show ? 1 : 0}|${imagery ? 1 : 0}|${cells.map((c) => `${c.lon.toFixed(4)},${c.lat.toFixed(4)},${c.v.toFixed(2)}`).join(';')}`
    if (key === paintKey && topCanvas) return
    paintKey = key
    // two reused canvases, alternated: the material picks up a new texture when its image uniform changes by reference,
    // and reusing them avoids allocating a 1–2k² canvas on every timeline frame
    bufIdx ^= 1
    if (!bufs[bufIdx]) { const cv = document.createElement('canvas'); cv.width = cv.height = px; bufs[bufIdx] = cv }
    topCanvas = bufs[bufIdx]!
    const ctx = topCanvas.getContext('2d')!
    ctx.clearRect(0, 0, px, px)
    if (imagery) ctx.drawImage(imagery, 0, 0, px, px)
    else {
      ctx.fillStyle = '#2b3a2a'
      ctx.fillRect(0, 0, px, px)
    }
    if (show && cells.length) {
      const res = 192
      const ov = document.createElement('canvas')
      ov.width = ov.height = res
      const octx = ov.getContext('2d')!
      const img = octx.createImageData(res, res)
      const sig = o.cellDeg * 0.55
      // the smoothed measured field, computed ONCE and used for both the wash and the isolines. The Gaussian weights
      // depend only on the cell POSITIONS, which are the same for every timeline frame: they are cached, so a frame
      // change is a weighted sum (no exp() per pixel × cell).
      const posKey = cells.map((c) => `${c.lon.toFixed(4)},${c.lat.toFixed(4)}`).join(';')
      if (!wCache || wCache.key !== posKey) {
        const nc = cells.length
        const wts = new Float32Array(res * res * nc)
        const wsum = new Float32Array(res * res)
        for (let j = 0; j < res; j++)
          for (let i = 0; i < res; i++) {
            const lon = w + ((i + 0.5) / res) * (e - w)
            const lat = n - ((j + 0.5) / res) * (n - s)
            const p = j * res + i
            let sw = 0
            for (let ci = 0; ci < nc; ci++) {
              const c = cells[ci]
              const wt = Math.exp(-(((c.lon - lon) ** 2 + (c.lat - lat) ** 2) / (sig * sig)) / 2)
              wts[p * nc + ci] = wt
              sw += wt
            }
            wsum[p] = sw
          }
        wCache = { key: posKey, wts, wsum }
      }
      const { wts, wsum } = wCache
      const nc = cells.length
      const vals = new Float32Array(res * res)
      for (let p = 0; p < res * res; p++) {
        if (wsum[p] < 0.05) { vals[p] = Number.NaN; continue }
        let sv = 0
        for (let ci = 0; ci < nc; ci++) sv += wts[p * nc + ci] * cells[ci].v
        vals[p] = sv / wsum[p]
      }
      for (let j = 0; j < res; j++)
        for (let i = 0; i < res; i++) {
          const sw = wsum[j * res + i]
          if (sw < 0.05) continue
          const [r, g, b, a] = o.colorOf(vals[j * res + i])
          const k = (j * res + i) * 4
          img.data[k] = r
          img.data[k + 1] = g
          img.data[k + 2] = b
          img.data[k + 3] = Math.round(255 * a * Math.min(1, sw / 0.4))
        }
      octx.putImageData(img, 0, 0)
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(ov, 0, 0, px, px)
      // isolines of the smoothed measured field at fixed levels of the shared scale (marching squares on the 192² grid)
      if (o.isoLevels?.length) {
        const k = px / res
        ctx.lineWidth = Math.max(1, px / 700)
        for (const lev of o.isoLevels) {
          ctx.strokeStyle = 'rgba(255,255,255,0.7)'
          ctx.beginPath()
          for (let j = 0; j < res - 1; j++)
            for (let i = 0; i < res - 1; i++) {
              const a = vals[j * res + i], b = vals[j * res + i + 1], c = vals[(j + 1) * res + i + 1], d = vals[(j + 1) * res + i]
              // NaN fails every comparison: a cell with any missing corner is skipped without allocating
              if (!(a === a && b === b && c === c && d === d)) continue
              const idx = (a >= lev ? 8 : 0) | (b >= lev ? 4 : 0) | (c >= lev ? 2 : 0) | (d >= lev ? 1 : 0)
              if (idx === 0 || idx === 15) continue
              // edge crossing points (T top, R right, B bottom, L left) in canvas pixels; same marching-squares table as before
              const pt = (edge: number): [number, number] => {
                switch (edge) {
                  case 0: return [(i + (lev - a) / (b - a || 1e-9) + 0.5) * k, (j + 0.5) * k]
                  case 1: return [(i + 1.5) * k, (j + (lev - b) / (c - b || 1e-9) + 0.5) * k]
                  case 2: return [(i + (lev - d) / (c - d || 1e-9) + 0.5) * k, (j + 1.5) * k]
                  default: return [(i + 0.5) * k, (j + (lev - a) / (d - a || 1e-9) + 0.5) * k]
                }
              }
              const segs = ISO_SEGS[idx]
              for (let m = 0; m < segs.length; m += 2) {
                const p0 = pt(segs[m])
                const p1 = pt(segs[m + 1])
                ctx.moveTo(p0[0], p0[1])
                ctx.lineTo(p1[0], p1[1])
              }
            }
          ctx.stroke()
        }
      }
      // measured cell outlines
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'
      ctx.lineWidth = Math.max(1, px / 1000)
      for (const c of cells) {
        const x0 = ((c.lon - o.cellDeg / 2 - w) / (e - w)) * px
        const y0 = ((n - (c.lat + o.cellDeg / 2)) / (n - s)) * px
        ctx.strokeRect(x0, y0, (o.cellDeg / (e - w)) * px, (o.cellDeg / (n - s)) * px)
      }
    }
    // bright rim
    ctx.strokeStyle = 'rgba(226,232,240,0.7)'
    ctx.lineWidth = Math.max(1.5, px / 700)
    ctx.strokeRect(1, 1, px - 2, px - 2)
    if (topMaterial) topMaterial.uniforms.image = topCanvas
  }

  let lastCells = o.cells
  let lastShow = o.showHeatmap
  const ready = (async () => {
    // imagery loads in parallel; the block is built at once and its top repainted when the image arrives
    const url = `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=${w},${s},${e},${n}&bboxSR=4326&imageSR=4326&size=${q.texture},${q.texture}&format=jpg&f=image`
    loadImage(url).then((im) => {
      if (disposed || !im) return
      imagery = im
      st.imagery = 'esri'
      if (topMaterial) paintTop(lastCells, lastShow)
    })
    // real terrain heights on an N×N grid
    const ll: [number, number][] = []
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) ll.push([w + (i / (N - 1)) * (e - w), n - (j / (N - 1)) * (n - s)])
    let hs = ll.map(() => 0)
    if (!(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider)) {
      try {
        const r = await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, ll.map(([lo, la]) => Cesium.Cartographic.fromDegrees(lo, la)))
        hs = r.map((c) => (Number.isFinite(c.height) ? c.height : 0))
      } catch {
        /* flat block */
      }
    }
    if (disposed || viewer.isDestroyed()) return { baseHeight: 0, topAt: () => 0, widthKm }
    const hMin = Math.min(...hs)
    const base = hMin + o.lift
    const topH = (h: number) => base + (h - hMin) * o.relief
    const tops = hs.map(topH)
    const topAt = (lon: number, lat: number) => {
      const fi = Math.max(0, Math.min(N - 1, ((lon - w) / (e - w)) * (N - 1)))
      const fj = Math.max(0, Math.min(N - 1, ((n - lat) / (n - s)) * (N - 1)))
      const i0 = Math.floor(fi)
      const j0 = Math.floor(fj)
      const i1 = Math.min(N - 1, i0 + 1)
      const j1 = Math.min(N - 1, j0 + 1)
      const a = fi - i0
      const b = fj - j0
      const at = (i: number, j: number) => tops[j * N + i]
      return (at(i0, j0) * (1 - a) + at(i1, j0) * a) * (1 - b) + (at(i0, j1) * (1 - a) + at(i1, j1) * a) * b
    }

    // ---- top surface mesh -------------------------------------------------------------------------------------------
    paintTop(o.cells, o.showHeatmap)
    const pos = new Float64Array(N * N * 3)
    const uv = new Float32Array(N * N * 2)
    const sc = new Cesium.Cartesian3()
    for (let k = 0; k < N * N; k++) {
      const [lo, la] = ll[k]
      Cesium.Cartesian3.fromDegrees(lo, la, tops[k], Cesium.Ellipsoid.WGS84, sc)
      pos[k * 3] = sc.x
      pos[k * 3 + 1] = sc.y
      pos[k * 3 + 2] = sc.z
      const i = k % N
      const j = Math.floor(k / N)
      uv[k * 2] = i / (N - 1)
      uv[k * 2 + 1] = 1 - j / (N - 1)
    }
    const idx = new Uint32Array((N - 1) * (N - 1) * 6)
    let t = 0
    for (let j = 0; j < N - 1; j++)
      for (let i = 0; i < N - 1; i++) {
        const a = j * N + i
        const b = a + 1
        const c = a + N
        const d = c + 1
        idx[t++] = a
        idx[t++] = c
        idx[t++] = b
        idx[t++] = b
        idx[t++] = c
        idx[t++] = d
      }
    let geom = new Cesium.Geometry({
      attributes: {
        position: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: pos }),
        st: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: uv }),
      } as unknown as Cesium.GeometryAttributes,
      indices: idx,
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(Array.from(pos)),
    })
    geom = Cesium.GeometryPipeline.computeNormal(geom)
    topMaterial = Cesium.Material.fromType('Image', { image: topCanvas! })
    prims.push(scene.primitives.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: geom }),
      appearance: new Cesium.MaterialAppearance({ material: topMaterial, materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED, faceForward: true, flat: false }),
      asynchronous: false,
    })))

    // ---- four faces with illustrative strata -----------------------------------------------------------------------
    const bottom = hMin - 40 // just below the surrounding terrain: the block stands on the ground
    const edge = (fromK: (m: number) => number) => Array.from({ length: N }, (_, m) => fromK(m))
    const sides: number[][] = [
      edge((m) => (N - 1) * N + m), // south (j = N-1), west → east
      edge((m) => (N - 1 - m) * N + (N - 1)), // east, south → north
      edge((m) => N - 1 - m), // north (j = 0), east → west
      edge((m) => m * N), // west, north → south
    ]
    const stratTex = strataTexture()
    for (const side of sides) {
      const p = side.flatMap((k) => ll[k])
      const mx = side.map((k) => tops[k])
      prims.push(scene.primitives.add(new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({
          geometry: new Cesium.WallGeometry({ positions: Cesium.Cartesian3.fromDegreesArray(p), maximumHeights: mx, minimumHeights: mx.map(() => bottom), vertexFormat: Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat }),
        }),
        appearance: new Cesium.MaterialAppearance({
          material: o.showGeology
            ? Cesium.Material.fromType('Image', { image: stratTex, repeat: new Cesium.Cartesian2(1, 1) })
            : Cesium.Material.fromType('Color', { color: Cesium.Color.fromCssColorString('#3a332b') }),
          materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED,
          faceForward: true,
          flat: false,
        }),
        asynchronous: false,
      })))
      ;(prims[prims.length - 1] as unknown as { __blockFace?: boolean }).__blockFace = true
      st.walls++
    }
    // glowing vertical edges
    for (const k of [ (N - 1) * N, (N - 1) * N + (N - 1), N - 1, 0 ]) {
      const [lo, la] = ll[k]
      entities.push(viewer.entities.add({
        polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights([lo, la, bottom, lo, la, tops[k]]), width: 1.5, material: Cesium.Color.fromCssColorString('#e2e8f0').withAlpha(0.55) },
      }))
    }
    // soft ground shadow offset away from the (fixed, south-west) sun
    const dLon = (e - w) * 0.1
    const dLat = (n - s) * 0.12
    entities.push(viewer.entities.add({
      rectangle: {
        coordinates: Cesium.Rectangle.fromDegrees(w + dLon - (e - w) * 0.05, s + dLat - (n - s) * 0.05, e + dLon + (e - w) * 0.05, n + dLat + (n - s) * 0.05),
        material: new Cesium.ImageMaterialProperty({ image: shadowTexture(), transparent: true }),
        classificationType: Cesium.ClassificationType.TERRAIN,
      },
    }))
    return { baseHeight: base, topAt, widthKm }
  })()

  return {
    ready,
    setHeatmap: (cells, show) => {
      if (disposed) return
      lastCells = cells
      lastShow = show
      paintTop(cells, show)
    },
    info: () => ({ ...st }),
    dispose: () => {
      disposed = true
      if (viewer.isDestroyed()) return
      prims.forEach((p) => {
        if (!p.isDestroyed()) scene.primitives.remove(p)
      })
      prims.length = 0
      entities.forEach((en) => viewer.entities.remove(en))
      entities.length = 0
    },
  }
}
