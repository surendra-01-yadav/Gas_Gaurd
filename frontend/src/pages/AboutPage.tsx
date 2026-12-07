import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  BrainCircuit,
  Check,
  ChevronRight,
  CloudSun,
  FileText,
  Globe2,
  Map as MapIcon,
  MapPin,
  Plane,
  Satellite,
  SearchCheck,
  ShieldCheck,
  X,
  type LucideIcon,
} from 'lucide-react'
import { DISCLAIMER } from './about/content'

/* Plain-language About page. The full technical write-up lives at /about/technical. */

const STEPS: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: MapPin, title: 'Pick an area', text: 'A state, a city, a point or a shape you draw on the globe.' },
  { icon: Satellite, title: 'Get satellite data', text: 'The newest methane readings from the Sentinel-5P satellite.' },
  { icon: BrainCircuit, title: 'AI looks for unusual spots', text: 'Each ~28 km square gets a score for how unusual it is.' },
  { icon: SearchCheck, title: 'Check and report', text: 'Spots are compared with other sources and saved as a report.' },
]

const FEATURES: { icon: LucideIcon; title: string; text: string; to: string; cta: string }[] = [
  { icon: Globe2, title: 'See it on a 3D globe', text: 'Unusual methane spots drawn on a map of India.', to: '/', cta: 'Open Explore' },
  { icon: ShieldCheck, title: 'Evidence for every spot', text: 'Aircraft and satellite plume records, fires and weather nearby.', to: '/investigations', cta: 'Run an investigation' },
  { icon: FileText, title: 'Download a PDF report', text: 'Every investigation is saved and can be exported.', to: '/reports', cta: 'View reports' },
]

const CAN = [
  'Spot areas where methane is higher than usual',
  'Show the evidence that supports each spot',
  'Keep a history you can reopen and compare',
]

const CANNOT = [
  'Confirm a leak or name its source',
  'See a single pipe or building (each square is ~28 km)',
  'Replace measurements taken on the ground',
]

const SOURCES: { icon: LucideIcon; name: string; role: string }[] = [
  { icon: Satellite, name: 'Sentinel-5P', role: 'Main methane data' },
  { icon: Plane, name: 'NASA EMIT · Carbon Mapper', role: 'Plume records for checking' },
  { icon: CloudSun, name: 'ERA5-Land · Open-Meteo', role: 'Wind and weather' },
  { icon: MapIcon, name: 'OpenStreetMap · GeoNames', role: 'Places and maps' },
]

function SectionTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-5 text-center">
      <h2 className="text-[22px] font-semibold tracking-tight text-ink">{title}</h2>
      {sub && <p className="mt-1 text-[13.5px] text-muted">{sub}</p>}
    </div>
  )
}

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-[1040px] pb-6" data-testid="about-page">
      {/* hero */}
      <header className="rounded-3xl border border-line/80 bg-gradient-to-br from-white to-forest-50/70 px-6 py-12 text-center md:px-12 md:py-16">
        <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-forest-500 to-teal-500 text-white shadow-glass">
          <Satellite size={24} aria-hidden />
        </span>
        <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.025em] text-ink md:text-[38px]">
          Finding unusual methane over India
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-[15px] leading-relaxed text-muted">
          GasGuard AI uses satellite data and machine learning to show where methane looks higher than normal.
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-2">
          <Link to="/" className="btn btn-primary h-10 px-5 text-[13px] no-underline hover:no-underline">
            Start exploring <ArrowRight size={15} aria-hidden />
          </Link>
          <a href="#how" className="btn h-10 px-5 text-[13px] no-underline hover:no-underline">How it works</a>
        </div>
      </header>

      {/* how it works */}
      <section id="how" className="scroll-mt-24 pt-14">
        <SectionTitle title="How it works" sub="Four steps, from a place to a report." />
        <ol className="flex flex-col items-stretch gap-3 md:flex-row md:items-center">
          {STEPS.map((step, i) => {
            const Icon = step.icon
            return (
              <Fragment key={step.title}>
                <li className="card flex flex-1 flex-col items-center px-4 py-6 text-center">
                  <span className="relative mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-forest-50 text-forest-700">
                    <Icon size={22} aria-hidden />
                    <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-forest-600 text-[10.5px] font-semibold text-white">
                      {i + 1}
                    </span>
                  </span>
                  <div className="text-[14px] font-semibold text-ink">{step.title}</div>
                  <p className="mt-1 text-[12.5px] leading-snug text-muted">{step.text}</p>
                </li>
                {i < STEPS.length - 1 && (
                  <ChevronRight size={20} className="mx-auto shrink-0 rotate-90 text-slate-300 md:rotate-0" aria-hidden />
                )}
              </Fragment>
            )
          })}
        </ol>
      </section>

      {/* what you get */}
      <section className="pt-14">
        <SectionTitle title="What you can do" />
        <div className="grid gap-3 md:grid-cols-3">
          {FEATURES.map((f) => {
            const Icon = f.icon
            return (
              <div key={f.title} className="card flex flex-col p-5">
                <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
                  <Icon size={20} aria-hidden />
                </span>
                <div className="text-[14px] font-semibold text-ink">{f.title}</div>
                <p className="mt-1 flex-1 text-[12.5px] leading-snug text-muted">{f.text}</p>
                <Link to={f.to} className="mt-4 inline-flex items-center gap-1 text-[12.5px] font-medium">
                  {f.cta} <ArrowRight size={13} aria-hidden />
                </Link>
              </div>
            )
          })}
        </div>
      </section>

      {/* can / cannot */}
      <section className="pt-14">
        <SectionTitle title="Good to know" />
        <div className="grid gap-3 md:grid-cols-2">
          <div className="card p-5">
            <div className="mb-3 text-[14px] font-semibold text-emerald-700">What it can do</div>
            <ul className="space-y-2.5">
              {CAN.map((t) => (
                <li key={t} className="flex items-start gap-2.5 text-[13px] text-ink">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700"><Check size={13} aria-hidden /></span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <div className="card p-5">
            <div className="mb-3 text-[14px] font-semibold text-rose-700">What it cannot do</div>
            <ul className="space-y-2.5">
              {CANNOT.map((t) => (
                <li key={t} className="flex items-start gap-2.5 text-[13px] text-ink">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-700"><X size={13} aria-hidden /></span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="mx-auto mt-4 max-w-2xl text-center text-[12px] leading-relaxed text-muted" data-testid="about-disclaimer">
          {DISCLAIMER} AI scores rank how unusual a spot is; they are not probabilities.
        </p>
      </section>

      {/* data */}
      <section className="pt-14">
        <SectionTitle title="Where the data comes from" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {SOURCES.map((s) => {
            const Icon = s.icon
            return (
              <div key={s.name} className="card flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-mist text-ink/70">
                  <Icon size={18} aria-hidden />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold leading-snug text-ink">{s.name}</div>
                  <div className="text-[12px] text-muted">{s.role}</div>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* more */}
      <section className="mt-14 flex flex-col items-center gap-3 rounded-2xl border border-line bg-white px-6 py-7 text-center md:flex-row md:justify-between md:text-left">
        <div>
          <div className="text-[14px] font-semibold text-ink">Want the technical details?</div>
          <p className="mt-0.5 text-[12.5px] text-muted">AI models, accuracy, training data, architecture and limitations.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/about/technical" className="btn h-9 px-4 no-underline hover:no-underline">Technical details</Link>
          <Link to="/sources" className="btn h-9 px-4 no-underline hover:no-underline">Data sources</Link>
        </div>
      </section>
    </div>
  )
}
