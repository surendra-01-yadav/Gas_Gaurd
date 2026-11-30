/**
 * Cross-Section chart: the measured seasonal deviation along a geographic transect drawn on the map.
 * One bar per measured 27.75 km cell crossed by the line, spanning exactly that cell's footprint along the line — no
 * interpolation between cells; distances without an observation stay empty. Colours use the same archive-calibrated
 * diverging scale as the map. Atmospheric column data: there is no vertical or underground axis.
 */
import type { SectionProfile } from '../live/anomalyScene'
import { normDeviation } from '../live/anomalyScene'
import { rampAt } from '../live/pollutantRamps'

const AZ: Record<number, string> = { 0: 'South → North', 45: 'SW → NE', 90: 'West → East', 135: 'NW → SE' }
const cssDev = (v: number, S: number) => {
  const t = normDeviation(v, S)
  return t > 0 ? rampAt('inferno', 0.22 + 0.78 * t) : '#1e2a44'
}

export default function TransectChart({ p, refLabel }: { p: SectionProfile; refLabel: string }) {
  const W = 860
  const H = 178
  const pad = { l: 46, r: 16, t: 26, b: 30 }
  const half = p.lengthKm / 2
  const X = (km: number) => pad.l + ((km + half) / p.lengthKm) * (W - pad.l - pad.r)
  const vals = p.segments.map((s) => s.v)
  const hi = Math.max(2, ...vals) * 1.18
  const lo = Math.min(-2, ...vals) * 1.18
  const Y = (v: number) => pad.t + ((hi - v) / (hi - lo)) * (H - pad.t - pad.b)
  const step = (hi - lo) > 30 ? 10 : (hi - lo) > 12 ? 5 : 2
  const yticks: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) yticks.push(v)
  // gaps: stretches of the line without a measured cell
  const gaps: [number, number][] = []
  let cursor = -half
  for (const s of p.segments) {
    if (s.fromKm - cursor > 0.6) gaps.push([cursor, s.fromKm])
    cursor = Math.max(cursor, s.toKm)
  }
  if (half - cursor > 0.6) gaps.push([cursor, half])
  return (
    <div className="glass-strong rounded-xl px-3 pb-1.5 pt-2" data-testid="transect-chart" data-segments={p.segments.length}>
      <div className="flex items-baseline justify-between gap-3 text-[11px]">
        <span className="font-semibold text-slate-100">
          Transect {AZ[p.azimuthDeg] ?? `${p.azimuthDeg}°`}{p.offsetKm ? ` · offset ${p.offsetKm > 0 ? '+' : ''}${p.offsetKm} km` : ''}
          <span className="ml-2 font-normal text-slate-400">measured seasonal deviation of each crossed 27.75 km cell (ppb)</span>
        </span>
        <span className="shrink-0 text-slate-500">{p.segments.length} measured cells · {gaps.length ? `${gaps.length} gap${gaps.length > 1 ? 's' : ''} without observation` : 'no gaps'}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Measured seasonal deviation along the transect">
        <defs>
          <pattern id="gap-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(148,163,184,0.25)" strokeWidth="1.5" />
          </pattern>
        </defs>
        {yticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} stroke={v === 0 ? 'rgba(226,232,240,0.6)' : 'rgba(148,163,184,0.14)'} strokeDasharray={v === 0 ? '5 4' : undefined} />
            <text x={pad.l - 6} y={Y(v) + 3} textAnchor="end" fontSize="10" fill="#94a3b8">{v > 0 ? '+' : ''}{v}</text>
          </g>
        ))}
        <text x={W - pad.r} y={Y(0) - 4} textAnchor="end" fontSize="10" fill="#cbd5e1">seasonal baseline (0)</text>
        {gaps.map(([a, b], i) => (
          <g key={`g${i}`}>
            <rect x={X(a)} y={pad.t} width={Math.max(0, X(b) - X(a))} height={H - pad.t - pad.b} fill="url(#gap-hatch)" />
            {X(b) - X(a) > 70 && <text x={(X(a) + X(b)) / 2} y={pad.t + 12} textAnchor="middle" fontSize="9.5" fill="#64748b">no observation</text>}
          </g>
        ))}
        {p.segments.map((s, i) => {
          const y0 = Y(0)
          const y1 = Y(s.v)
          const top = Math.min(y0, y1)
          return (
            <g key={i} data-seg={i}>
              <rect x={X(s.fromKm) + 1} y={top} width={Math.max(1, X(s.toKm) - X(s.fromKm) - 2)} height={Math.max(1.5, Math.abs(y1 - y0))}
                fill={cssDev(s.v, p.scaleMax)} stroke={s.own ? '#f87171' : 'rgba(2,6,23,0.6)'} strokeWidth={s.own ? 2 : 1} rx="2" />
              <text x={(X(s.fromKm) + X(s.toKm)) / 2} y={s.v >= 0 ? top - 4 : top + Math.abs(y1 - y0) + 11} textAnchor="middle" fontSize="10.5" fontWeight={s.own ? 700 : 500} fill="#f1f5f9">
                {s.v > 0 ? '+' : ''}{s.v.toFixed(1)}
              </text>
            </g>
          )
        })}
        {Math.abs(p.anomalyKm) <= half && (
          <g>
            <line x1={X(p.anomalyKm)} x2={X(p.anomalyKm)} y1={pad.t - 6} y2={H - pad.b} stroke="#f87171" strokeWidth="1.2" strokeDasharray="3 3" />
            <text x={X(p.anomalyKm)} y={pad.t - 10} textAnchor="middle" fontSize="10" fontWeight="700" fill="#fca5a5">{refLabel}</text>
          </g>
        )}
        {[-40, -20, 0, 20, 40].filter((k) => Math.abs(k) <= half).map((k) => (
          <text key={k} x={X(k)} y={H - pad.b + 14} textAnchor="middle" fontSize="10" fill="#94a3b8">{k > 0 ? '+' : ''}{k} km</text>
        ))}
        <text x={pad.l} y={H - 3} fontSize="9.5" fill="#64748b">distance along the transect line drawn on the map</text>
      </svg>
    </div>
  )
}
