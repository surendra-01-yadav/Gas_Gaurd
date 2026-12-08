import { createContext, Suspense, useContext, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity,
  BarChart3,
  BrainCircuit,
  ChevronDown,
  Clock3,
  Columns2,
  Database,
  FileText,
  FlaskConical,
  Globe2,
  History,
  LayoutDashboard,
  Map as MapIcon,
  Menu,
  Microscope,
  Radar,
  ShieldCheck,
  X, Layers, Info, BookOpen } from 'lucide-react'
import { type Meta } from '../api'
import ErrorBoundary from './ErrorBoundary'
import { NotificationProvider, Popover, useMotion } from './glass'

export const MetaContext = createContext<Meta | null>(null)

export function useMeta(): Meta {
  const meta = useContext(MetaContext)
  if (!meta) throw new Error('Meta not loaded')
  return meta
}

/** The three primary destinations. Everything else is reached contextually. */
const PRIMARY = [
  { to: '/', label: 'Explore', icon: Globe2, match: (p: string) => p === '/' || p === '/explore' },
  {
    to: '/investigations',
    label: 'Investigations',
    icon: Radar,
    match: (p: string) =>
      ['/investigations', '/live', '/workspace', '/analysis', '/investigate', '/compare', '/timeline', '/dashboard'].some(
        (r) => p === r || p.startsWith(r + '/'),
      ),
  },
  { to: '/events', label: 'Events', icon: Layers, match: (p: string) => p.startsWith('/events') },
  { to: '/reports', label: 'Reports', icon: FileText, match: (p: string) => p.startsWith('/reports') },
  { to: '/about', label: 'About', icon: Info, match: (p: string) => p.startsWith('/about') },
  { to: '/glossary', label: 'Help', icon: BookOpen, match: (p: string) => p.startsWith('/glossary'), compact: true },
]

/** Secondary tabs inside the Investigations module (consolidates Workspace / Dashboard / Compare / Timeline). */
export const INVESTIGATION_TABS = [
  { to: '/investigations', label: 'Live workstation', icon: Radar, alias: ['/live'] },
  { to: '/investigations/history', label: 'History', icon: History, alias: ['/workspace', '/analysis'] },
  { to: '/dashboard', label: 'Activity', icon: LayoutDashboard, alias: [] as string[] },
  { to: '/compare', label: 'Compare', icon: Columns2, alias: [] as string[] },
  { to: '/timeline', label: 'Timeline', icon: Clock3, alias: [] as string[] },
]

/** Contextual tools — data, models and reference views. */
const CONTEXT = [
  {
    group: 'Analysis',
    items: [
      { to: '/pollutants', label: 'Pollutant analysis', hint: 'Seven gases: past records and checks', icon: FlaskConical },
      { to: '/investigate', label: 'Past-data study', hint: 'Look at an area over past years', icon: Microscope },
    ],
  },
  {
    group: 'Data & models',
    items: [
      { to: '/sources', label: 'Data sources', hint: 'Where the data comes from and how old it is', icon: Database },
      { to: '/mlops', label: 'Models in use', hint: 'Which computer models run, and their checks', icon: ShieldCheck },
      { to: '/ml', label: 'Model testing lab', hint: 'How well each model performed', icon: BrainCircuit },
      { to: '/data', label: 'Data coverage', hint: 'Which areas have data, and data checks', icon: Activity },
    ],
  },
  {
    group: 'Infrastructure',
    items: [
      { to: '/national', label: 'National overview', hint: 'Gas network figures from the regulator (PNGRB)', icon: MapIcon },
      { to: '/analytics', label: 'Infrastructure analytics', hint: 'City gas networks and pipelines', icon: BarChart3 },
      { to: '/overview', label: 'Platform overview', hint: 'Summary of all data in GasGuard', icon: LayoutDashboard },
    ],
  },
]

const FULL_BLEED = ['/', '/explore', '/live', '/investigations']

