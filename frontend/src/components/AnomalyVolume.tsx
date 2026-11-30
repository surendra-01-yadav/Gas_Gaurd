import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useElementSize } from '../hooks/useElementSize'

export interface AnomalyPoint {
  id: string | number
  lat: number
  lon: number
  value: number
  unit: string
  observationDate?: string | null
  percentile?: number | null
  band?: string | null
  uncertainty?: number | null
  quality?: string | null
  source?: string | null
}

interface Props {
  points: AnomalyPoint[]
  center: { lat: number; lon: number }
  selectedId?: string | number | null
  severity?: string | null
  deviation?: number | null
  showFootprint: boolean
  showObservations: boolean
  showVolume: boolean
  resetNonce: number
  onInspect: (point: AnomalyPoint) => void
}

const SPAN = 11
const COLOR_STOPS: [number, string][] = [
  [0, '#1e3a8a'],
  [0.22, '#0891b2'],
  [0.46, '#22c55e'],
  [0.68, '#eab308'],
  [0.86, '#f97316'],
  [1, '#ef4444'],
]

const SEVERITY_COLORS: Record<string, string> = {
  low: '#22d3ee',
  moderate: '#eab308',
  high: '#f97316',
  critical: '#ef4444',
}

const CONTEXT_EDGE = new THREE.Color('#22d3ee')

function colorAt(ratio: number): THREE.Color {
  const t = Math.min(1, Math.max(0, ratio))
  for (let index = 1; index < COLOR_STOPS.length; index += 1) {
    const [stop, hex] = COLOR_STOPS[index]
    const [previousStop, previousHex] = COLOR_STOPS[index - 1]
    if (t <= stop) {
      const local = (t - previousStop) / (stop - previousStop || 1)
      return new THREE.Color(previousHex).lerp(new THREE.Color(hex), local)
    }
  }
  return new THREE.Color(COLOR_STOPS[COLOR_STOPS.length - 1][1])
}

export function cssAt(ratio: number): string {
  const color = colorAt(ratio)
  return `#${color.getHexString()}`
}

function severityColor(severity: string | null | undefined, ratio: number): THREE.Color {
  const key = (severity ?? '').toLowerCase()
  const hex = SEVERITY_COLORS[key]
  return hex ? new THREE.Color(hex) : colorAt(ratio)
}

function textSprite(text: string, tone = 'rgba(198, 226, 210, 0.92)') {
  const canvas = document.createElement('canvas')
  const fontSize = 34
  const font = `600 ${fontSize}px Inter, system-ui, sans-serif`
  const measureCanvas = document.createElement('canvas')
  const measureContext = measureCanvas.getContext('2d')
  if (measureContext) measureContext.font = font
  const measured = measureContext?.measureText(text).width ?? text.length * fontSize * 0.62
  canvas.width = Math.max(256, Math.ceil(measured) + 56)
  canvas.height = 128
  const context = canvas.getContext('2d')
  if (context) {
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.font = font
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillStyle = tone
    context.fillText(text, canvas.width / 2, canvas.height / 2)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false })
  const sprite = new THREE.Sprite(material)
  sprite.scale.set(3.4, 0.85, 1)
  return sprite
}

// Pill-shaped label sprite for the selected measurement; redrawn when the value changes.
function makeValueBubble() {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 196
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false })
  const sprite = new THREE.Sprite(material)
  sprite.scale.set(3.2, 1.22, 1)
  const redraw = (text: string, sub?: string) => {
    const context = canvas.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    const width = Math.min(500, Math.max(230, text.length * 27 + 96))
    const x = (canvas.width - width) / 2
    const y = 14
    const height = sub ? 168 : 112
    const radius = 44
    context.beginPath()
    context.moveTo(x + radius, y)
    context.arcTo(x + width, y, x + width, y + height, radius)
    context.arcTo(x + width, y + height, x, y + height, radius)
    context.arcTo(x, y + height, x, y, radius)
    context.arcTo(x, y, x + width, y, radius)
    context.closePath()
    context.fillStyle = 'rgba(4, 14, 10, 0.92)'
    context.fill()
    context.strokeStyle = 'rgba(146, 208, 178, 0.55)'
    context.lineWidth = 4
    context.stroke()
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.font = '600 50px Inter, system-ui, sans-serif'
    context.fillStyle = 'rgba(240, 255, 247, 0.96)'
    context.fillText(text, canvas.width / 2, sub ? y + 62 : y + height / 2 + 2)
    if (sub) {
      context.font = '500 34px Inter, system-ui, sans-serif'
      context.fillStyle = 'rgba(170, 214, 190, 0.85)'
      context.fillText(sub, canvas.width / 2, y + 128)
    }
    texture.needsUpdate = true
  }
  return { sprite, redraw }
}

