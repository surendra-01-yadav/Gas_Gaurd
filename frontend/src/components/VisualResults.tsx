import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useElementSize } from '../hooks/useElementSize'
import ErrorBoundary from './ErrorBoundary'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useApi, type GeoJsonGeometry, type InvestigationDetail } from '../api'
import type { GeoData } from './InvestigationMap'
import type { AnomalyRecord } from './AnomalyAnalysis'

export type VisualFigureKind = 'concentration' | 'anomaly' | 'enhancement' | 'plumes' | 'history'

interface VisualCell {
  id: string
  lat: number
  lon: number
  value: number
  unit: string
  month: string
  date: string
  band: string
  percentile: number | null
  quality: string | null
  sourceName: string
  flagged: boolean
}

interface PlumePoint {
  id: string
  lat: number
  lon: number
  value: number | null
  unit: string
  date: string | null
  findingRef: string | null
}

const GRID_CELL_DEGREES = 0.24928
const CONCENTRATION_STOPS: [number, string][] = [
  [0, '#312e81'],
  [0.2, '#1d4ed8'],
  [0.4, '#0891b2'],
  [0.58, '#10b981'],
  [0.74, '#eab308'],
  [0.88, '#f97316'],
  [1, '#ef4444'],
]
const ENHANCEMENT_STOPS: [number, string][] = [
  [0, '#140a2e'],
  [0.22, '#4c1d95'],
  [0.44, '#9d174d'],
  [0.64, '#dc2626'],
  [0.82, '#f59e0b'],
  [1, '#fde047'],
]
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function isFlaggedBand(band: string): boolean {
  const value = band.toLowerCase()
  if (!value) return false
  if (value.includes('no significant') || value.includes('low outlier')) return false
  return value.includes('anomaly') || value.includes('elevated')
}

function monthLabel(month: string): string {
  if (!month) return 'All months'
  const [year, value] = month.split('-')
  return `${MONTH_NAMES[Number(value) - 1] ?? value} ${year}`
}

function monthOf(date: string): string {
  return (date || '').slice(0, 7)
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
}

function ramp(stops: [number, string][], ratio: number): string {
  const t = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0))
  for (let index = 1; index < stops.length; index += 1) {
    const [stop, color] = stops[index]
    const [previousStop, previousColor] = stops[index - 1]
    if (t <= stop) {
      const local = (t - previousStop) / (stop - previousStop || 1)
      const a = hexToRgb(previousColor)
      const b = hexToRgb(color)
      return `rgb(${Math.round(a[0] + (b[0] - a[0]) * local)}, ${Math.round(
        a[1] + (b[1] - a[1]) * local,
      )}, ${Math.round(a[2] + (b[2] - a[2]) * local)})`
    }
  }
  return stops[stops.length - 1][1]
}

function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1000) return value.toFixed(0)
  if (Math.abs(value) < 10) return value.toFixed(2)
  return value.toFixed(1)
}

function buildCells(detail: InvestigationDetail): VisualCell[] {
  const demo = detail.investigation.evidence_mode === 'demo'
  return detail.observations
    .filter((observation) => {
      if (!demo && observation.is_demo) return false
      if (!demo && observation.source_code !== 'satellite_methane') return false
      return (
        observation.lat !== null &&
        observation.lon !== null &&
        Number.isFinite(Number(observation.value))
      )
    })
    .map((observation) => {
      const band = observation.band ?? ''
      return {
        id: `obs-${observation.id}`,
        lat: Number(observation.lat),
        lon: Number(observation.lon),
        value: Number(observation.value),
        unit: observation.unit ?? 'ppb',
        month: monthOf(observation.observed_at),
        date: observation.observed_at,
        band,
        percentile: observation.percentile ?? null,
        quality: observation.data_quality ?? null,
        sourceName: observation.source_name || 'Sentinel-5P methane',
        flagged: isFlaggedBand(band),
      }
    })
}

function buildPlumes(detail: InvestigationDetail): PlumePoint[] {
  const seen = new Set<string>()
  const points: PlumePoint[] = []
  for (const finding of detail.findings) {
    if (finding.is_demo) continue
    for (const item of finding.evidence?.carbon_mapper_corroboration ?? []) {
      if (!Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lon))) continue
      const key = String(
        item.external_id ?? `${item.lat?.toFixed(4)}-${item.lon?.toFixed(4)}-${item.observation_date ?? ''}`,
      )
      if (seen.has(key)) continue
      seen.add(key)
      points.push({
        id: key,
        lat: Number(item.lat),
        lon: Number(item.lon),
        value: Number.isFinite(Number(item.value)) ? Number(item.value) : null,
        unit: item.unit ?? 'kg/h',
        date: item.observation_date ?? null,
        findingRef: finding.finding_ref ?? null,
      })
    }
  }
  return points
}

function collectRings(geometry: unknown, callback: (ring: number[][]) => void) {
  const candidate = geometry as { type?: string; coordinates?: unknown } | null
  if (!candidate || !candidate.type || !Array.isArray(candidate.coordinates)) return
  const rings: number[][][] =
    candidate.type === 'Polygon'
      ? (candidate.coordinates as number[][][])
      : candidate.type === 'MultiPolygon'
        ? (candidate.coordinates as number[][][][]).flat()
        : []
  for (const ring of rings) {
    if (Array.isArray(ring) && ring.length >= 3) callback(ring)
  }
}

