import { useMemo, useState } from 'react'
import { GLOSSARY } from '../plain'

/** Every technical word used in GasGuard, explained in everyday language. */
export default function GlossaryPage() {
  const [q, setQ] = useState('')
  const items = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return GLOSSARY
    return GLOSSARY.filter((g) => [g.term, g.plain, ...(g.also ?? [])].some((x) => x.toLowerCase().includes(s)))
  }, [q])
  return (
    <div className="mx-auto max-w-3xl py-6" data-testid="glossary-page">
      <h1 className="text-2xl font-semibold text-ink">Words explained</h1>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
        GasGuard uses satellites to look for methane, the main gas in natural gas. These are the words you will see in the app,
        in plain language. If a word on any screen is underlined with dots, hover over it for the same explanation.
      </p>

      <section className="mt-4 rounded-xl border border-line/70 bg-white/75 p-4">
        <h2 className="text-[15px] font-semibold text-ink">GasGuard in four sentences</h2>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[13px] leading-relaxed text-ink">
          <li>A satellite measures how much methane is in the air over every part of India, in squares about 28 km wide.</li>
          <li>GasGuard compares each square with its usual level and flags squares with more methane than normal.</li>
          <li>Sharper satellites (Tanager, NASA EMIT) photograph individual gas plumes; when they have seen one in your area, GasGuard lists it first.</li>
          <li>Every flag is a lead to check, not proof of a leak: only a ground visit can confirm where gas escapes and why.</li>
        </ol>
      </section>

      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search a word, e.g. baseline, ppb, recall"
        className="mt-4 w-full rounded-lg border border-line bg-white px-3 py-2 text-[13px]"
        aria-label="Search the glossary"
      />

      <dl className="mt-3 space-y-2">
        {items.map((g) => (
          <div key={g.term} className="rounded-lg border border-line/60 bg-white/80 p-3" data-testid="glossary-entry">
            <dt className="text-[14px] font-semibold text-ink">{g.term}</dt>
            <dd className="mt-0.5 text-[13px] leading-relaxed text-ink/90">{g.plain}</dd>
            {g.example && <dd className="mt-1 text-[12.5px] text-muted">Example: {g.example}</dd>}
            {g.also && g.also.length > 0 && <dd className="mt-1 text-[11.5px] text-muted">Also shown as: {g.also.join(', ')}</dd>}
          </div>
        ))}
        {items.length === 0 && <p className="text-[13px] text-muted">No word matches “{q}”.</p>}
      </dl>
    </div>
  )
}
