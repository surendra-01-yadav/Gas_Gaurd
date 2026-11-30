/**
 * GasGuard light-glass component kit.
 *
 * Reusable primitives for the redesigned interface: glass panels, buttons, icon buttons,
 * search, popovers/dropdowns, tooltips, modals, notifications, skeletons, status indicators,
 * collapsible sections and side panels. Light theme only.
 *
 * Motion: every animation is 150–300 ms and is disabled when the user prefers reduced motion.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { AnimatePresence, motion, useReducedMotion, type Transition } from 'framer-motion'
import { ChevronDown, Search, X, CheckCircle2, AlertTriangle, Info, XCircle } from 'lucide-react'

/* ------------------------------------------------------------------ motion */

export function useMotion() {
  const reduce = useReducedMotion()
  const t = (ms = 200): Transition => (reduce ? { duration: 0 } : { duration: ms / 1000, ease: [0.2, 0.8, 0.2, 1] })
  return { reduce: !!reduce, t }
}

/** Fade-and-rise used for route transitions and panels. */
export function MotionPage({ children, motionKey }: { children: ReactNode; motionKey: string }) {
  const { reduce, t } = useMotion()
  return (
    <motion.div
      key={motionKey}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={t(220)}
    >
      {children}
    </motion.div>
  )
}

/* ------------------------------------------------------------------ surfaces */

export function GlassPanel({
  children,
  className = '',
  strong = false,
  as: As = 'div',
  ...rest
}: {
  children: ReactNode
  className?: string
  strong?: boolean
  as?: 'div' | 'section' | 'aside' | 'nav' | 'header'
} & Record<string, unknown>) {
  return (
    <As className={`${strong ? 'glass-strong' : 'glass'} rounded-2xl ${className}`} {...rest}>
      {children}
    </As>
  )
}

/* ------------------------------------------------------------------ buttons */

type BtnVariant = 'primary' | 'secondary' | 'ghost'
export function Button({
  variant = 'secondary',
  icon,
  children,
  className = '',
  ...rest
}: { variant?: BtnVariant; icon?: ReactNode; children?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const v = variant === 'primary' ? 'btn btn-primary' : variant === 'ghost' ? 'btn btn-ghost' : 'btn'
  return (
    <button className={`${v} ${className}`} {...rest}>
      {icon}
      {children}
    </button>
  )
}

export function IconButton({
  label,
  active = false,
  children,
  className = '',
  tooltip = true,
  ...rest
}: { label: string; active?: boolean; children: ReactNode; tooltip?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const btn = (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active || undefined}
      className={`icon-btn ${active ? 'icon-btn-active' : ''} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
  return tooltip ? <Tooltip label={label}>{btn}</Tooltip> : btn
}

/* ------------------------------------------------------------------ tooltip */

export function Tooltip({
  label,
  children,
  side = 'bottom',
}: {
  label: ReactNode
  children: ReactNode
  side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number>()
  const { t } = useMotion()
  const id = useId()
  const pos =
    side === 'top'
      ? 'bottom-full left-1/2 mb-2 -translate-x-1/2'
      : side === 'left'
        ? 'right-full top-1/2 mr-2 -translate-y-1/2'
        : side === 'right'
          ? 'left-full top-1/2 ml-2 -translate-y-1/2'
          : 'top-full left-1/2 mt-2 -translate-x-1/2'
  const show = () => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(true), 350)
  }
  const hide = () => {
    window.clearTimeout(timer.current)
    setOpen(false)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      aria-describedby={open ? id : undefined}
    >
      {children}
      <AnimatePresence>
        {open && (
          <motion.span
            id={id}
            role="tooltip"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={t(150)}
            className={`pointer-events-none absolute z-[80] whitespace-nowrap rounded-md bg-ink/90 px-2 py-1 text-[11px] font-medium text-white shadow-float ${pos}`}
          >
            {label}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}

/* ------------------------------------------------------------------ popover / dropdown */

export function Popover({
  trigger,
  children,
  align = 'left',
  side = 'bottom',
  width = 240,
  open: controlledOpen,
  onOpenChange,
  className = '',
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  align?: 'left' | 'right'
  side?: 'bottom' | 'top'
  width?: number
  open?: boolean
  onOpenChange?: (o: boolean) => void
  className?: string
}) {
  const [inner, setInner] = useState(false)
  const open = controlledOpen ?? inner
  const set = useCallback(
    (o: boolean) => {
      if (controlledOpen === undefined) setInner(o)
      onOpenChange?.(o)
    },
    [controlledOpen, onOpenChange],
  )
  const wrap = useRef<HTMLDivElement>(null)
  const { t } = useMotion()
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) set(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && set(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, set])
  const close = () => set(false)
  return (
    <div ref={wrap} className={`relative ${className}`}>
      {trigger({ open, toggle: () => set(!open) })}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: side === 'bottom' ? -4 : 4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: side === 'bottom' ? -4 : 4 }}
            transition={t(160)}
            style={{ width }}
            className={`glass-strong absolute z-[70] rounded-xl p-1.5 ${align === 'right' ? 'right-0' : 'left-0'} ${
              side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
            }`}
          >
            {typeof children === 'function' ? children(close) : children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export function MenuItem({
  icon,
  children,
  hint,
  active,
  onClick,
}: {
  icon?: ReactNode
  children: ReactNode
  hint?: ReactNode
  active?: boolean
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors duration-150 ${
        active ? 'bg-forest-50 font-medium text-forest-700' : 'text-ink hover:bg-mist'
      }`}
    >
      {icon && <span className="shrink-0 text-muted">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
        {hint && <span className="block truncate text-[11px] text-muted">{hint}</span>}
      </span>
    </button>
  )
}

/* ------------------------------------------------------------------ search */

export function SearchField({
  value,
  onChange,
  placeholder = 'Search',
  className = '',
  inputProps = {},
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  inputProps?: Record<string, unknown>
}) {
  return (
    <label className={`relative flex items-center ${className}`}>
      <Search size={15} className="pointer-events-none absolute left-3 text-muted" aria-hidden />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-9 w-full rounded-lg border border-line bg-white/90 pl-9 pr-8 text-[13px] text-ink placeholder:text-muted/70 focus:border-forest-400 focus:outline-none"
        {...inputProps}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange('')}
          className="absolute right-2 rounded p-0.5 text-muted hover:text-ink"
        >
          <X size={14} />
        </button>
      )}
    </label>
  )
}