function boundsOfGeometry(geometry: unknown): [number, number, number, number] | null {
  const coords: number[][] = []
  collectRings(geometry, (ring) => {
    for (const pair of ring) {
      if (Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) coords.push(pair)
    }
  })
  if (!coords.length) return null
  const lons = coords.map((pair) => pair[0])
  const lats = coords.map((pair) => pair[1])
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]
}

function paddedBounds(
  bounds: [number, number, number, number],
  ratio = 0.16,
): [number, number, number, number] {
  const [west, south, east, north] = bounds
  const padLon = Math.max((east - west) * ratio, 0.3)
  const padLat = Math.max((north - south) * ratio, 0.3)
  return [west - padLon, south - padLat, east + padLon, north + padLat]
}

function figureBounds(detail: InvestigationDetail, cells: VisualCell[]): [number, number, number, number] {
  const fromAoi = boundsOfGeometry(detail.investigation.aoi)
  if (fromAoi) return paddedBounds(fromAoi)
  if (cells.length) {
    const lons = cells.map((cell) => cell.lon)
    const lats = cells.map((cell) => cell.lat)
    return paddedBounds([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)])
  }
  const lat = detail.investigation.lat
  const lon = detail.investigation.lon
  if (lat !== null && lon !== null) return [lon - 1.4, lat - 1.4, lon + 1.4, lat + 1.4]
  return [68, 6, 98, 38]
}

interface Projection {
  x: (lon: number) => number
  y: (lat: number) => number
  scale: number
  cellSide: number
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function makeProjection(
  bounds: [number, number, number, number],
  rect: Rect,
  padding: { left: number; right: number; top: number; bottom: number },
): Projection {
  const [west, south, east, north] = bounds
  const lonRange = Math.max(east - west, 0.2)
  const latRange = Math.max(north - south, 0.2)
  const usableW = Math.max(20, rect.w - padding.left - padding.right)
  const usableH = Math.max(20, rect.h - padding.top - padding.bottom)
  const scale = Math.min(usableW / lonRange, usableH / latRange)
  const offsetX = rect.x + padding.left + (usableW - lonRange * scale) / 2
  const offsetY = rect.y + padding.top + (usableH - latRange * scale) / 2
  return {
    x: (lon: number) => offsetX + (lon - west) * scale,
    y: (lat: number) => offsetY + (north - lat) * scale,
    scale,
    cellSide: GRID_CELL_DEGREES * scale,
  }
}

function niceStep(range: number): number {
  const raw = range / 5
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-6)))
  const normalized = raw / power
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return step * power
}

function drawBackground(context: CanvasRenderingContext2D, width: number, height: number, kind: VisualFigureKind) {
  context.fillStyle = kind === 'enhancement' ? '#070511' : '#040b08'
  context.fillRect(0, 0, width, height)
  const gradient = context.createRadialGradient(width * 0.5, height * 0.45, 0, width * 0.5, height * 0.45, width * 0.75)
  gradient.addColorStop(0, kind === 'enhancement' ? 'rgba(46, 16, 72, 0.34)' : 'rgba(16, 52, 36, 0.42)')
  gradient.addColorStop(1, 'rgba(2, 6, 4, 0)')
  context.fillStyle = gradient
  context.fillRect(0, 0, width, height)
}

