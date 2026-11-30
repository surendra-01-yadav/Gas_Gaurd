const intFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })
const decFmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const dec2Fmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return intFmt.format(n)
}

export function fmtDec(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  if (digits === 0) return intFmt.format(n)
  return digits === 1 ? decFmt.format(n) : dec2Fmt.format(n)
}

export function fmtCompact(n: number | null | undefined): { value: string; unit: string } {
  if (n === null || n === undefined || Number.isNaN(n)) return { value: '—', unit: '' }
  if (Math.abs(n) >= 1e7) return { value: dec2Fmt.format(n / 1e7), unit: 'crore' }
  if (Math.abs(n) >= 1e5) return { value: dec2Fmt.format(n / 1e5), unit: 'lakh' }
  return { value: intFmt.format(n), unit: '' }
}

export function fmtSigned(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  const v = digits === 0 ? intFmt.format(Math.abs(n)) : decFmt.format(Math.abs(n))
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${v}`
}

export function fmtPct(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return `${decFmt.format(n)}%`
}

export function periodShort(period: string): string {
  const [y, m] = period.split('-')
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${months[Number(m) - 1]} ${y.slice(2)}`
}

export function periodLabel(period: string): string {
  const [y, m] = period.split('-')
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  return `${months[Number(m) - 1]} ${y}`
}

export function sectionLabel(section: string): string {
  if (section === 'operational') return 'Operational'
  if (section === 'partially_commissioned') return 'Partially commissioned'
  if (section === 'under_construction') return 'Under construction'
  return section
}

export function sectionTone(section: string): string {
  if (section === 'operational') return 'bg-forest-50 text-forest-700 border-forest-200'
  if (section === 'partially_commissioned') return 'bg-amber-50 text-amber-700 border-amber-200'
  return 'bg-slate-50 text-slate-600 border-slate-200'
}

export function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function downloadCsv(filename: string, rows: unknown[][]): void {
  const body = rows.map((r) => r.map(csvEscape).join(',')).join('\r\n')
  const blob = new Blob(['\ufeff' + body], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** Model plume score: a 0–1 ranking score shown with 3 decimals. Never formatted as a percentage (it is not a probability). */
export function fmtScore(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return n.toFixed(3)
}