function Logo() {
  return (
    <Link
      to="/"
      aria-label="GasGuard AI home"
      className="glass flex h-11 shrink-0 items-center gap-2 rounded-xl pl-1.5 pr-3 no-underline hover:no-underline"
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-forest-500 to-teal-500 text-white">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path d="M12 3l7.5 3.3v6c0 4.2-3.3 6.9-7.5 8.7-4.2-1.8-7.5-4.5-7.5-8.7v-6L12 3z" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="12" cy="11.5" r="2.4" fill="currentColor" />
        </svg>
      </span>
      <span className="hidden text-[13.5px] font-semibold tracking-tight text-ink sm:inline">
        GasGuard <span className="text-forest-600">AI</span>
      </span>
    </Link>
  )
}

function PrimaryNav({ path }: { path: string }) {
  const { t, reduce } = useMotion()
  return (
    <nav aria-label="Primary" className="glass flex h-11 items-center gap-0.5 rounded-xl p-1">
      {PRIMARY.map((item) => {
        const active = item.match(path)
        const I = item.icon
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            aria-current={active ? 'page' : undefined}
            title={'compact' in item ? 'Help: words explained' : item.label}
            className={`relative flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium no-underline transition-colors duration-150 hover:no-underline ${
              active ? 'text-forest-700' : 'text-muted hover:text-ink'
            }`}
          >
            {active && (
              <motion.span
                layoutId={reduce ? undefined : 'nav-active'}
                transition={t(240)}
                className="absolute inset-0 rounded-lg bg-white shadow-card ring-1 ring-forest-100"
              />
            )}
            <I size={16} className="relative" aria-hidden />
            <span className={`relative hidden ${'compact' in item ? 'xl:inline' : 'lg:inline'}`}>{item.label}</span>
          </NavLink>
        )
      })}
    </nav>
  )
}