function drawGeometry(
  context: CanvasRenderingContext2D,
  geometry: unknown,
  projection: Projection,
  style: { stroke: string; width: number; dash?: number[]; fill?: string },
) {
  context.save()
  context.strokeStyle = style.stroke
  context.lineWidth = style.width
  if (style.dash) context.setLineDash(style.dash)
  collectRings(geometry, (ring) => {
    context.beginPath()
    ring.forEach((pair, index) => {
      const x = projection.x(Number(pair[0]))
      const y = projection.y(Number(pair[1]))
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.closePath()
    if (style.fill) {
      context.fillStyle = style.fill
      context.fill()
    }
    context.stroke()
  })
  context.restore()
}

function drawGraticule(
  context: CanvasRenderingContext2D,
  bounds: [number, number, number, number],
  projection: Projection,
  rect: Rect,
  showLabels: boolean,
) {
  const [west, south, east, north] = bounds
  const step = niceStep(Math.max(east - west, north - south))
  context.save()
  context.strokeStyle = 'rgba(132, 190, 160, 0.10)'
  context.lineWidth = 1
  context.fillStyle = 'rgba(170, 207, 189, 0.42)'
  context.font = '8px "JetBrains Mono", ui-monospace, monospace'
  for (let lon = Math.ceil(west / step) * step; lon <= east; lon += step) {
    const x = projection.x(lon)
    context.beginPath()
    context.moveTo(x, rect.y)
    context.lineTo(x, rect.y + rect.h)
    context.stroke()
    if (showLabels) context.fillText(`${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`, x + 2, rect.y + rect.h - 3)
  }
  for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
    const y = projection.y(lat)
    context.beginPath()
    context.moveTo(rect.x, y)
    context.lineTo(rect.x + rect.w, y)
    context.stroke()
    if (showLabels) context.fillText(`${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}`, rect.x + 2, y - 2)
  }
  context.restore()
}

function drawColorbar(
  context: CanvasRenderingContext2D,
  rect: Rect,
  min: number,
  max: number,
  unit: string,
  stops: [number, string][],
) {
  const width = Math.max(7, Math.min(11, rect.w * 0.018))
  const x = rect.x + rect.w - width - 4
  const top = rect.y + 6
  const height = Math.max(40, rect.h - 22)
  const gradient = context.createLinearGradient(0, top + height, 0, top)
  for (const [stop, color] of stops) gradient.addColorStop(stop, color)
  context.save()
  context.fillStyle = gradient
  context.fillRect(x, top, width, height)
  context.strokeStyle = 'rgba(255, 255, 255, 0.35)'
  context.lineWidth = 0.8
  context.strokeRect(x, top, width, height)
  context.fillStyle = 'rgba(232, 244, 237, 0.82)'
  context.font = '8px "JetBrains Mono", ui-monospace, monospace'
  context.textAlign = 'right'
  context.fillText(formatValue(max), x - 3, top + 4)
  context.fillText(formatValue(min), x - 3, top + height)
  context.fillText(unit, x - 3, top + height + 9)
  context.restore()
}

function drawAnomalyLegend(context: CanvasRenderingContext2D, rect: Rect) {
  const x = rect.x + rect.w - 86
  const y = rect.y + 10
  context.save()
  context.font = '8px "JetBrains Mono", ui-monospace, monospace'
  context.fillStyle = 'rgba(232, 244, 237, 0.82)'
  context.fillStyle = 'rgba(245, 158, 11, 0.95)'
  context.fillRect(x, y, 7, 7)
  context.fillStyle = 'rgba(232, 244, 237, 0.82)'
  context.fillText('flagged', x + 11, y + 6.5)
  context.fillStyle = 'rgba(96, 140, 118, 0.55)'
  context.fillRect(x, y + 13, 7, 7)
  context.fillStyle = 'rgba(232, 244, 237, 0.62)'
  context.fillText('scored', x + 11, y + 19.5)
  context.restore()
}

function drawPlumeLegend(
  context: CanvasRenderingContext2D,
  rect: Rect,
  plumes: PlumePoint[],
) {
  if (!plumes.length) return
  const max = Math.max(...plumes.map((plume) => plume.value ?? 0), 1)
  const x = rect.x + rect.w - 104
  const y = rect.y + 16
  context.save()
  context.font = '8px "JetBrains Mono", ui-monospace, monospace'
  context.fillStyle = 'rgba(232, 244, 237, 0.78)'
  context.fillText('plume detection', x + 18, y + 5)
  for (const [index, ratio] of [0.3, 0.62, 1].entries()) {
    const radius = 2.5 + Math.sqrt(ratio) * 5
    const cx = x + 5 + index * 17
    context.beginPath()
    context.arc(cx, y + 18, radius, 0, Math.PI * 2)
    context.fillStyle = 'rgba(251, 146, 60, 0.55)'
    context.fill()
    context.strokeStyle = 'rgba(255, 255, 255, 0.8)'
    context.lineWidth = 0.8
    context.stroke()
  }
  context.fillStyle = 'rgba(232, 244, 237, 0.55)'
  context.fillText(`≤ ${formatValue(max)} ${plumes[0].unit}`, x + 2, y + 34)
  context.restore()
}

function drawScaleBar(
  context: CanvasRenderingContext2D,
  rect: Rect,
  projection: Projection,
  bounds: [number, number, number, number],
  showLabels: boolean,
) {
  if (!showLabels) return
  const midLat = (bounds[1] + bounds[3]) / 2
  const kmPerPixel = (111.32 * Math.cos((midLat * Math.PI) / 180)) / projection.scale
  const target = rect.w * 0.2
  const candidates = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]
  const km =
    candidates.find((value) => value / kmPerPixel >= target * 0.5 && value / kmPerPixel <= target) ??
    candidates[candidates.length - 1]
  const width = km / kmPerPixel
  const x = rect.x + 10
  const y = rect.y + rect.h - 10
  context.save()
  context.strokeStyle = 'rgba(255, 255, 255, 0.8)'
  context.fillStyle = 'rgba(255, 255, 255, 0.85)'
  context.lineWidth = 1
  context.beginPath()
  context.moveTo(x, y)
  context.lineTo(x + width, y)
  context.stroke()
  context.beginPath()
  context.moveTo(x, y - 3)
  context.lineTo(x, y + 3)
  context.moveTo(x + width, y - 3)
  context.lineTo(x + width, y + 3)
  context.stroke()
  context.font = '8px "JetBrains Mono", ui-monospace, monospace'
  context.fillText(`${km} km`, x + width + 5, y + 3)
  context.restore()
}

