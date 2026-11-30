/**
 * Playback timeline for the 3D anomaly view. Frames are stored, measured Sentinel-5P XCH4 composites around the anomaly
 * (monthly archive + live 30-day windows) from /api/live/anomaly-timeline. Nothing is interpolated in time: months
 * without stored cells are simply absent from the timeline.
 */
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import { useEffect } from 'react'

export interface TimelineFrame {
  kind: 'monthly' | 'live'
  key: string
  date: string
  label: string
  product: string
  reference_median_ppb: number
  reference_cells: number
  cells: { lat: number; lon: number; grid_cell?: string; value_ppb: number; seasonal_baseline_ppb: number | null; seasonal_deviation_ppb: number | null; enhancement_ppb: number }[]
  /** the observed footprint's own cell, or null when this frame has no observation of it (never a neighbour, never 0) */
  at_location: { value_ppb: number; seasonal_baseline_ppb: number | null; seasonal_deviation_ppb: number | null; enhancement_ppb: number; distance_km: number } | null
  peak_deviation_ppb: number | null
  peak_enhancement_ppb: number
  investigation_id?: string
  window_start?: string
  window_end?: string
}

export interface TimelineResponse {
  frames: TimelineFrame[]
  quantity: string
  note: string
  radius_km: number
  context_km: number
}

const fmtDate = (f: TimelineFrame) => (f.kind === 'monthly' ? f.date.slice(0, 7) : f.date.slice(0, 10))

export default function AnomalyTimeline({
  frames,
  idx,
  onIdx,
  playing,
  onPlaying,
  speed,
  onSpeed,
  loading,
  error,
}: {
  frames: TimelineFrame[]
  idx: number
  onIdx: (i: number) => void
  playing: boolean
  onPlaying: (p: boolean) => void
  speed: number
  onSpeed: (s: number) => void
  loading: boolean
  error: string | null
}) {
  const n = frames.length
  const cur = frames[idx]
  useEffect(() => {
    if (!playing || n < 2) return
    const t = window.setTimeout(() => {
      if (idx >= n - 1) onPlaying(false)
      else onIdx(idx + 1)
    }, 1600 / speed)
    return () => window.clearTimeout(t)
  }, [playing, idx, n, speed, onIdx, onPlaying])

  return (
    <div className="glass-strong flex items-center gap-2.5 rounded-2xl px-3 py-2" data-testid="anomaly-timeline" data-frames={n} data-idx={idx}>
      <div className="flex items-center gap-0.5">
        <button className="icon-btn h-7 w-7" aria-label="Previous observation" disabled={!n || idx <= 0} onClick={() => { onPlaying(false); onIdx(Math.max(0, idx - 1)) }}><ChevronLeft size={15} /></button>
        <button
          className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-500/90 text-white shadow-[0_0_14px_rgba(56,189,248,0.55)] transition hover:bg-sky-400 disabled:opacity-40"
          aria-label={playing ? 'Pause' : 'Play'}
          data-testid="timeline-play"
          disabled={n < 2}
          onClick={() => {
            if (!playing && idx >= n - 1) onIdx(0)
            onPlaying(!playing)
          }}
        >
          {playing ? <Pause size={14} /> : <Play size={14} className="translate-x-[1px]" />}
        </button>
        <button className="icon-btn h-7 w-7" aria-label="Next observation" disabled={!n || idx >= n - 1} onClick={() => { onPlaying(false); onIdx(Math.min(n - 1, idx + 1)) }}><ChevronRight size={15} /></button>
      </div>
      <div className="min-w-0 flex-1">
        {loading ? (
          <div className="text-[11.5px] text-slate-400">Loading stored observations…</div>
        ) : error ? (
          <div className="text-[11.5px] text-rose-300">Timeline unavailable: {error}</div>
        ) : !n ? (
          <div className="text-[11.5px] text-slate-400">No stored Sentinel-5P frames near this anomaly.</div>
        ) : (
          <>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[11px]">
              <span className="truncate text-slate-300" data-testid="timeline-date">
                <span className="font-semibold text-white">{fmtDate(cur)}</span>
                <span className={`ml-1.5 rounded px-1 py-[1px] text-[10px] font-medium ${cur.kind === 'live' ? 'bg-emerald-500/20 text-emerald-200' : 'bg-sky-500/20 text-sky-200'}`}>
                  {cur.kind === 'live' ? '30-day window' : 'monthly composite'}
                </span>
              </span>
              <span className="shrink-0 tabular-nums text-slate-400" data-testid="timeline-site" title="Footprint cell's seasonal deviation in this frame (ppb vs its same-month 2024–25 mean)">
                {cur.at_location?.seasonal_deviation_ppb != null
                  ? <>site deviation {cur.at_location.seasonal_deviation_ppb > 0 ? '+' : ''}{cur.at_location.seasonal_deviation_ppb.toFixed(1)} ppb</>
                  : <>no observation at the site</>} · {idx + 1}/{n}
              </span>
            </div>
            <div className="relative">
              <input
                type="range"
                min={0}
                max={Math.max(0, n - 1)}
                step={1}
                value={idx}
                aria-label="Observation frame"
                data-testid="timeline-slider"
                onChange={(e) => { onPlaying(false); onIdx(Number(e.target.value)) }}
                className="relative z-10 h-1 w-full accent-sky-400"
              />
              <div className="pointer-events-none absolute inset-x-[6px] top-[9px] flex justify-between">
                {frames.map((f) => (
                  <span key={f.key} className={`h-1.5 w-[2px] rounded ${f.kind === 'live' ? 'bg-emerald-300/80' : 'bg-sky-300/50'}`} />
                ))}
              </div>
            </div>
          </>
        )}
      </div>
      <select
        className="h-7 max-w-[130px] rounded-lg border border-white/10 bg-slate-900/60 px-1.5 text-[11px] text-slate-100"
        aria-label="Observation date"
        data-testid="timeline-select"
        value={cur?.key ?? ''}
        disabled={!n}
        onChange={(e) => { onPlaying(false); onIdx(Math.max(0, frames.findIndex((f) => f.key === e.target.value))) }}
      >
        {frames.map((f) => (
          <option key={f.key} value={f.key}>{fmtDate(f)} · {f.kind === 'live' ? '30-d' : 'month'}</option>
        ))}
      </select>
      <select
        className="h-7 rounded-lg border border-white/10 bg-slate-900/60 px-1 text-[11px] text-slate-100"
        aria-label="Playback speed"
        value={speed}
        onChange={(e) => onSpeed(Number(e.target.value))}
      >
        {[0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}
      </select>
    </div>
  )
}
