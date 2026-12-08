import { useMemo, useState } from 'react'
import { Clock3, Pencil, Star } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { postApi, useApi } from '../api'
import { EmptyState, ErrorState, Loading } from '../components/ui'
import { formatWhen } from '../components/investigation'

export interface WorkspaceItem {
  kind: 'live' | 'historical'
  id: string
  created_at: string
  status: 'ANOMALY_DETECTED' | 'MODEL_ANOMALY_NO_ENHANCEMENT' | 'NO_ANOMALY_DETECTED' | 'INSUFFICIENT_EVIDENCE' | 'LIVE_DATA_UNAVAILABLE'
  freshness: string | null
  label: string | null
  state: string | null
  lat: number | null
  lon: number | null
  observation_time: string | null
  window: [string | null, string | null]
  methane_ppb: number | null
  deviation_ppb: number | null
  model: string | null
  model_score: number | null
  evidence_quality: string | null
  findings: number | null
  archived: boolean
  bookmarked: boolean
  note: string | null
  origin: string
  url: string
}

interface SearchResponse {
  total: number
  total_all: number
  archived_hidden: number
  items: WorkspaceItem[]
  notes: { model_score: string }
}

export const STATUS_LABEL: Record<WorkspaceItem['status'], string> = {
  ANOMALY_DETECTED: 'Higher-than-normal gas found',
  MODEL_ANOMALY_NO_ENHANCEMENT: 'Computer flag only · gas not higher',
  NO_ANOMALY_DETECTED: 'Nothing unusual found (not an all-clear)',
  INSUFFICIENT_EVIDENCE: 'Not enough data to tell',
  LIVE_DATA_UNAVAILABLE: 'No new satellite data',
}
export const STATUS_TONE: Record<WorkspaceItem['status'], string> = {
  ANOMALY_DETECTED: 'border-amber-300 bg-amber-50 text-amber-900',
  MODEL_ANOMALY_NO_ENHANCEMENT: 'border-sky-300 bg-sky-50 text-sky-800',
  NO_ANOMALY_DETECTED: 'border-forest-300 bg-emerald-50 text-emerald-900',
  INSUFFICIENT_EVIDENCE: 'border-slate-300 bg-slate-50 text-slate-700',
  LIVE_DATA_UNAVAILABLE: 'border-rose-300 bg-rose-50 text-rose-800',
}