function drawCells(
  context: CanvasRenderingContext2D,
  cells: VisualCell[],
  projection: Projection,
  kind: VisualFigureKind,
  min: number,
  max: number,
) {
  const span = max - min || 1
  const side = Math.max(1.5, projection.cellSide)
  if (kind === 'enhancement') {
    context.save()
    context.globalCompositeOperation = 'lighter'
    for (const cell of cells) {
      const ratio = (cell.value - min) / span
      const x = projection.x(cell.lon)
      const y = projection.y(cell.lat)
      const radius = Math.max(4, side * 1.9)
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius)
      const color = ramp(ENHANCEMENT_STOPS, ratio)
      gradient.addColorStop(0, color.replace('rgb', 'rgba').replace(')', ', 0.34)'))
      gradient.addColorStop(0.55, color.replace('rgb', 'rgba').replace(')', ', 0.13)'))
      gradient.addColorStop(1, color.replace('rgb', 'rgba').replace(')', ', 0)'))
      context.fillStyle = gradient
      context.beginPath()
      context.arc(x, y, radius, 0, Math.PI * 2)
      context.fill()
    }
    context.restore()
    return
  }

  for (const cell of cells) {
    const x = projection.x(cell.lon)
    const y = projection.y(cell.lat)
    const ratio = (cell.value - min) / span
    if (kind === 'anomaly') {
      if (cell.flagged) {
        context.save()
        context.shadowColor = 'rgba(245, 158, 11, 0.75)'
        context.shadowBlur = 8
        context.fillStyle = 'rgba(245, 158, 11, 0.9)'
        context.fillRect(x - side / 2, y - side / 2, side, side)
        context.restore()
        context.strokeStyle = 'rgba(254, 240, 138, 0.95)'
        context.lineWidth = 1.1
        context.strokeRect(x - side / 2 - 0.6, y - side / 2 - 0.6, side + 1.2, side + 1.2)
      } else {
        context.fillStyle = 'rgba(72, 112, 92, 0.25)'
        context.fillRect(x - side / 2, y - side / 2, side, side)
      }
      continue
    }
    const color =
      kind === 'plumes'
        ? 'rgba(78, 120, 100, 0.24)'
        : ramp(CONCENTRATION_STOPS, ratio)
    context.fillStyle =
      kind === 'plumes' ? color : color.replace('rgb(', 'rgba(').replace(')', ', 0.8)')
    context.fillRect(x - side / 2, y - side / 2, side, side)
    if (kind === 'concentration' && cell.flagged) {
      context.strokeStyle = 'rgba(254, 240, 138, 0.95)'
      context.lineWidth = 1.1
      context.strokeRect(x - side / 2 - 0.5, y - side / 2 - 0.5, side + 1, side + 1)
    }
  }
}

function drawPlumes(
  context: CanvasRenderingContext2D,
  plumes: PlumePoint[],
  projection: Projection,
  showLabels: boolean,
) {
  const max = Math.max(...plumes.map((plume) => plume.value ?? 0), 1)
  for (const plume of plumes) {
    const x = projection.x(plume.lon)
    const y = projection.y(plume.lat)
    const radius = 3 + Math.sqrt((plume.value ?? max * 0.2) / max) * 7
    context.save()
    context.beginPath()
    context.arc(x, y, radius + 3, 0, Math.PI * 2)
    context.fillStyle = 'rgba(251, 146, 60, 0.16)'
    context.fill()
    context.beginPath()
    context.arc(x, y, radius, 0, Math.PI * 2)
    context.fillStyle = 'rgba(251, 146, 60, 0.9)'
    context.fill()
    context.strokeStyle = 'rgba(255, 255, 255, 0.85)'
    context.lineWidth = 1
    context.stroke()
    if (showLabels) {
      const label =
        plume.value === null ? plume.unit : `${formatValue(plume.value)} ${plume.unit}`
      context.font = '8px "JetBrains Mono", ui-monospace, monospace'
      const width = context.measureText(label).width
      context.fillStyle = 'rgba(3, 12, 8, 0.78)'
      context.fillRect(x + radius + 3, y - 7, width + 5, 12)
      context.fillStyle = 'rgba(255, 237, 213, 0.95)'
      context.fillText(label, x + radius + 5.5, y + 2)
    }
    context.restore()
  }
}

function drawPanel(
  context: CanvasRenderingContext2D,
  rect: Rect,
  options: {
    kind: VisualFigureKind
    cells: VisualCell[]
    plumes: PlumePoint[]
    bounds: [number, number, number, number]
    geometry?: GeoJsonGeometry | null
    aoi?: GeoJsonGeometry | null
    areaGeo?: GeoData | null
    showLabels: boolean
    colorbar: boolean
  },
) {
  const { kind, cells, plumes, bounds } = options
  const projection = makeProjection(bounds, rect, {
    left: options.showLabels ? 24 : 8,
    right: options.colorbar ? 38 : 10,
    top: options.showLabels ? 16 : 6,
    bottom: options.showLabels ? 26 : 8,
  })

  drawGraticule(context, bounds, projection, rect, options.showLabels)

  if (options.areaGeo) {
    for (const feature of options.areaGeo.features) {
      drawGeometry(context, feature.geometry, projection, {
        stroke: 'rgba(144, 192, 167, 0.24)',
        width: 0.8,
        fill: 'rgba(52, 109, 83, 0.05)',
      })
    }
  }
  if (options.geometry) {
    drawGeometry(context, options.geometry, projection, {
      stroke: 'rgba(160, 205, 182, 0.20)',
      width: 0.7,
    })
  }
  if (options.aoi) {
    drawGeometry(context, options.aoi, projection, {
      stroke: 'rgba(251, 191, 36, 0.85)',
      width: 1.2,
      dash: [4, 3],
    })
  }

  if (cells.length) {
    const values = cells.map((cell) => cell.value)
    const min = Math.min(...values)
    const max = Math.max(...values)
    drawCells(context, cells, projection, kind, min, max)
    if (kind === 'anomaly') drawAnomalyLegend(context, rect)
    else if (kind === 'plumes') drawPlumeLegend(context, rect, plumes)
    else if (options.colorbar) {
      drawColorbar(
        context,
        rect,
        min,
        max,
        cells[0]?.unit ?? 'ppb',
        kind === 'enhancement' ? ENHANCEMENT_STOPS : CONCENTRATION_STOPS,
      )
    }
  }

  if (kind === 'plumes') drawPlumes(context, plumes, projection, options.showLabels)
  drawScaleBar(context, rect, projection, bounds, options.showLabels)
}