const plumeLayerMaterial = (core: THREE.Color, alpha: number) =>
  new THREE.ShaderMaterial({
    uniforms: {
      uCore: { value: core },
      uEdge: { value: CONTEXT_EDGE },
      uAlpha: { value: alpha },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uCore;
      uniform vec3 uEdge;
      uniform float uAlpha;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - vec2(0.5)) * 2.0;
        vec3 color = mix(uCore, uEdge, smoothstep(0.12, 0.95, d));
        float alpha = uAlpha * (1.0 - smoothstep(0.45, 1.0, d));
        gl_FragColor = vec4(color, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })

const plumeShellMaterial = (color: THREE.Color, alpha: number) =>
  new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color },
      uAlpha: { value: alpha },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vT;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = -mv.xyz;
        vT = uv.y;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uAlpha;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vT;
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.2);
        float fade = (1.0 - smoothstep(0.55, 1.0, vT)) * smoothstep(0.0, 0.05, vT);
        gl_FragColor = vec4(uColor, uAlpha * rim * fade);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  })

// Semi-transparent layered plume for the selected anomaly. Vertical extent is illustrative:
// Sentinel-5P measures column-average methane, so height here is a visual device, not data.
function buildPlume(ratio: number, severity: string | null | undefined, radius: number) {
  const group = new THREE.Group()
  const core = severityColor(severity, ratio)
  const height = 2.1 + ratio * 2.7
  const radiusAt = (t: number) => radius * (1 + 2.1 * Math.pow(t, 1.2))
  const yAt = (t: number) => Math.pow(t, 1.45) * height

  const LAYERS = 16
  for (let index = 0; index < LAYERS; index += 1) {
    const t = index / (LAYERS - 1)
    const layer = new THREE.Mesh(
      new THREE.CircleGeometry(radiusAt(t), 48),
      plumeLayerMaterial(core, 0.3 * (1 - t * 0.72) * (0.72 + ratio * 0.42)),
    )
    layer.rotation.x = -Math.PI / 2
    layer.position.y = yAt(t) + 0.03
    group.add(layer)
  }

  const profile: THREE.Vector2[] = []
  for (let index = 0; index <= 28; index += 1) {
    const t = index / 28
    profile.push(new THREE.Vector2(Math.max(radiusAt(t), 0.001), yAt(t)))
  }
  const shell = new THREE.Mesh(new THREE.LatheGeometry(profile, 42), plumeShellMaterial(core, 0.34))
  group.add(shell)

  const baseRing = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.82, radius * 1.02, 56),
    new THREE.MeshBasicMaterial({ color: core, transparent: true, opacity: 0.75, side: THREE.DoubleSide }),
  )
  baseRing.rotation.x = -Math.PI / 2
  baseRing.position.y = 0.045
  group.add(baseRing)

  const axis = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, height, 0)]),
    new THREE.LineBasicMaterial({ color: core, transparent: true, opacity: 0.4 }),
  )
  group.add(axis)

  const bubble = makeValueBubble()
  bubble.sprite.position.y = height + 0.95
  group.add(bubble.sprite)
  const bubbleLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, height + 0.5, 0)]),
    new THREE.LineBasicMaterial({ color: '#fbbf24', transparent: true, opacity: 0.5 }),
  )
  group.add(bubbleLine)

  const note = textSprite('VERTICAL STRUCTURE NOT MEASURED', 'rgba(250, 204, 21, 0.85)')
  note.scale.set(4.6, 0.92, 1)
  note.position.y = height + 1.95
  group.add(note)

  return { group, height, bubble, core }
}