/* ------------------------------------------------------------------ status */

export type StatusTone = 'ok' | 'warn' | 'error' | 'info' | 'idle' | 'running'
const toneDot: Record<StatusTone, string> = {
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  error: 'bg-red-500',
  info: 'bg-forest-500',
  idle: 'bg-slate-300',
  running: 'bg-teal-500',
}
export function StatusDot({ tone = 'idle', pulse = false }: { tone?: StatusTone; pulse?: boolean }) {
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0">
      {pulse && <span className={`absolute inset-0 animate-ping rounded-full opacity-60 ${toneDot[tone]}`} />}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${toneDot[tone]}`} />
    </span>
  )
}

export function StatusPill({ tone = 'idle', children }: { tone?: StatusTone; children: ReactNode }) {
  const cls: Record<StatusTone, string> = {
    ok: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    warn: 'border-amber-200 bg-amber-50 text-amber-700',
    error: 'border-red-200 bg-red-50 text-red-700',
    info: 'border-forest-200 bg-forest-50 text-forest-700',
    idle: 'border-line bg-mist text-muted',
    running: 'border-teal-100 bg-teal-50 text-teal-700',
  }
  return (
    <span className={`chip ${cls[tone]}`}>
      <StatusDot tone={tone} pulse={tone === 'running'} />
      {children}
    </span>
  )
}

/* ------------------------------------------------------------------ skeleton */

export function Skeleton({ className = 'h-4 w-full' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden />
}

/* ------------------------------------------------------------------ collapsible */

export function Collapsible({
  title,
  icon,
  defaultOpen = false,
  right,
  children,
  className = '',
  testId,
}: {
  title: ReactNode
  icon?: ReactNode
  defaultOpen?: boolean
  right?: ReactNode
  children: ReactNode
  className?: string
  testId?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  const { t } = useMotion()
  return (
    <div className={className} data-testid={testId}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left text-[12.5px] font-semibold text-ink hover:text-forest-700"
      >
        {icon && <span className="text-muted">{icon}</span>}
        <span className="flex-1">{title}</span>
        {right}
        <ChevronDown size={15} className={`text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={t(220)}
            className="overflow-hidden"
          >
            <div className="pb-1 pt-1">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------------------------------------------ side panel */

export function SidePanel({
  open,
  onClose,
  title,
  children,
  side = 'right',
  width = 380,
  className = '',
  testId,
}: {
  open: boolean
  onClose?: () => void
  title?: ReactNode
  children: ReactNode
  side?: 'left' | 'right'
  width?: number
  className?: string
  testId?: string
}) {
  const { reduce, t } = useMotion()
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          data-testid={testId}
          initial={reduce ? false : { opacity: 0, x: side === 'right' ? 16 : -16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: side === 'right' ? 16 : -16 }}
          transition={t(240)}
          style={{ width }}
          className={`glass-strong flex max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl ${className}`}
        >
          {(title || onClose) && (
            <div className="flex items-center gap-2 border-b border-line/70 px-4 py-2.5">
              <div className="min-w-0 flex-1 text-[13px] font-semibold text-ink">{title}</div>
              {onClose && (
                <IconButton label="Close panel" onClick={onClose} className="h-7 w-7">
                  <X size={15} />
                </IconButton>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">{children}</div>
        </motion.aside>
      )}
    </AnimatePresence>
  )
}

/* ------------------------------------------------------------------ modal */

export function Modal({
  open,
  onClose,
  title,
  children,
  width = 520,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  children: ReactNode
  width?: number
}) {
  const { t } = useMotion()
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[90] flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={t(180)}
        >
          <div className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" onClick={onClose} />
          <motion.div
            role="dialog"
            aria-modal="true"
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8 }}
            transition={t(220)}
            style={{ width }}
            className="glass-strong relative max-h-[85vh] max-w-full overflow-y-auto rounded-2xl scroll-thin"
          >
            <div className="flex items-center gap-2 border-b border-line/70 px-5 py-3">
              <div className="flex-1 text-[14px] font-semibold text-ink">{title}</div>
              <IconButton label="Close" onClick={onClose} className="h-7 w-7">
                <X size={15} />
              </IconButton>
            </div>
            <div className="p-5">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* ------------------------------------------------------------------ notifications */

type Toast = { id: number; tone: 'ok' | 'warn' | 'error' | 'info'; title: string; body?: string }
const ToastCtx = createContext<(t: Omit<Toast, 'id'>) => void>(() => {})
export const useNotify = () => useContext(ToastCtx)

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([])
  const { t } = useMotion()
  const notify = useCallback((n: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random()
    setItems((xs) => [...xs.slice(-3), { ...n, id }])
    window.setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 5000)
  }, [])
  const icon = { ok: CheckCircle2, warn: AlertTriangle, error: XCircle, info: Info }
  const color = { ok: 'text-emerald-600', warn: 'text-amber-600', error: 'text-red-600', info: 'text-forest-600' }
  return (
    <ToastCtx.Provider value={notify}>
      {children}
      <div className={`pointer-events-none fixed bottom-4 right-4 z-[95] flex w-[320px] max-w-[calc(100vw-32px)] flex-col gap-2 ${items.length ? '' : 'hidden'}`} aria-live="polite">
        <AnimatePresence>
          {items.map((n) => {
            const I = icon[n.tone]
            return (
              <motion.div
                key={n.id}
                layout
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, x: 20 }}
                transition={t(220)}
                className="glass-strong pointer-events-auto flex gap-2.5 rounded-xl px-3.5 py-3"
              >
                <I size={17} className={`mt-px shrink-0 ${color[n.tone]}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-semibold text-ink">{n.title}</div>
                  {n.body && <div className="mt-0.5 text-[11.5px] leading-snug text-muted">{n.body}</div>}
                </div>
                <button
                  className="self-start text-muted hover:text-ink"
                  aria-label="Dismiss"
                  onClick={() => setItems((xs) => xs.filter((x) => x.id !== n.id))}
                >
                  <X size={14} />
                </button>
              </motion.div>
            )
          })}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  )
}

/* ------------------------------------------------------------------ segmented control */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
}: {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  ariaLabel: string
  className?: string
}) {
  return (
    <div className={`seg ${className}`} role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`seg-item ${value === o.value ? 'seg-item-active' : ''}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