interface MapCanvasProps {
  kind: VisualFigureKind
  cells: VisualCell[]
  historyCells?: VisualCell[]
  historyMonth?: string
  plumes: PlumePoint[]
  bounds: [number, number, number, number]
  geometry?: GeoJsonGeometry | null
  aoi?: GeoJsonGeometry | null
  geo?: GeoData | null
  month: string
  interactive?: boolean
  onPick?: (cell: VisualCell) => void
}

function MapCanvas({
  kind,
  cells,
  historyCells,
  historyMonth,
  plumes,
  bounds,
  geometry,
  aoi,
  geo,
  month,
  interactive,
  onPick,
}: MapCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const size = useElementSize(hostRef)
  const pickRef = useRef<{ projection: Projection; cells: VisualCell[]; rect: Rect } | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || size.width <= 0 || size.height <= 0) {
      pickRef.current = null
      return
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    const width = size.width
    const height = size.height

    drawBackground(context, width, height, kind)
    if (kind === 'history') {
      const gap = Math.max(8, width * 0.035)
      const panelWidth = (width - gap - 12) / 2
      const panelHeight = height - 24
      const first: Rect = { x: 6, y: 22, w: panelWidth, h: panelHeight }
      const second: Rect = { x: 6 + panelWidth + gap, y: 22, w: panelWidth, h: panelHeight }
      drawPanel(context, first, {
        kind: 'concentration',
        cells: historyCells ?? [],
        plumes: [],
        bounds,
        aoi,
        areaGeo: geo,
        showLabels: width >= 560,
        colorbar: false,
      })
      drawPanel(context, second, {
        kind: 'concentration',
        cells,
        plumes: [],
        bounds,
        aoi,
        areaGeo: geo,
        showLabels: width >= 560,
        colorbar: false,
      })
      context.save()
      context.fillStyle = 'rgba(232, 244, 237, 0.82)'
      context.font = '8px "JetBrains Mono", ui-monospace, monospace'
      context.fillText(historyMonth ? monthLabel(historyMonth) : 'earliest month', first.x + 6, 13)
      context.fillText(monthLabel(month), second.x + 6, 13)
      const firstValues = (historyCells ?? []).map((cell) => cell.value)
      const secondValues = cells.map((cell) => cell.value)
      if (firstValues.length) {
        context.fillStyle = 'rgba(232, 244, 237, 0.55)'
        context.fillText(
          `${formatValue(Math.min(...firstValues))}–${formatValue(Math.max(...firstValues))} ppb`,
          first.x + 6,
          height - 5,
        )
      }
      if (secondValues.length) {
        context.fillStyle = 'rgba(232, 244, 237, 0.55)'
        context.fillText(
          `${formatValue(Math.min(...secondValues))}–${formatValue(Math.max(...secondValues))} ppb`,
          second.x + 6,
          height - 5,
        )
      }
      context.restore()
      return
    }

    const showLabels = width >= 390
    drawPanel(context, { x: 0, y: 0, w: width, h: height }, {
      kind,
      cells,
      plumes,
      bounds,
      geometry,
      aoi,
      areaGeo: geo,
      showLabels,
      colorbar: kind === 'concentration' || kind === 'enhancement',
    })

    if (kind === 'plumes' && plumes.length === 0) {
      context.save()
      context.fillStyle = 'rgba(255, 255, 255, 0.55)'
      context.font = '9px "JetBrains Mono", ui-monospace, monospace'
      context.fillText('No independent plume evidence in this result', 10, 16)
      context.restore()
    }

    const projection = makeProjection(bounds, { x: 0, y: 0, w: width, h: height }, {
      left: showLabels ? 24 : 8,
      right: kind === 'concentration' || kind === 'enhancement' ? 38 : 10,
      top: showLabels ? 16 : 6,
      bottom: showLabels ? 26 : 8,
    })
    pickRef.current = { projection, cells, rect: { x: 0, y: 0, w: width, h: height } }
  }, [size, kind, cells, historyCells, historyMonth, plumes, bounds, geometry, aoi, geo, month])

  const handleClick = (event: MouseEvent<HTMLCanvasElement>) => {
    if (size.width <= 0 || size.height <= 0) return
    if (!interactive || !onPick || !pickRef.current) return
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    const { projection, cells: drawnCells } = pickRef.current
    const candidates = kind === 'anomaly' ? drawnCells.filter((cell) => cell.flagged) : drawnCells
    let best: VisualCell | null = null
    let bestDistance = Number.POSITIVE_INFINITY
    for (const cell of candidates) {
      const distance = Math.hypot(projection.x(cell.lon) - x, projection.y(cell.lat) - y)
      if (distance < bestDistance) {
        best = cell
        bestDistance = distance
      }
    }
    if (best && bestDistance <= Math.max(16, projection.cellSide * 1.2)) onPick(best)
  }

  return (
    <div ref={hostRef} className="absolute inset-0">
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        className={`h-full w-full ${interactive ? 'cursor-crosshair' : ''}`}
        role="img"
      />
    </div>
  )
}

