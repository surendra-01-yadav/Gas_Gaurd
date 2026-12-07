import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { fmtPct } from '../format'

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow: string
  title: string
  subtitle: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 border-b border-line pb-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0 max-w-2xl">
        <div className="eyebrow mb-1">{eyebrow}</div>
        <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{title}</h1>
        <p className="mt-1 line-clamp-2 max-w-xl text-[12.5px] leading-relaxed text-muted">{subtitle}</p>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Card({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <div id={id} className={`card ${className}`}>
      {children}
    </div>
  )
}

export function CardHead({
  title,
  hint,
  right,
}: {
  title: string
  hint?: ReactNode
  right?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
      <div className="min-w-0">
        <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
        {hint && <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted">{hint}</p>}
      </div>
      {right && <div className="flex max-w-full flex-wrap items-center gap-2">{right}</div>}
    </div>
  )
}

export function Delta({ value, label }: { value: number | null; label: string }) {
  if (value === null || value === undefined) {
    return (
      <span className="text-[11px] text-muted">
        {label} <span className="text-muted/70">unavailable</span>
      </span>
    )
  }
  const up = value >= 0
  return (
    <span className="text-[11px] text-muted">
      {label}{' '}
      <span className={up ? 'font-medium text-forest-700' : 'font-medium text-critical'}>
        {up ? '▲' : '▼'} {fmtPct(Math.abs(value), 1)}
      </span>
    </span>
  )
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    match: 'border-forest-200 bg-forest-50 text-forest-700',
    discrepancy: 'border-amber-200 bg-amber-50 text-amber-700',
    error: 'border-red-200 bg-red-50 text-critical',
    parsed: 'border-forest-200 bg-forest-50 text-forest-700',
    normalized: 'border-teal-200 bg-teal-100 text-teal-700',
    reference_totals: 'border-slate-200 bg-slate-50 text-slate-600',
  }
  return (
    <span className={`chip ${map[status] ?? 'border-line bg-paper text-muted'}`}>
      {status.replace(/_/g, ' ')}
    </span>
  )
}

export function Loading({ label = 'Loading source-backed data…' }: { label?: string }) {
  return (
    <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-muted">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-line border-t-forest-600" />
      <div className="text-[12px]">{label}</div>
    </div>
  )
}

/** Centred "working" card shown over the page while a long job runs (e.g. an investigation). */
export function BusyOverlay({
  title,
  detail,
  onCancel,
}: {
  title: string
  detail?: ReactNode
  onCancel?: () => void
}) {
  return (
    <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/25" role="status" aria-live="polite" data-testid="busy-overlay">
      <div className="pointer-events-auto flex w-[min(340px,calc(100vw-32px))] flex-col items-center gap-3 rounded-2xl border border-line bg-white px-6 py-6 text-center shadow-float">
        <div className="relative h-11 w-11">
          <div className="absolute inset-0 rounded-full border-[3px] border-forest-100" />
          <div className="absolute inset-0 animate-spin rounded-full border-[3px] border-transparent border-t-forest-600" />
        </div>
        <div className="text-[14px] font-semibold text-ink">{title}</div>
        {detail && <div className="min-h-[18px] text-[12px] leading-snug text-muted">{detail}</div>}
        {onCancel && (
          <button type="button" className="btn h-8 px-3 text-[12px]" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="card m-1 flex min-h-[220px] flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="text-[12px] font-semibold uppercase tracking-[0.12em] text-critical">Data request failed</div>
      <p className="max-w-lg text-[13px] text-muted">
        {message}. Check that the API is running.
      </p>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  )
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 p-8 text-center">
      <div className="text-[13px] font-medium text-ink">{title}</div>
      <p className="max-w-md text-[12px] leading-relaxed text-muted">{body}</p>
    </div>
  )
}

export function SourceLink({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-forest-700 link-underline"
    >
      {children ?? 'Open source PDF'} <span aria-hidden>↗</span>
    </a>
  )
}

export function MetricCell({
  value,
  sub,
}: {
  value: ReactNode
  sub?: ReactNode
}) {
  return (
    <div>
      <div className="font-medium tabular-nums text-ink">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-muted">{sub}</div>}
    </div>
  )
}

export function InfoNote({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'warn' | 'forest' }) {
  const cls =
    tone === 'warn'
      ? 'border-amber-200 bg-amber-50 text-amber-700'
      : tone === 'forest'
        ? 'border-forest-200 bg-forest-50 text-forest-800'
        : 'border-line bg-mist/60 text-muted'
  return <div className={`rounded-lg border px-3.5 py-2.5 text-[12px] leading-relaxed ${cls}`}>{children}</div>
}

export function BreadcrumbLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="text-forest-700 hover:underline">
      {children}
    </Link>
  )
}

export const chartColors = {
  forest: '#2459e8',
  deep: '#1e3ba8',
  teal: '#0891b2',
  amber: '#b45309',
  slate: '#94a0b4',
  grid: '#edf1f7',
  axis: '#6b7890',
  critical: '#b42318',
}

export const tooltipStyle = {
  contentStyle: {
    background: '#ffffff',
    border: '1px solid #e2e8f1',
    borderRadius: 8,
    boxShadow: '0 6px 20px rgba(20,33,58,0.10)',
    fontSize: 12,
    padding: '8px 10px',
  },
  labelStyle: { color: '#14213a', fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: '#5b6880', padding: '1px 0' },
  cursor: { fill: 'rgba(36,89,232,0.05)', stroke: 'rgba(36,89,232,0.15)' },
}
