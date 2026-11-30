// Colour ramps per pollutant (low → high). Shared by the pollutant pages and the Explore globe layer.
export const POLLUTANT_RAMPS: Record<string, string[]> = {
  methane: ['#1e3a8a', '#0ea5e9', '#22c55e', '#facc15', '#f97316', '#dc2626'],
  no2: ['#f7fcf0', '#bfe6c4', '#7bccc4', '#2b8cbe', '#6a51a3', '#3f007d'],
  so2: ['#fff7ec', '#fdd49e', '#fc8d59', '#d7301f', '#7f0000'],
  co: ['#ffffe5', '#fee391', '#fe9929', '#cc4c02', '#662506'],
  hcho: ['#f7fcfd', '#ccece6', '#66c2a4', '#238b45', '#00441b'],
  o3: ['#fcfbfd', '#dadaeb', '#9e9ac8', '#6a51a3', '#3f007d'],
  aer: ['#ffffcc', '#d9f0a3', '#addd8e', '#bf812d', '#8c510a', '#543005'],
  // 10 m wind speed 0–12 m/s
  wind: ['#bae6fd', '#38bdf8', '#2563eb', '#7c3aed', '#c026d3'],
  // scientific anomaly / concentration scale: low → critical
  anomaly: ['#1d4ed8', '#06b6d4', '#facc15', '#f97316', '#dc2626'],
  // 3D anomaly view / thermal map: smooth blue → cyan → yellow → orange → red (a colour scale, not a temperature)
  // 3D plume concentration (cool, perceptually ordered: deep blue → teal → lavender → magenta; no yellow/orange)
  plume3d: ['#0b1f45', '#12407e', '#1764a8', '#1f8fc4', '#3db6d0', '#7fd3d6', '#b4b8ea', '#d389dc', '#ec5c9f'],
  // thermal-style anomaly map (inferno, perceptually uniform)
  inferno: ['#000004', '#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4'],
  // seasonal-deviation diverging pair (anomaly map, transect, legend): above the baseline warm (perceptually ordered,
  // from a faint plum to bright amber), below the baseline cool blues. Index 0 = at the baseline.
  devpos: ['#3b1d4a', '#6a1f63', '#9b2463', '#c8385a', '#e65f45', '#f68f3a', '#fbbf3c', '#fde68a'],
  devneg: ['#1b2a4a', '#1d3f73', '#1f5a9c', '#2a7bbf', '#4fa0d6', '#8cc8ea'],
  // thermal-style concentration scale used by every anomaly view (plume, block top, thermal map, transect, legend):
  // deep blue → blue → cyan → green → yellow → orange → red → dark red; on the calibrated seasonal-deviation transfer
  thermalRainbow: ['#1e1b6e', '#1d4ed8', '#0ea5e9', '#14b8a6', '#22c55e', '#a3e635', '#facc15', '#f97316', '#ef4444', '#b91c1c'],
  thermal3d: ['#172554', '#1d4ed8', '#0284c7', '#22d3ee', '#a7f3d0', '#fde047', '#f59e0b', '#ea580c', '#dc2626', '#991b1b'],
}

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Colour at position t ∈ [0, 1] of the named ramp (linear interpolation between stops). */
export function rampAt(ramp: string, t: number): string {
  const stops = POLLUTANT_RAMPS[ramp] ?? POLLUTANT_RAMPS.no2
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0.5)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const f = x - i
  const a = hexToRgb(stops[i])
  const b = hexToRgb(stops[i + 1])
  const c = a.map((v, k) => Math.round(v + (b[k] - v) * f))
  return `rgb(${c[0]},${c[1]},${c[2]})`
}

export const rampCss = (ramp: string) => `linear-gradient(90deg, ${(POLLUTANT_RAMPS[ramp] ?? POLLUTANT_RAMPS.no2).join(',')})`