function topAnomalyRecord(detail: InvestigationDetail, focusFindingRef?: string | null): AnomalyRecord | null {
  const liveFindings = detail.findings.filter(
    (finding) => !finding.is_demo && finding.lat !== null && finding.lon !== null,
  )
  if (liveFindings.length) {
    // The finding the user selected wins; otherwise the strongest anomaly.
    const focused = focusFindingRef ? liveFindings.find((item) => item.finding_ref === focusFindingRef) : undefined
    const finding =
      focused ??
      [...liveFindings].sort((a, b) => {
        const left = a.evidence?.anomaly_percentile ?? 100
        const right = b.evidence?.anomaly_percentile ?? 100
        return left - right
      })[0]
    const evidence = finding.evidence ?? {}
    return {
      id: `${finding.investigation_id}-${finding.finding_ref}`,
      layerCode: 's5p_ch4',
      layerName: finding.source_name,
      lat: Number(finding.lat),
      lon: Number(finding.lon),
      value: finding.observed_value,
      unit: finding.unit ?? 'ppb',
      period: finding.observed_at ? finding.observed_at.slice(0, 7) : null,
      observationDate: finding.observed_at,
      percentile: evidence.anomaly_percentile ?? null,
      band: evidence.classification ?? null,
      score: evidence.anomaly_score ?? null,
      uncertainty: evidence.uncertainty_ppb ?? null,
      quality: evidence.quality_flag ?? finding.data_quality,
      limitations: finding.limitations,
      locationLabel: finding.location_label,
      state: finding.state,
      modelName: evidence.model_name ?? detail.investigation.inference?.model?.name ?? null,
      modelVersion: evidence.model_version ?? detail.investigation.inference?.model?.version ?? null,
      algorithm: evidence.model_algorithm ?? detail.investigation.inference?.model?.algorithm ?? null,
      baseline: finding.baseline_value,
      spatialDeviation: evidence.spatial_deviation_ppb ?? null,
      temporalZ: evidence.temporal_z ?? null,
      corroboration: evidence.carbon_mapper_corroboration ?? [],
      investigationId: finding.investigation_id,
      findingRef: finding.finding_ref,
      severity: finding.risk_level,
      gasName: finding.gas_name ?? 'Methane',
    }
  }

  const cells = buildCells(detail)
  const ranked = [...cells].sort((a, b) => {
    if (a.flagged !== b.flagged) return a.flagged ? -1 : 1
    return (a.percentile ?? 100) - (b.percentile ?? 100)
  })
  const cell = ranked[0]
  if (!cell) return null
  return {
    id: cell.id,
    layerCode: 's5p_ch4',
    layerName: cell.sourceName,
    lat: cell.lat,
    lon: cell.lon,
    value: cell.value,
    unit: cell.unit,
    period: cell.month,
    observationDate: cell.date,
    percentile: cell.percentile,
    band: cell.band || null,
    score: null,
    uncertainty: null,
    quality: cell.quality,
    limitations: detail.investigation.inference?.model?.limitations ?? null,
    state: detail.investigation.state,
    modelName: detail.investigation.inference?.model?.name ?? null,
    modelVersion: detail.investigation.inference?.model?.version ?? null,
    algorithm: detail.investigation.inference?.model?.algorithm ?? null,
    baseline: null,
    spatialDeviation: null,
    temporalZ: null,
    corroboration: [],
    investigationId: detail.investigation.id,
    findingRef: null,
  }
}

const STATUS: Record<
  'anomaly' | 'none' | 'insufficient',
  { label: string; accent: string; border: string; panel: string; dot: string }
> = {
  anomaly: {
    label: 'ANOMALY DETECTED',
    accent: 'text-amber-700',
    border: 'border-amber-200',
    panel: 'bg-amber-50',
    dot: 'bg-amber-300',
  },
  none: {
    label: 'NO ANOMALY DETECTED',
    accent: 'text-sky-700',
    border: 'border-sky-200',
    panel: 'bg-sky-50',
    dot: 'bg-sky-300',
  },
  insufficient: {
    label: 'INSUFFICIENT EVIDENCE',
    accent: 'text-ink/80',
    border: 'border-slate-300',
    panel: 'bg-mist/70',
    dot: 'bg-white/80',
  },
}

const FIGURES: Record<Exclude<VisualFigureKind, 'history'>, { title: string; legend: string }> = {
  concentration: { title: 'Methane concentration', legend: 'XCH₄ ppb' },
  anomaly: { title: 'Methane anomaly', legend: 'flagged · scored' },
  enhancement: { title: 'False-colour enhancement', legend: 'relative enhancement' },
  plumes: { title: 'Independent plume evidence', legend: 'plume detections' },
}

function FigureCard({
  kind,
  onOpen,
  title,
  legend,
  period,
  children,
}: {
  kind: VisualFigureKind
  onOpen: () => void
  title?: string
  legend?: string
  period?: string
  children: ReactNode
}) {
  const meta = kind === 'history' ? { title: '', legend: '' } : FIGURES[kind]
  const displayTitle = title ?? meta.title
  const displayLegend = legend ?? meta.legend
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-white text-left transition hover:border-forest-200"
      title="Click to expand"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-white">
        {children}
        <span className="pointer-events-none absolute left-2 top-2 rounded border border-line bg-white/85 px-1.5 py-0.5 text-[11px] font-medium text-muted">
          {displayLegend}
        </span>
        <span className="pointer-events-none absolute right-2 top-2 rounded border border-line bg-white/85 px-1.5 py-0.5 font-mono text-[10px] text-forest-700">
          ↗
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <span className="truncate text-[11.5px] font-semibold text-ink">{displayTitle}</span>
        <span className="shrink-0 text-[11px] font-medium text-muted">{period ?? ''}</span>
      </div>
    </button>
  )
}

