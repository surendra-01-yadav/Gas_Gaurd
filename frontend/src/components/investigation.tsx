import type { ReactNode } from 'react'
import type { LocationState, SourceStatus } from '../api'

export const RISK_ORDER = ['Low', 'Moderate', 'High', 'Critical'] as const

export const RISK_TONE: Record<string, { chip: string; dot: string; text: string }> = {
  Low: { chip: 'border-forest-200 bg-forest-50 text-forest-700', dot: '#2f7d4b', text: 'text-forest-700' },
  Moderate: { chip: 'border-amber-200 bg-amber-50 text-amber-700', dot: '#b45309', text: 'text-amber-700' },
  High: { chip: 'border-orange-200 bg-orange-50 text-orange-700', dot: '#c2500f', text: 'text-orange-700' },
  Critical: { chip: 'border-red-200 bg-red-50 text-critical', dot: '#b42318', text: 'text-critical' },
}

export const SOURCE_STATUS: Record<SourceStatus, { label: string; tone: string; dot: string }> = {
  available: { label: 'Available', tone: 'border-forest-200 bg-forest-50 text-forest-700', dot: '#2f7d4b' },
  limited: { label: 'Limited', tone: 'border-amber-200 bg-amber-50 text-amber-700', dot: '#b45309' },
  demonstration: { label: 'Demonstration', tone: 'border-violet-200 bg-violet-50 text-violet-700', dot: '#6d4aa8' },
  unavailable: { label: 'Unavailable', tone: 'border-line bg-paper text-muted', dot: '#9aa59d' },
  planned: { label: 'Planned', tone: 'border-slate-200 bg-slate-50 text-slate-600', dot: '#64748b' },
}

export function RiskBadge({ level, prefix }: { level: string | null | undefined; prefix?: string }) {
  if (!level) return <span className="chip border-line bg-paper text-muted">No risk recorded</span>
  const tone = RISK_TONE[level] ?? { chip: 'border-line bg-paper text-muted' }
  return (
    <span className={`chip ${tone.chip}`}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: RISK_TONE[level]?.dot ?? '#9aa59d' }} />
      {prefix ? `${prefix} ` : ''}
      {level}
    </span>
  )
}

export function SourceStatusBadge({ status }: { status: SourceStatus }) {
  const tone = SOURCE_STATUS[status] ?? SOURCE_STATUS.unavailable
  return (
    <span className={`chip ${tone.tone}`}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: tone.dot }} />
      {tone.label}
    </span>
  )
}

export function ModeBadge({ mode }: { mode: 'real' | 'demo' }) {
  return mode === 'demo' ? (
    <span className="chip border-violet-200 bg-violet-50 text-violet-700">Demonstration data</span>
  ) : (
    <span className="chip border-forest-200 bg-forest-50 text-forest-700">Real evidence only</span>
  )
}

export function DemoBanner({ children }: { children?: ReactNode }) {
  return (
    <div className="flex gap-2.5 rounded-lg border border-violet-200 bg-violet-50 px-3.5 py-2.5">
      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-violet-400 text-[9px] font-bold text-violet-700">
        D
      </span>
      <p className="text-[11.5px] leading-relaxed text-violet-900">
        {children ?? (
          <>
            <span className="font-semibold">Synthetic demonstration scenario.</span> Every observation and finding below
            is generated for demonstration, stored separately with an explicit demo flag, and is not a real measurement
            or leak detection.
          </>
        )}
      </p>
    </div>
  )
}

export function InfraGlyph({ code, size = 18 }: { code: string; size?: number }) {
  const glyphs: Record<string, ReactNode> = {
    natural_gas: <path d="M12 3c3 4 5 7 5 10a5 5 0 0 1-10 0c0-3 2-6 5-10Zm0 5c1.4 1.8 2.3 3.4 2.3 4.8a2.3 2.3 0 1 1-4.6 0c0-1.4.9-3 2.3-4.8Z" />,
    lpg: (
      <>
        <rect x="6" y="7" width="12" height="14" rx="4" />
        <path d="M10 7V4h4v3M9 13h6" />
      </>
    ),
    sewer: <path d="M3 9c3-2 6-2 9 0s6 2 9 0M3 15c3-2 6-2 9 0s6 2 9 0" />,
    industrial: (
      <>
        <path d="M3 21V9l5 3V9l5 3V8h4v13H3Z" />
        <path d="M10 21v-4h4v4M17 4h4v5h-4z" />
      </>
    ),
    biogas: <path d="M12 21c-5-2-7-5-7-9a7 7 0 0 1 14 0c0 4-2 7-7 9Zm0-4V8c2 2 3 3.5 3 5a3 3 0 0 1-6 0c0-1.5 1-3 3-5Z" />,
    landfill: <path d="M3 20h18M5 20c1-5 3-8 7-8s6 3 7 8M9 12V9M14 12V7" />,
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {glyphs[code] ?? glyphs.natural_gas}
    </svg>
  )
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
}

export function locationKindLabel(kind: string): string {
  if (kind === 'verified_state') return 'Verified state / UT'
  if (kind === 'verified_ga') return 'Verified GA record'
  if (kind === 'free_point') return 'User-selected map point'
  return kind.replace(/_/g, ' ')
}

export function investigationStatusLabel(status: string): string {
  if (status === 'insufficient_evidence') return 'Evidence gap recorded'
  if (status === 'completed') return 'Analysis completed'
  return status.replace(/_/g, ' ')
}

export function stateReference(state: LocationState | undefined): { lat: number; lon: number } | null {
  if (!state || state.lat === null || state.lon === null) return null
  return { lat: state.lat, lon: state.lon }
}
