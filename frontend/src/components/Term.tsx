import type { ReactNode } from 'react'
import { GLOSSARY } from '../plain'

const INDEX = new Map<string, string>()
for (const g of GLOSSARY) {
  for (const k of [g.term, ...(g.also ?? [])]) INDEX.set(k.toLowerCase(), g.plain + (g.example ? ` Example: ${g.example}` : ''))
}

export function explain(word: string): string | undefined {
  return INDEX.get(word.toLowerCase())
}

/** A word with a dotted underline; hovering (or long-press) shows its plain-language meaning from the glossary. */
export function Term({ w, children }: { w: string; children?: ReactNode }) {
  const tip = explain(w)
  if (!tip) return <>{children ?? w}</>
  return (
    <span title={tip} className="cursor-help underline decoration-dotted decoration-slate-400 underline-offset-2" data-term={w}>
      {children ?? w}
    </span>
  )
}