export interface VisualResultsProps {
  detail: InvestigationDetail
  geo?: GeoData | null
  variant?: 'overlay' | 'embedded'
  onClose?: () => void
  onOpen3D?: (record: AnomalyRecord) => void
  /** finding_ref selected by the host page; the 3D view opens on that finding */
  focusFindingRef?: string | null
  className?: string
}

export default function VisualResults({
  detail,
  geo,
  variant = 'overlay',
  onClose,
  onOpen3D,
  focusFindingRef = null,
  className = '',
}: VisualResultsProps) {
  const isDemo = detail.investigation.evidence_mode === 'demo'
  const cells = useMemo(() => buildCells(detail), [detail])
  const plumes = useMemo(() => buildPlumes(detail), [detail])
  const months = useMemo(
    () => Array.from(new Set(cells.map((cell) => cell.month))).filter(Boolean).sort(),
    [cells],
  )
  const defaultMonth = useMemo(() => {
    let best = ''
    let bestScore = -1
    for (const entry of months) {
      const monthSet = cells.filter((cell) => cell.month === entry)
      const flaggedCount = monthSet.filter((cell) => cell.flagged).length
      const score = flaggedCount * 1000 + monthSet.length
      if (score > bestScore) {
        best = entry
        bestScore = score
      }
    }
    return best || months[months.length - 1] || ''
  }, [cells, months])
  const [month, setMonth] = useState(defaultMonth)
  const [lightbox, setLightbox] = useState<VisualFigureKind | null>(null)
  const remoteGeo = useApi<GeoData>(geo ? null : '/geo')
  const areaGeo = geo ?? remoteGeo.data

  useEffect(() => {
    setMonth(defaultMonth)
  }, [detail.investigation.id, defaultMonth])

  useEffect(() => {
    if (!lightbox) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox])

  const bounds = useMemo(() => figureBounds(detail, cells), [detail, cells])
  const monthCells = useMemo(
    () => (month ? cells.filter((cell) => cell.month === month) : cells),
    [cells, month],
  )
  const flaggedCells = useMemo(() => cells.filter((cell) => cell.flagged), [cells])
  const uniqueFlagged = useMemo(
    () => new Set(flaggedCells.map((cell) => `${cell.lat.toFixed(4)},${cell.lon.toFixed(4)}`)).size,
    [flaggedCells],
  )
  const uniqueObserved = useMemo(
    () => new Set(cells.map((cell) => `${cell.lat.toFixed(4)},${cell.lon.toFixed(4)}`)).size,
    [cells],
  )
  const corroborationCount = plumes.length
  const noData = cells.length === 0
  const statusKey: keyof typeof STATUS =
    noData || detail.investigation.status === 'insufficient_evidence'
      ? 'insufficient'
      : flaggedCells.length > 0
        ? 'anomaly'
        : 'none'
  const status = STATUS[statusKey]
  const analysisRecord = useMemo(() => topAnomalyRecord(detail, focusFindingRef), [detail, focusFindingRef])
  const assessmentHref = `/analysis/${encodeURIComponent(detail.investigation.id)}`

  const renderFigure = (kind: Exclude<VisualFigureKind, 'history'>) => {
    return (
      <FigureCard
        key={kind}
        kind={kind}
        period={monthLabel(month)}
        onOpen={() => setLightbox(kind)}
      >
        <ErrorBoundary label={FIGURES[kind].title} compact>
          <MapCanvas
            kind={kind}
            cells={monthCells}
            plumes={plumes}
            bounds={bounds}
            aoi={detail.investigation.aoi ?? null}
            geo={areaGeo}
            month={month}
          />
        </ErrorBoundary>
        {kind === 'plumes' && plumes.length === 0 && (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded border border-line bg-white/85 px-2 py-1 text-center font-mono text-[10.5px] text-muted">
            No independent plume evidence in this result
          </div>
        )}
      </FigureCard>
    )
  }

  const lightboxMeta = lightbox && lightbox !== 'history' ? FIGURES[lightbox] : null
  const figureList: Exclude<VisualFigureKind, 'history'>[] = (
    ['concentration', 'anomaly', 'enhancement', 'plumes'] as const
  ).filter((kind) => kind !== 'plumes' || plumes.length > 0)

  const body = (
    <div className={variant === 'overlay' ? 'mx-auto max-w-[1500px] px-4 py-3' : `px-4 py-3 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-[16px] font-semibold leading-tight text-ink">
            {detail.investigation.location_label}
          </h2>
          <div className="mt-0.5 font-mono text-[10.5px] text-muted/80">
            {detail.investigation.id} · {detail.investigation.period_start} → {detail.investigation.period_end}
            {isDemo ? ' · synthetic demonstration' : ' · real observations only'}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isDemo && (
            <span className="rounded-full border border-violet-200 bg-violet-50 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.08em] text-violet-700">
              demonstration data
            </span>
          )}
          {variant === 'overlay' && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-mist/70 px-2.5 text-[11px] text-ink/80 transition hover:border-slate-300 hover:text-ink"
            >
              ← Return to globe
            </button>
          )}
        </div>
      </div>

      <div
        className={`mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2 ${status.border} ${status.panel}`}
      >
        <span className={`flex items-center gap-1.5 text-[13px] font-semibold tracking-[-0.01em] ${status.accent}`}>
          <span className={`h-2 w-2 rounded-full ${status.dot}`} aria-hidden />
          {status.label}
        </span>
        <span className="h-3.5 w-px bg-mist" aria-hidden />
        <span className="font-mono text-[11px] text-muted">
          {statusKey === 'insufficient'
            ? 'no compatible real observations'
            : `${uniqueFlagged} model-flagged cells · ${uniqueObserved} observed in the shown month (all flagged cells, not only reported findings)`}
        </span>
        {corroborationCount > 0 && (
          <span className="font-mono text-[11px] text-amber-700">
            {corroborationCount} independent plume{corroborationCount === 1 ? '' : 's'} · not a confirmed leak
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Observation month"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
            disabled={months.length === 0}
            className="h-7 rounded border border-line bg-white px-1.5 font-mono text-[11px] text-ink outline-none focus:border-forest-300 disabled:opacity-40"
          >
            {months.length === 0 && <option value="">none</option>}
            {months.map((entry) => (
              <option key={entry} value={entry}>
                {monthLabel(entry)}
              </option>
            ))}
          </select>
          {onOpen3D && (
            <button
              type="button"
              onClick={() => analysisRecord && onOpen3D(analysisRecord)}
              disabled={!analysisRecord}
              className="flex h-7 items-center gap-1 rounded border border-forest-200 bg-forest-50 px-2 text-[11px] font-medium text-forest-700 transition hover:bg-forest-50 disabled:opacity-35"
            >
              View on 3D Earth ↗
            </button>
          )}
          {variant === 'overlay' && (
            <Link
              to={assessmentHref}
              className="flex h-7 items-center gap-1 rounded border border-line bg-mist/70 px-2 text-[11px] text-ink/80 transition hover:border-slate-300 hover:text-ink"
            >
              Assessment ↗
            </Link>
          )}
        </div>
      </div>

      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        {figureList.map((kind) => renderFigure(kind))}
      </div>

      <p className="mt-2 text-[10.5px] leading-relaxed text-muted/80">
        Statistical atmospheric anomaly · requires field verification · no anomaly is a clearance that no leak exists ·
        no underground leak location or emission rate is inferred.
      </p>
    </div>
  )

  const content =
    variant === 'overlay' ? (
      <div className={`fixed inset-0 z-[1150] overflow-y-auto bg-white text-ink ${className}`}>
        {body}
      </div>
    ) : (
      <div className="card overflow-hidden bg-white text-ink">{body}</div>
    )

  return (
    <>
      {variant === 'overlay' ? createPortal(content, document.body) : content}
      {lightbox && lightboxMeta && createPortal(
        <div className="fixed inset-0 z-[1250] flex flex-col bg-white/85 p-3 text-ink">
          <div className="flex shrink-0 items-start justify-between gap-3 px-1 pb-2">
            <div>
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-forest-700">
                {monthLabel(month)} · {lightboxMeta.legend}
              </div>
              <h3 className="text-[14px] font-semibold text-ink">{lightboxMeta.title}</h3>
            </div>
            <button
              type="button"
              onClick={() => setLightbox(null)}
              className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-mist/70 px-2.5 text-[11px] text-ink/80 transition hover:border-slate-300 hover:text-ink"
            >
              Close ✕
            </button>
          </div>
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-line">
            <ErrorBoundary label={lightboxMeta.title}>
            <MapCanvas
              kind={lightbox}
              cells={monthCells}
              plumes={plumes}
              bounds={bounds}
              geometry={detail.investigation.aoi ?? null}
              aoi={detail.investigation.aoi ?? null}
              geo={areaGeo}
              month={month}
              onPick={(cell) => {
                const record = topAnomalyRecord({
                  ...detail,
                  findings: detail.findings,
                })
                const cellRecord: AnomalyRecord =
                  record && record.lat === cell.lat && record.lon === cell.lon
                    ? record
                    : {
                        id: cell.id,
                        layerCode: 's5p_ch4',
                        layerName: cell.sourceName,
                        lat: cell.lat,
                        lon: cell.lon,
                        value: cell.value,
                        unit: cell.unit,
                        period: cell.month,
                        observationDate: cell.date,
                        percentile: cell.percentile,
                        band: cell.band || null,
                        score: null,
                        uncertainty: null,
                        quality: cell.quality,
                        limitations: detail.investigation.inference?.model?.limitations ?? null,
                        state: detail.investigation.state,
                        modelName: detail.investigation.inference?.model?.name ?? null,
                        modelVersion: detail.investigation.inference?.model?.version ?? null,
                        algorithm: detail.investigation.inference?.model?.algorithm ?? null,
                        baseline: null,
                        spatialDeviation: null,
                        temporalZ: null,
                        corroboration: [],
                        investigationId: detail.investigation.id,
                        findingRef: null,
                      }
                setLightbox(null)
                onOpen3D?.(cellRecord)
              }}
            />            </ErrorBoundary>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 font-mono text-[10px] text-muted/80">
            <span>
              {detail.investigation.evidence_mode === 'demo'
                ? 'Synthetic demonstration values'
                : 'Real stored observations · demonstration records excluded'}
            </span>
            <span>
              {onOpen3D
                ? lightbox === 'anomaly'
                  ? 'Click a flagged cell to view it on the 3D Earth'
                  : 'Click a cell to view it on the 3D Earth'
                : 'Read-only figure'}
            </span>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