function ContextMenu({ path }: { path: string }) {
  const activeInContext = CONTEXT.some((g) => g.items.some((i) => path === i.to || path.startsWith(i.to + '/')))
  return (
    <Popover
      align="right"
      width={300}
      trigger={({ open, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-haspopup="menu"
          className={`glass flex h-11 items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-medium transition-colors duration-150 ${
            open || activeInContext ? 'text-forest-700' : 'text-muted hover:text-ink'
          }`}
        >
          <span className="hidden md:inline">Data &amp; models</span>
          <span className="md:hidden">More</span>
          <ChevronDown size={14} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </button>
      )}
    >
      {(close) => (
        <div role="menu" className="max-h-[70vh] overflow-y-auto scroll-thin">
          {CONTEXT.map((g) => (
            <div key={g.group} className="mb-1 last:mb-0">
              <div className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted/80">{g.group}</div>
              {g.items.map((i) => {
                const I = i.icon
                const active = path === i.to || path.startsWith(i.to + '/')
                return (
                  <NavLink
                    key={i.to}
                    to={i.to}
                    role="menuitem"
                    onClick={close}
                    className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 no-underline transition-colors duration-150 hover:no-underline ${
                      active ? 'bg-forest-50 text-forest-700' : 'text-ink hover:bg-mist'
                    }`}
                  >
                    <I size={16} className={active ? 'text-forest-600' : 'text-muted'} aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-[12.5px] font-medium">{i.label}</span>
                      <span className="block truncate text-[11px] text-muted">{i.hint}</span>
                    </span>
                  </NavLink>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </Popover>
  )
}

/** Secondary navigation shown on the non-map Investigations pages. */
export function InvestigationTabs({ path }: { path: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <div className="seg max-w-full overflow-x-auto scroll-thin" role="tablist" aria-label="Investigations">
        {INVESTIGATION_TABS.map((tab) => {
          const active = path === tab.to || tab.alias.some((a) => path === a || path.startsWith(a + '/'))
          const I = tab.icon
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              end
              role="tab"
              aria-selected={active}
              className={`seg-item flex shrink-0 items-center gap-1.5 no-underline hover:no-underline ${active ? 'seg-item-active' : ''}`}
            >
              <I size={14} aria-hidden />
              {tab.label}
            </NavLink>
          )
        })}
      </div>
    </div>
  )
}

function MobileSheet({ open, onClose, path }: { open: boolean; onClose: () => void; path: string }) {
  const { t } = useMotion()
  const groups = [{ group: 'Investigations', items: INVESTIGATION_TABS.map((x) => ({ to: x.to, label: x.label, icon: x.icon })) }, ...CONTEXT]
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[85] lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={t(180)}>
          <div className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" onClick={onClose} />
          <motion.div
            initial={{ x: 24, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 24, opacity: 0 }}
            transition={t(240)}
            className="glass-strong absolute inset-y-2 right-2 flex w-[300px] max-w-[calc(100vw-16px)] flex-col rounded-2xl"
          >
            <div className="flex items-center justify-between border-b border-line/70 px-4 py-3">
              <span className="text-[13px] font-semibold text-ink">Navigate</span>
              <button className="icon-btn h-8 w-8" onClick={onClose} aria-label="Close navigation">
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 scroll-thin">
              {groups.map((g) => (
                <div key={g.group} className="mb-2">
                  <div className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted/80">{g.group}</div>
                  {g.items.map((i) => {
                    const I = i.icon
                    return (
                      <NavLink
                        key={i.to}
                        to={i.to}
                        end
                        onClick={onClose}
                        className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] no-underline hover:no-underline ${
                          path === i.to ? 'bg-forest-50 font-medium text-forest-700' : 'text-ink hover:bg-mist'
                        }`}
                      >
                        <I size={16} className="text-muted" aria-hidden />
                        {i.label}
                      </NavLink>
                    )
                  })}
                </div>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Shown while a lazily loaded page chunk downloads (route-level code splitting). */
function RouteFallback({ full }: { full: boolean }) {
  if (full) return <div className="flex h-[100dvh] items-center justify-center text-[12.5px] text-muted" aria-busy="true">Loading workspace…</div>
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading page">
      <div className="skeleton h-7 w-56" />
      <div className="skeleton h-4 w-96 max-w-full" />
      <div className="skeleton mt-3 h-64 w-full rounded-2xl" />
    </div>
  )
}

export default function Shell({ meta }: { meta: Meta }) {
  const location = useLocation()
  const path = location.pathname.replace(/\/+$/, '') || '/'
  const [mobileOpen, setMobileOpen] = useState(false)
  const fullBleed = FULL_BLEED.includes(path)
  const { reduce, t } = useMotion()
  const invFamily = PRIMARY[1].match(path) && !fullBleed

  const bar = (
    <div className="pointer-events-none flex items-center gap-2 px-3 pt-3 md:px-4">
      <div className="pointer-events-auto">
        <Logo />
      </div>
      <div className="pointer-events-auto mx-auto">
        <PrimaryNav path={path} />
      </div>
      <div className="pointer-events-auto hidden lg:block">
        <ContextMenu path={path} />
      </div>
      <button
        className="glass pointer-events-auto flex h-11 w-11 items-center justify-center rounded-xl text-muted lg:hidden"
        onClick={() => setMobileOpen(true)}
        aria-label="Open navigation"
      >
        <Menu size={18} />
      </button>
    </div>
  )

  return (
    <MetaContext.Provider value={meta}>
      <NotificationProvider>
        <div className={`min-h-screen bg-paper ${fullBleed ? 'gg-onblack' : ''}`}>
          {fullBleed ? (
            <header className="pointer-events-none fixed inset-x-0 top-0 z-[60]">{bar}</header>
          ) : (
            <header className="sticky top-0 z-[60] bg-gradient-to-b from-paper via-paper/90 to-paper/0 pb-3">{bar}</header>
          )}

          <main className={fullBleed ? 'w-full' : 'mx-auto w-full max-w-[1440px] px-4 pb-14 pt-3 md:px-6'}>
            {invFamily && <InvestigationTabs path={path} />}
            <ErrorBoundary label="Page" resetKey={location.pathname}>
              <Suspense fallback={<RouteFallback full={fullBleed} />}>
                {fullBleed ? (
                  <Outlet />
                ) : (
                  <motion.div key={path} initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={t(220)}>
                    <Outlet />
                  </motion.div>
                )}
              </Suspense>
            </ErrorBoundary>
            {!fullBleed && (
              <footer className="mt-10 border-t border-line pt-3 text-[11px] text-muted">
                Potential anomalies only, not confirmed leaks. Scores are rankings, not probabilities.
              </footer>
            )}
          </main>

          <MobileSheet open={mobileOpen} onClose={() => setMobileOpen(false)} path={path} />
        </div>
      </NotificationProvider>
    </MetaContext.Provider>
  )
}