export function KindBadge({ kind }: { kind: 'live' | 'historical' }) {
  return kind === 'live' ? (
    <span className="chip border-forest-300 bg-emerald-50 font-mono text-[10.5px] uppercase text-emerald-800">Live</span>
  ) : (
    <span className="chip border-violet-300 bg-violet-50 font-mono text-[10.5px] uppercase text-violet-800">Historical</span>
  )
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export default function WorkspacePage() {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState('')
  const [state, setState] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [quality, setQuality] = useState('')
  const [sort, setSort] = useState('newest')
  const [bookmarked, setBookmarked] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [hideQa, setHideQa] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [noteFor, setNoteFor] = useState<WorkspaceItem | null>(null)
  const [noteText, setNoteText] = useState('')

  const query = useMemo(() => {
    const p = new URLSearchParams({ limit: '500', sort })
    if (q.trim()) p.set('q', q.trim())
    if (kind) p.set('kind', kind)
    if (status) p.set('status', status)
    if (state) p.set('state', state)
    if (dateFrom) p.set('date_from', dateFrom)
    if (dateTo) p.set('date_to', dateTo)
    if (quality) p.set('quality', quality)
    if (bookmarked) p.set('bookmarked', 'true')
    if (showArchived) p.set('include_archived', 'true')
    p.set('_', String(nonce))
    return p.toString()
  }, [q, kind, status, state, dateFrom, dateTo, quality, sort, bookmarked, showArchived, nonce])
  const res = useApi<SearchResponse>(`/workspace/investigations?${query}`)
  const items = (res.data?.items ?? []).filter((it) => !(hideQa && it.origin === 'qa'))
  const states = useMemo(() => [...new Set((res.data?.items ?? []).map((i) => i.state).filter(Boolean))].sort() as string[], [res.data])
  const key = (it: WorkspaceItem) => `${it.kind}:${it.id}`
  const toggle = (it: WorkspaceItem) =>
    setSelected((cur) => (cur.includes(key(it)) ? cur.filter((k) => k !== key(it)) : [...cur, key(it)]))

  const meta = async (it: WorkspaceItem, body: Record<string, unknown>) => {
    setBusy(key(it))
    try {
      await postApi(`/workspace/investigations/${it.kind}/${encodeURIComponent(it.id)}/meta`, body)
      setNonce((n) => n + 1)
    } catch (e) {
      setMessage((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const archiveSelected = async (archived: boolean) => {
    if (!selected.length) return
    const verb = archived ? 'Archive' : 'Restore'
    if (!window.confirm(`${verb} ${selected.length} investigation(s)?\n\nArchiving only hides records from default lists. Nothing is deleted, and archived records can be restored with "Show archived".`)) return
    try {
      const r = await postApi<{ updated: number }>('/workspace/archive', {
        items: selected.map((k) => ({ kind: k.split(':')[0], id: k.slice(k.indexOf(':') + 1) })),
        archived,
      })
      setMessage(`${verb}d ${r.updated} investigation(s). Nothing was deleted.`)
      setSelected([])
      setNonce((n) => n + 1)
    } catch (e) {
      setMessage((e as Error).message)
    }
  }
  const exportSelected = () => {
    const rowsOut = items.filter((it) => !selected.length || selected.includes(key(it)))
    const head = ['kind', 'id', 'created_at', 'status', 'label', 'state', 'lat', 'lon', 'observation_time', 'window_start', 'window_end',
      'methane_ppb', 'deviation_ppb', 'model', 'model_plume_score', 'evidence_quality', 'findings', 'bookmarked', 'archived', 'note']
    const lines = [head.join(',')].concat(rowsOut.map((it) => [it.kind, it.id, it.created_at, it.status, it.label, it.state, it.lat, it.lon,
      it.observation_time, it.window[0], it.window[1], it.methane_ppb, it.deviation_ppb, it.model, it.model_score, it.evidence_quality,
      it.findings, it.bookmarked, it.archived, it.note].map(csvCell).join(',')))
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `gasguard-investigations-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const compare = () => navigate(`/compare?items=${encodeURIComponent(selected.slice(0, 4).join(','))}`)
  const saveNote = async () => {
    if (!noteFor) return
    await meta(noteFor, { note: noteText })
    setNoteFor(null)
  }

  const field = 'h-9 rounded-lg border border-line bg-white px-2.5 text-[12px] text-ink focus:border-forest-300 focus:outline-none'
  return (
    <div data-testid="workspace-page">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div>
          <div className="eyebrow mb-1">Investigation workspace</div>
          <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">All investigations</h1>
          <p className="mt-1 max-w-[760px] text-[12.5px] text-muted">
            Live and archive investigations in one list. Archiving is reversible.
          </p>
        </div>
        <div className="flex gap-2">
          <Link to="/dashboard" className="btn h-8 px-3 text-[11px]">Dashboard</Link>
          <Link to="/timeline" className="btn h-8 px-3 text-[11px]">Area timeline</Link>
        </div>
      </div>

      <div className="card mb-4 grid items-center gap-2.5 p-4 sm:grid-cols-2 lg:grid-cols-6" data-testid="workspace-filters">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ID, place, state, note or 'lat, lon'" className={`${field} lg:col-span-2`} data-testid="workspace-search" />
        <select value={kind} onChange={(e) => setKind(e.target.value)} className={field} aria-label="Pipeline">
          <option value="">Live + historical</option><option value="live">Live only</option><option value="historical">Historical only</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={field} aria-label="Status" data-testid="workspace-status">
          <option value="">Any status</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={state} onChange={(e) => setState(e.target.value)} className={field} aria-label="State">
          <option value="">Any state</option>
          {states.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} className={field} aria-label="Sort" data-testid="workspace-sort">
          <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
          <option value="score">Highest model plume score</option><option value="location">Location</option>
        </select>
        <label className="flex items-center gap-2 text-[12px] text-muted"><span className="w-9 shrink-0">From</span><input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={`${field} min-w-0 flex-1`} /></label>
        <label className="flex items-center gap-2 text-[12px] text-muted"><span className="w-9 shrink-0">To</span><input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={`${field} min-w-0 flex-1`} /></label>
        <select value={quality} onChange={(e) => setQuality(e.target.value)} className={field} aria-label="Evidence quality">
          <option value="">Any evidence quality</option><option>Strong</option><option>Moderate</option><option>Limited</option>
        </select>
        <div className="flex flex-wrap items-center gap-4 text-[12px] text-muted lg:col-span-3">
          <label className="flex items-center gap-1"><input type="checkbox" checked={bookmarked} onChange={(e) => setBookmarked(e.target.checked)} /> Bookmarked</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} data-testid="workspace-show-archived" /> Show archived</label>
          <label className="flex items-center gap-1" title="Hide runs tagged as automated QA (X-GasGuard-Origin: qa)"><input type="checkbox" checked={hideQa} onChange={(e) => setHideQa(e.target.checked)} /> Hide QA-tagged runs</label>
        </div>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="text-muted" data-testid="workspace-count">
          {res.data ? `${items.length} of ${res.data.total_all} investigations${res.data.archived_hidden && !showArchived ? ` · ${res.data.archived_hidden} archived hidden` : ''}` : ''}
        </span>
        <span className="flex-1" />
        <button className="btn h-7 px-2.5 text-[11px]" disabled={selected.length < 2 || selected.length > 4} onClick={compare} data-testid="workspace-compare">
          Compare ({selected.length})
        </button>
        <button className="btn h-7 px-2.5 text-[11px]" onClick={exportSelected} data-testid="workspace-export">
          Export {selected.length ? 'selected' : 'list'} (CSV)
        </button>
        <button className="btn h-7 px-2.5 text-[11px]" disabled={!selected.length} onClick={() => archiveSelected(!showArchived)} data-testid="workspace-archive">
          {showArchived ? 'Restore selected' : 'Archive selected'}
        </button>
      </div>
      {message && <div className="mb-2 rounded border border-line bg-white/80 px-3 py-1.5 text-[11px] text-ink">{message} <button className="ml-2 text-muted" onClick={() => setMessage(null)}>✕</button></div>}

      {res.loading && !res.data && <Loading label="Loading investigations…" />}
      {res.error && <ErrorState message={res.error} />}
      {res.data && items.length === 0 && <EmptyState title="No investigations match" body="Change the filters or run a new live investigation." />}
      {items.length > 0 && (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-[11px]" data-testid="workspace-table">
            <thead className="bg-paper text-[11px] uppercase tracking-[0.06em] text-muted">
              <tr>{['', 'Investigation', 'Status', 'Observation', 'Methane / deviation', 'Model', 'Evidence', ''].map((h, i) => <th key={i} className="px-3 py-2 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={key(it)} className={`border-t border-line align-top ${it.archived ? 'opacity-55' : ''}`} data-kind={it.kind}>
                  <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${it.id}`} checked={selected.includes(key(it))} onChange={() => toggle(it)} /></td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1.5"><KindBadge kind={it.kind} />{it.origin === 'qa' && <span className="chip font-mono text-[10.5px] text-muted">QA</span>}
                      <Link to={it.url} className="font-medium text-ink hover:underline">{it.label ?? it.id}</Link></div>
                    <div className="mt-0.5 font-mono text-[11px] text-muted">{it.id} · run {formatWhen(it.created_at)}</div>
                    {it.note && <div className="mt-0.5 text-[11.5px] text-forest-700"><Pencil size={11} className="mr-1 inline" aria-hidden />{it.note}</div>}
                  </td>
                  <td className="px-3 py-2"><span className={`chip border text-[11px] ${STATUS_TONE[it.status]}`}>{STATUS_LABEL[it.status]}</span>
                    {it.findings != null && <div className="mt-0.5 text-[11px] text-muted">{it.findings} flagged</div>}</td>
                  <td className="px-3 py-2 font-mono text-[11.5px]">{it.kind === 'live' ? (it.observation_time ? it.observation_time.replace('T', ' ').slice(0, 16) + ' UTC' : '—') : `${it.window[0] ?? '?'} → ${it.window[1] ?? '?'}`}
                    <div className="text-[11px] text-muted">{it.kind === 'live' ? 'newest overpass' : 'archive window'}</div></td>
                  <td className="px-3 py-2 tabular-nums">{it.methane_ppb != null ? `${it.methane_ppb.toFixed(1)} ppb` : '—'}
                    {it.deviation_ppb != null && <div className="text-[11px] text-muted">{it.deviation_ppb > 0 ? '+' : ''}{it.deviation_ppb.toFixed(1)} vs baseline</div>}</td>
                  <td className="px-3 py-2 text-[11.5px]">{it.model ?? '—'}
                    {it.model_score != null && <div className="text-[11px] text-muted" title="Ranking score from the experimental supervised model — not a probability">plume score {it.model_score.toFixed(3)}</div>}</td>
                  <td className="px-3 py-2 text-[11.5px]">{it.evidence_quality ?? '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button className="px-1" title={it.bookmarked ? 'Remove bookmark' : 'Bookmark'} disabled={busy === key(it)} onClick={() => meta(it, { bookmarked: !it.bookmarked })} data-testid="workspace-bookmark" aria-label={it.bookmarked ? 'Remove bookmark' : 'Bookmark'}>{it.bookmarked ? <Star size={14} className="fill-amber-400 text-amber-500" /> : <Star size={14} className="text-muted" />}</button>
                    <button className="px-1 text-muted hover:text-ink" title="Note" aria-label="Note" onClick={() => { setNoteFor(it); setNoteText(it.note ?? '') }}><Pencil size={14} /></button>
                    {it.lat != null && <Link className="px-1 text-[11px] text-muted hover:text-ink" title="Area timeline" to={`/timeline?lat=${it.lat.toFixed(4)}&lon=${it.lon!.toFixed(4)}&r=50`} aria-label="Area timeline"><Clock3 size={14} className="inline" /></Link>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-line px-3 py-2 text-[11px] text-muted">{res.data?.notes.model_score}</p>
        </div>
      )}

      {noteFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-mist/60 p-4" role="dialog" aria-label="Investigation note">
          <div className="card w-full max-w-[480px] p-4">
            <div className="text-[12px] font-semibold text-ink">Note · {noteFor.id}</div>
            <textarea value={noteText} onChange={(e) => setNoteText(e.target.value)} maxLength={2000} rows={5} className="mt-2 w-full rounded border border-line p-2 text-[12px]" />
            <div className="mt-2 flex justify-end gap-2">
              <button className="btn h-8 px-3 text-[11px]" onClick={() => setNoteFor(null)}>Cancel</button>
              <button className="btn btn-primary h-8 px-3 text-[11px]" onClick={saveNote}>Save note</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