// Real Esri satellite tile block (tilesPerSide² tiles at `zoom`) around (lonC, latC), so the
// plume sits on actual geography. Falls back to the dark ground plane if tiles cannot load.
function satelliteGround(
  lonC: number,
  latC: number,
  worldWidth: number,
  worldDepth: number,
  tilesPerSide: number,
  zoom: number,
) {
  const canvas = document.createElement('canvas')
  canvas.width = tilesPerSide * 256
  canvas.height = tilesPerSide * 256
  const context = canvas.getContext('2d')
  if (!context) return null
  context.fillStyle = '#04100a'
  context.fillRect(0, 0, canvas.width, canvas.height)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const n = 2 ** zoom
  const latRad = (latC * Math.PI) / 180
  const half = Math.floor(tilesPerSide / 2)
  let baseX = Math.floor(((lonC + 180) / 360) * n) - half
  let baseY = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n) - half
  baseX = THREE.MathUtils.clamp(baseX, 0, n - tilesPerSide)
  baseY = THREE.MathUtils.clamp(baseY, 0, n - tilesPerSide)
  for (let dx = 0; dx < tilesPerSide; dx += 1) {
    for (let dy = 0; dy < tilesPerSide; dy += 1) {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.onload = () => {
        context.drawImage(image, dx * 256, dy * 256, 256, 256)
        texture.needsUpdate = true
      }
      image.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${baseY + dy}/${baseX + dx}`
    }
  }
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(worldWidth, worldDepth),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.96 }),
  )
  mesh.rotation.x = -Math.PI / 2
  return { mesh, texture }
}

export default function AnomalyVolume({
  points,
  center,
  selectedId,
  severity,
  deviation,
  showFootprint,
  showObservations,
  showVolume,
  resetNonce,
  onInspect,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const { width: hostWidth, height: hostHeight, ready: hostReady } = useElementSize(hostRef)
  const resizeRef = useRef<(width: number, height: number) => void>(() => {})
  const onInspectRef = useRef(onInspect)
  const stateRef = useRef({ showFootprint, showObservations, showVolume, selectedId, deviation })
  const resetRef = useRef<() => void>(() => {})

  useEffect(() => {
    onInspectRef.current = onInspect
  }, [onInspect])

  useEffect(() => {
    stateRef.current = { showFootprint, showObservations, showVolume, selectedId, deviation }
  }, [showFootprint, showObservations, showVolume, selectedId, deviation])

  useEffect(() => {
    resizeRef.current = () => {}
    if (!hostReady) return
    const host = hostRef.current
    if (!host) return
    const width = host.clientWidth
    const height = host.clientHeight
    if (width <= 0 || height <= 0) return

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#03080e')
    scene.fog = new THREE.FogExp2('#03080e', 0.016)

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 160)
    const basePosition = new THREE.Vector3(11.0, 9.8, 12.8)
    const baseTarget = new THREE.Vector3(0, 2.0, 0)
    camera.position.copy(basePosition)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    host.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.075
    controls.target.copy(baseTarget)
    controls.minDistance = 6.5
    controls.maxDistance = 42
    controls.maxPolarAngle = Math.PI / 2 - 0.04
    controls.update()

    const values = points.map((point) => point.value).filter((value) => Number.isFinite(value))
    const min = values.length ? Math.min(...values) : 0
    const max = values.length ? Math.max(...values) : 1
    const span = max - min || 1
    const lats = points.map((point) => point.lat)
    const lons = points.map((point) => point.lon)
    lats.push(center.lat)
    lons.push(center.lon)
    const minLat = Math.min(...lats)
    const maxLat = Math.max(...lats)
    const minLon = Math.min(...lons)
    const maxLon = Math.max(...lons)
    const latRange = Math.max(maxLat - minLat, 0.35)
    const lonRange = Math.max(maxLon - minLon, 0.35)
    const latMid = (minLat + maxLat) / 2
    const lonMid = (minLon + maxLon) / 2

    // One degree scale for both axes so elongated AOIs are not squashed into the
    // square frame (cells, imagery and haze all share this projection).
    const frameRange = Math.max(lonRange, latRange)
    const projectX = (lon: number) => ((lon - lonMid) / frameRange) * (SPAN - 1.6)
    const projectZ = (lat: number) => -((lat - latMid) / frameRange) * (SPAN - 1.6)

    const degPerUnit = frameRange / (SPAN - 1.6)
    const cellSize = THREE.MathUtils.clamp(0.24928 / degPerUnit, 0.24, 1.5)

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(SPAN, SPAN),
      new THREE.MeshBasicMaterial({ color: '#03080e', transparent: true, opacity: 0.97 }),
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.02
    scene.add(ground)

    // Fill the whole frame with real imagery: pick the highest zoom whose tile
    // block covering the frame's geographic extent stays within MAX_TILES per side,
    // then crop the block to the frame via texture offset/repeat.
    const MAX_TILES = 6
    const frameHalfLon = ((SPAN / 2) * frameRange) / (SPAN - 1.6)
    const frameHalfLat = ((SPAN / 2) * frameRange) / (SPAN - 1.6)
    const frameLatMax = Math.min(latMid + frameHalfLat, 84)
    const frameLatMin = Math.max(latMid - frameHalfLat, -84)
    const tileX = (lon: number, n: number) => ((lon + 180) / 360) * n
    const tileY = (lat: number, n: number) => {
      const rad = (lat * Math.PI) / 180
      return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n
    }
    let tileZ = 13
    for (; tileZ > 3; tileZ -= 1) {
      const n = 2 ** tileZ
      const spanX = Math.floor(tileX(lonMid + frameHalfLon, n)) - Math.floor(tileX(lonMid - frameHalfLon, n)) + 1
      const spanY = Math.floor(tileY(frameLatMin, n)) - Math.floor(tileY(frameLatMax, n)) + 1
      if (Math.max(spanX, spanY) <= MAX_TILES) break
    }
    const tileN = 2 ** tileZ
    const xMin = tileX(lonMid - frameHalfLon, tileN)
    const xMax = tileX(lonMid + frameHalfLon, tileN)
    const yMin = tileY(frameLatMax, tileN)
    const yMax = tileY(frameLatMin, tileN)
    const tilesPerSide = Math.max(Math.floor(xMax) - Math.floor(xMin), Math.floor(yMax) - Math.floor(yMin)) + 1
    const tileBaseX = THREE.MathUtils.clamp(Math.floor(xMin), 0, tileN - tilesPerSide)
    const tileBaseY = THREE.MathUtils.clamp(Math.floor(yMin), 0, tileN - tilesPerSide)
    // satelliteGround starts its block floor(tilesPerSide/2) tiles before the tile
    // containing (lonC, latC), so hand it the middle of that tile.
    const half = Math.floor(tilesPerSide / 2)
    const tileLonC = ((tileBaseX + half + 0.5) / tileN) * 360 - 180
    const tileLatC = Math.atan(Math.sinh(Math.PI * (1 - (2 * (tileBaseY + half + 0.5)) / tileN))) * (180 / Math.PI)
    const satellite = satelliteGround(tileLonC, tileLatC, SPAN, SPAN, tilesPerSide, tileZ)
    if (satellite) {
      // Canvas row 0 is north; with flipY, v=1 is the canvas top.
      const u0 = (xMin - tileBaseX) / tilesPerSide
      const u1 = (xMax - tileBaseX) / tilesPerSide
      const vTop = 1 - (yMin - tileBaseY) / tilesPerSide
      const vBottom = 1 - (yMax - tileBaseY) / tilesPerSide
      satellite.texture.offset.set(u0, vBottom)
      satellite.texture.repeat.set(u1 - u0, vTop - vBottom)
      satellite.mesh.position.set(0, -0.01, 0)
      satellite.mesh.userData.tileZoom = tileZ
      scene.add(satellite.mesh)
    }

    const framePoints = [
      new THREE.Vector3(-SPAN / 2, 0, -SPAN / 2),
      new THREE.Vector3(SPAN / 2, 0, -SPAN / 2),
      new THREE.Vector3(SPAN / 2, 0, SPAN / 2),
      new THREE.Vector3(-SPAN / 2, 0, SPAN / 2),
    ]
    scene.add(
      new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(framePoints),
        new THREE.LineBasicMaterial({ color: '#3f8f6f', transparent: true, opacity: 0.65 }),
      ),
    )

    const grid = new THREE.GridHelper(SPAN, 11, new THREE.Color('#1d4a3a'), new THREE.Color('#102a20'))
    const gridMaterial = grid.material as THREE.Material
    gridMaterial.transparent = true
    gridMaterial.opacity = 0.3
    grid.position.y = 0
    scene.add(grid)

    const footprintGeometry = new THREE.PlaneGeometry(SPAN, SPAN)
    const footprintCanvas = document.createElement('canvas')
    footprintCanvas.width = 1024
    footprintCanvas.height = 1024
    const context = footprintCanvas.getContext('2d')
    let footprintTexture: THREE.CanvasTexture | null = null
    let footprint: THREE.Mesh | null = null
    if (context) {
      context.clearRect(0, 0, 1024, 1024)
      for (const point of points) {
        const ratio = (point.value - min) / span
        if (ratio < 0.45) continue
        // Same projection as the cells: the footprint plane spans SPAN world units.
        const x = (projectX(point.lon) / SPAN + 0.5) * 1024
        const y = (projectZ(point.lat) / SPAN + 0.5) * 1024
        const radius = 26 + ratio * 46
        const gradient = context.createRadialGradient(x, y, 0, x, y, radius)
        const css = cssAt(ratio)
        gradient.addColorStop(0, `${css}55`)
        gradient.addColorStop(0.55, `${css}22`)
        gradient.addColorStop(1, `${css}00`)
        context.fillStyle = gradient
        context.beginPath()
        context.arc(x, y, radius, 0, Math.PI * 2)
        context.fill()
      }
      footprintTexture = new THREE.CanvasTexture(footprintCanvas)
      footprintTexture.colorSpace = THREE.SRGBColorSpace
      footprint = new THREE.Mesh(
        footprintGeometry,
        new THREE.MeshBasicMaterial({ map: footprintTexture, transparent: true, opacity: 0.85, depthWrite: false }),
      )
      footprint.rotation.x = -Math.PI / 2
      footprint.position.y = 0.012
      scene.add(footprint)
    }

    const cellFills = new THREE.Group()
    const cellOutlines = new THREE.Group()
    const rate = (value: number) => (value - min) / span
    for (const point of points) {
      const ratio = rate(point.value)
      const flagged = Boolean(point.band?.startsWith('Elevated positive') || point.band?.startsWith('Positive anomaly'))
      const fill = new THREE.Mesh(
        new THREE.PlaneGeometry(cellSize * 0.94, cellSize * 0.94),
        new THREE.MeshBasicMaterial({
          color: colorAt(ratio),
          transparent: true,
          opacity: flagged ? 0.34 : 0.16 + ratio * 0.16,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      )
      fill.rotation.x = -Math.PI / 2
      fill.position.set(projectX(point.lon), 0.02, projectZ(point.lat))
      fill.userData.point = point
      cellFills.add(fill)
      const outline = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-cellSize / 2, 0, -cellSize / 2),
          new THREE.Vector3(cellSize / 2, 0, -cellSize / 2),
          new THREE.Vector3(cellSize / 2, 0, cellSize / 2),
          new THREE.Vector3(-cellSize / 2, 0, cellSize / 2),
        ]),
        new THREE.LineBasicMaterial({
          color: flagged ? new THREE.Color('#fbbf24') : colorAt(ratio),
          transparent: true,
          opacity: flagged ? 0.85 : 0.4,
        }),
      )
      outline.position.set(projectX(point.lon), 0.035, projectZ(point.lat))
      cellOutlines.add(outline)
    }
    scene.add(cellFills)
    scene.add(cellOutlines)

    const plumeRoot = new THREE.Group()
    scene.add(plumeRoot)
    let plume: ReturnType<typeof buildPlume> | null = null
    const selectedPoint =
      points.find((point) => String(point.id) === String(selectedId)) ??
      points.find((point) => point.lat === center.lat && point.lon === center.lon) ??
      null
    if (selectedPoint) {
      plume = buildPlume(rate(selectedPoint.value), severity, cellSize * 1.05)
      plume.group.position.set(projectX(selectedPoint.lon), 0, projectZ(selectedPoint.lat))
      plumeRoot.add(plume.group)
      host.dataset.plumeSeverity = (severity ?? 'unclassified').toLowerCase()
      host.dataset.plumeColor = `#${plume.core.getHexString()}`
      host.dataset.plumeHeight = plume.height.toFixed(2)
      if (import.meta.env.DEV) (window as unknown as { __plumeScene?: THREE.Scene }).__plumeScene = scene
    } else {
      delete host.dataset.plumeSeverity
      delete host.dataset.plumeColor
      delete host.dataset.plumeHeight
    }

    const selection = new THREE.Group()
    const selectionRing = new THREE.Mesh(
      new THREE.RingGeometry(cellSize * 0.68, cellSize * 0.86, 48),
      new THREE.MeshBasicMaterial({ color: '#fbbf24', transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
    )
    selectionRing.rotation.x = -Math.PI / 2
    selectionRing.position.y = 0.06
    selection.add(selectionRing)
    selection.visible = false
    scene.add(selection)

    const axisMaterial = new THREE.LineBasicMaterial({ color: '#7fe0b2', transparent: true, opacity: 0.45 })
    const axisX = -SPAN / 2 + 0.9
    const axisZ = -SPAN / 2 + 0.7
    const axisPoints = [
      new THREE.Vector3(axisX, 0, axisZ),
      new THREE.Vector3(axisX, 5.6, axisZ),
    ]
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(axisPoints), axisMaterial))
    for (const [value, label] of [
      [0, '0'],
      [2.8, '6'],
      [5.6, '12'],
    ] as [number, string][]) {
      const tick = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(axisX, value, axisZ),
          new THREE.Vector3(axisX + 0.45, value, axisZ),
        ]),
        axisMaterial,
      )
      scene.add(tick)
      const sprite = textSprite(`${label}${value === 5.6 ? ' km*' : ''}`, 'rgba(166, 224, 193, 0.85)')
      sprite.scale.set(1.7, 0.42, 1)
      sprite.position.set(axisX + 1.15, value, axisZ)
      scene.add(sprite)
    }

    const heightLabel = textSprite('VERTICAL EXTENT — ILLUSTRATIVE*', 'rgba(250, 204, 21, 0.8)')
    heightLabel.scale.set(6.4, 1.3, 1)
    heightLabel.position.set(axisX + 3.4, 5.85, axisZ)
    scene.add(heightLabel)

    for (let index = 0; index <= 4; index += 1) {
      const lon = minLon + (lonRange * index) / 4
      const lonTick = textSprite(`${lon.toFixed(1)}°E`, 'rgba(160, 200, 182, 0.62)')
      lonTick.scale.set(1.6, 0.4, 1)
      lonTick.position.set(projectX(lon), 0.14, SPAN / 2 + 0.5)
      scene.add(lonTick)
      const lat = minLat + (latRange * index) / 4
      const latTick = textSprite(`${lat.toFixed(1)}°N`, 'rgba(160, 200, 182, 0.62)')
      latTick.scale.set(1.6, 0.4, 1)
      latTick.position.set(-SPAN / 2 - 0.5, 0.14, projectZ(lat))
      scene.add(latTick)
    }

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const onPointerDown = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(cellFills.children, false)
      const hit = hits[0]?.object
      if (hit?.userData.point) onInspectRef.current(hit.userData.point as AnomalyPoint)
    }
    renderer.domElement.addEventListener('pointerdown', onPointerDown)

    const frameView = () => {
      const scale = THREE.MathUtils.clamp(1.38 / camera.aspect, 1, 1.45)
      camera.position.copy(baseTarget).addScaledVector(basePosition.clone().sub(baseTarget), scale)
      controls.target.copy(baseTarget)
      controls.update()
    }
    frameView()
    resetRef.current = frameView

    let frame = 0
    let bubbleLastText = ''
    const started = performance.now()
    const animate = () => {
      const elapsed = (performance.now() - started) / 1000
      const entrance = Math.min(1, elapsed / 1.1)
      if (entrance < 1) {
        const eased = 1 - Math.pow(1 - entrance, 3)
        controls.target.set(0, 0.4 + eased * 1.2, 0)
      }
      const current = stateRef.current
      if (plumeRoot.visible !== current.showVolume) plumeRoot.visible = current.showVolume
      if (footprint) footprint.visible = current.showFootprint
      if (cellFills.visible !== current.showObservations) cellFills.visible = current.showObservations
      if (cellOutlines.visible !== current.showObservations) cellOutlines.visible = current.showObservations
      const active =
        points.find((point) => String(point.id) === String(current.selectedId)) ??
        points.find((point) => point.lat === center.lat && point.lon === center.lon) ??
        null
      if (active && plume) {
        selection.visible = true
        selection.position.set(projectX(active.lon), 0, projectZ(active.lat))
        const deviationText =
          current.deviation !== null && current.deviation !== undefined && Number.isFinite(current.deviation)
            ? `Δ ${current.deviation > 0 ? '+' : current.deviation < 0 ? '−' : ''}${Math.abs(current.deviation).toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${active.unit}`
            : undefined
        const bubbleText = `${active.value.toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${active.unit}`
        const bubbleKey = `${bubbleText}|${deviationText ?? ''}`
        if (bubbleKey !== bubbleLastText) {
          plume.bubble.redraw(bubbleText, deviationText)
          bubbleLastText = bubbleKey
        }
        const pulse = 1 + Math.sin(elapsed * 3.2) * 0.07
        selectionRing.scale.set(pulse, pulse, 1)
      } else {
        selection.visible = false
      }
      controls.update()
      if (!document.hidden && host.clientWidth > 0 && host.clientHeight > 0) renderer.render(scene, camera)
      frame = requestAnimationFrame(animate)
    }
    animate()

    resizeRef.current = (nextWidth, nextHeight) => {
      if (nextWidth <= 0 || nextHeight <= 0) return
      camera.aspect = nextWidth / nextHeight
      camera.updateProjectionMatrix()
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(nextWidth, nextHeight)
    }

    return () => {
      resizeRef.current = () => {}
      cancelAnimationFrame(frame)
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      controls.dispose()
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh
        if (mesh.geometry) mesh.geometry.dispose()
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(material)) material.forEach((entry) => entry.dispose())
        else material?.dispose()
      })
      footprintTexture?.dispose()
      satellite?.texture.dispose()
      renderer.dispose()
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement)
    }
  }, [points, center, hostReady, selectedId, severity])

  useEffect(() => {
    if (!hostReady || hostWidth <= 0 || hostHeight <= 0) return
    resizeRef.current(hostWidth, hostHeight)
  }, [hostReady, hostWidth, hostHeight])

  useEffect(() => {
    resetRef.current()
  }, [resetNonce])

  useEffect(() => {
    /* visibility toggles and selection are applied in the animation loop without rebuilding the scene */
  }, [showFootprint, showObservations, showVolume, selectedId])

  return <div ref={hostRef} className="h-full w-full" />
}

export { COLOR_STOPS }
