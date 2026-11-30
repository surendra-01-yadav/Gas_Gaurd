import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  postApi,
  useApi,
  type AvailabilityResponse,
  type GasMeta,
  type InfrastructureTypesResponse,
  type InvestigationDetail,
  type LocationsResponse,
} from '../api'
import { ModeBadge, SOURCE_STATUS } from '../components/investigation'
import { ErrorState, Loading } from '../components/ui'

type AreaMode = 'state' | 'ga' | 'point'

export default function InvestigatePage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const infraApi = useApi<InfrastructureTypesResponse>('/infrastructure/types')

  const initialInfra = params.get('infra') ?? 'natural_gas'
  const [infraCode, setInfraCode] = useState(initialInfra)
  const [gasCode, setGasCode] = useState('')
  const [areaMode, setAreaMode] = useState<AreaMode>(params.get('ga') ? 'ga' : 'state')
  const [stateName, setStateName] = useState<string | null>(params.get('state'))
  const [gaId, setGaId] = useState<string | null>(params.get('ga'))
  const [point, setPoint] = useState<{ lat: number; lon: number } | null>(null)
  const [draftLat, setDraftLat] = useState('21.0')
  const [draftLon, setDraftLon] = useState('78.0')
  const [mode, setMode] = useState<'real' | 'demo'>('real')
  const [periodStart, setPeriodStart] = useState('2025-01-01')
  const [periodEnd, setPeriodEnd] = useState('2025-12-31')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const infra = infraApi.data?.types.find((t) => t.code === infraCode) ?? infraApi.data?.types[0]
  const gasOptions = useMemo(() => {
    if (!infra || !infraApi.data) return [] as (GasMeta & { code: string })[]
    return infra.gases
      .map((code) => ({ code, ...infraApi.data!.gases[code] }))
      .filter((g) => Boolean(g.name))
  }, [infra, infraApi.data])

  useEffect(() => {
    if (!infra) return
    setGasCode((current) => (current && infra.gases.includes(current) ? current : infra.primary_gas))
  }, [infra])

  useEffect(() => {
    const nextInfra = params.get('infra')
    if (nextInfra) setInfraCode(nextInfra)
    const nextState = params.get('state')
    if (nextState !== null) {
      setStateName(nextState)
      setAreaMode(params.get('ga') ? 'ga' : 'state')
    }
  }, [params])

  useEffect(() => {
    const next = new URLSearchParams(params)
    next.set('infra', infraCode)
    if (stateName) next.set('state', stateName)
    else next.delete('state')
    if (gaId) next.set('ga', gaId)
    else next.delete('ga')
    setParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [infraCode, stateName, gaId])

  const locationsPath = stateName
    ? `/infrastructure/locations?state=${encodeURIComponent(stateName)}`
    : '/infrastructure/locations'
  const locationsApi = useApi<LocationsResponse>(locationsPath)

  const states = locationsApi.data?.states ?? []
  const gaOptions = stateName ? locationsApi.data?.gas ?? [] : []
  const selectedGa = gaOptions.find((g) => g.ga_id === gaId) ?? null

  const hasSelection =
    areaMode === 'point' ? Boolean(point) : areaMode === 'ga' ? Boolean(gaId && stateName) : Boolean(stateName)
  const periodValid =
    /^\d{4}-\d{2}-\d{2}$/.test(periodStart) &&
    /^\d{4}-\d{2}-\d{2}$/.test(periodEnd) &&
    periodStart >= '2024-01-01' &&
    periodEnd <= '2025-12-31' &&
    periodStart <= periodEnd

  const availabilityPath = hasSelection
    ? `/evidence/availability?infrastructure_code=${encodeURIComponent(infraCode)}&mode=${mode}` +
      `&gas_code=${encodeURIComponent(gasCode)}&period_start=${periodStart}&period_end=${periodEnd}` +
      (stateName ? `&state=${encodeURIComponent(stateName)}` : '') +
      (areaMode === 'ga' && gaId ? `&ga_id=${encodeURIComponent(gaId)}` : '') +
      (areaMode === 'point' && point ? `&lat=${point.lat}&lon=${point.lon}` : '')
    : null
  const availabilityApi = useApi<AvailabilityResponse>(availabilityPath)
  const availability = availabilityApi.data

  const areaLabel =
    areaMode === 'point' && point
      ? `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`
      : areaMode === 'ga' && selectedGa
        ? `${selectedGa.name} · ${stateName}`
        : stateName ?? 'Not selected'

  const setArea = (next: AreaMode) => {
    setAreaMode(next)
    setSubmitError(null)
  }

  const applyPoint = () => {
    const lat = Number(draftLat)
    const lon = Number(draftLon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      setSubmitError('Enter numeric latitude and longitude.')
      return
    }
    if (lat < 6 || lat > 38 || lon < 68 || lon > 98) {
      setSubmitError('Point must fall inside India (6–38°N, 68–98°E).')
      return
    }
    setPoint({ lat, lon })
    setAreaMode('point')
    setSubmitError(null)
  }

  const start = async () => {
    if (!infra || !hasSelection || !periodValid) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const result = await postApi<InvestigationDetail>('/investigations', {
        infrastructure_code: infra.code,
        gas_code: gasCode || infra.primary_gas,
        evidence_mode: mode,
        state: stateName,
        ga_id: areaMode === 'ga' ? gaId : null,
        lat: areaMode === 'point' ? point?.lat ?? null : null,
        lon: areaMode === 'point' ? point?.lon ?? null : null,
        label:
          areaMode === 'point' && point
            ? `User-selected point ${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`
            : areaMode === 'ga' && selectedGa
              ? selectedGa.name
              : null,
        period_start: periodStart,
        period_end: periodEnd,
      })
      navigate(`/analysis/${result.investigation.id}`)
    } catch (e) {
      setSubmitError((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  if (infraApi.loading) return <Loading label="Loading infrastructure categories…" />
  if (infraApi.error || !infraApi.data || !infra) {
    return <ErrorState message={infraApi.error ?? 'Infrastructure categories unavailable'} onRetry={infraApi.reload} />
  }

  return (
    <div className="mx-auto w-full max-w-[620px] py-5 md:py-7">
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <div className="eyebrow">Investigation</div>
          <h1 className="mt-0.5 text-[20px] font-semibold tracking-tight text-ink">New investigation</h1>
        </div>
        <Link to="/analysis" className="btn h-8 px-2.5 text-[11px]">
          History
        </Link>
      </div>

      <div className="card p-4">
        <div className="eyebrow mb-2">Location</div>
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-[#f4f6f2] p-1">
          {(['state', 'ga', 'point'] as AreaMode[]).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setArea(item)}
              className={`h-7 rounded-md text-[11px] font-medium capitalize transition ${
                areaMode === item ? 'bg-white text-forest-800 shadow-sm' : 'text-muted hover:text-ink'
              }`}
            >
              {item === 'ga' ? 'GA' : item}
            </button>
          ))}
        </div>

        {areaMode !== 'point' && (
          <select
            className="select mt-2.5 w-full"
            value={stateName ?? ''}
            onChange={(e) => {
              setStateName(e.target.value || null)
              setGaId(null)
              setSubmitError(null)
            }}
            aria-label="State"
          >
            <option value="">Select a state…</option>
            {states.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        )}

        {areaMode === 'ga' && (
          <select
            className="select mt-2 w-full"
            value={gaId ?? ''}
            onChange={(e) => {
              setGaId(e.target.value || null)
              setSubmitError(null)
            }}
            disabled={!stateName || locationsApi.loading || gaOptions.length === 0}
            aria-label="Geographical area"
          >
            <option value="">{stateName ? 'Select a GA…' : 'Select a state first'}</option>
            {gaOptions.map((g) => (
              <option key={g.ga_id} value={g.ga_id}>
                {g.name} ({g.ga_id})
              </option>
            ))}
          </select>
        )}

        {areaMode === 'point' && (
          <div className="mt-2.5 grid grid-cols-[1fr_1fr_auto] gap-1.5">
            <input
              className="input h-8 text-[11px]"
              value={draftLat}
              onChange={(e) => setDraftLat(e.target.value)}
              inputMode="decimal"
              aria-label="Latitude"
              placeholder="Latitude"
            />
            <input
              className="input h-8 text-[11px]"
              value={draftLon}
              onChange={(e) => setDraftLon(e.target.value)}
              inputMode="decimal"
              aria-label="Longitude"
              placeholder="Longitude"
            />
            <button type="button" className="btn h-8 px-2 text-[10.5px]" onClick={applyPoint}>
              Set
            </button>
          </div>
        )}

        <div className="mt-3 rounded-md border border-line bg-[#f3f6fa] px-2.5 py-2">
          <div className="font-mono text-[8.5px] uppercase tracking-[0.08em] text-muted">Selected area</div>
          <div className="truncate text-[11.5px] font-medium text-ink" title={areaLabel}>
            {areaLabel}
          </div>
          {areaMode === 'point' && (
            <div className="text-[9px] leading-snug text-muted">
              User-selected coordinate — not a verified asset location.
            </div>
          )}
        </div>

        <div className="mt-3">
          <div className="eyebrow mb-1.5">Date range</div>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="date"
              className="input h-8 text-[11px]"
              min="2024-01-01"
              max="2025-12-31"
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              aria-label="Period start"
            />
            <input
              type="date"
              className="input h-8 text-[11px]"
              min="2024-01-01"
              max="2025-12-31"
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              aria-label="Period end"
            />
          </div>
          {!periodValid && (
            <div className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-800">
              Use a valid window inside 2024-01-01 to 2025-12-31.
            </div>
          )}
        </div>

        {submitError && (
          <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[10.5px] text-critical">
            {submitError}
          </div>
        )}

        {mode === 'demo' && (
          <div className="mt-3 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[10px] leading-snug text-violet-900">
            Demonstration mode · synthetic observations, stored separately and never mixed with real evidence.
          </div>
        )}

        <button
          className="btn btn-primary mt-3 h-9 w-full text-[12px]"
          onClick={start}
          disabled={!hasSelection || !periodValid || submitting}
        >
          {submitting
            ? 'Recording…'
            : availability && !availability.hazard_available && mode === 'real'
              ? 'Record evidence gap'
              : 'Investigate'}
        </button>

        <details className="mt-3 border-t border-line pt-2">
          <summary className="cursor-pointer select-none font-mono text-[8.5px] uppercase tracking-[0.08em] text-muted hover:text-ink">
            Details
          </summary>
          <div className="mt-2 space-y-2">
            <div>
              <div className="eyebrow mb-1">Infrastructure</div>
              <select
                className="select w-full"
                value={infraCode}
                onChange={(e) => setInfraCode(e.target.value)}
                aria-label="Infrastructure"
              >
                {infraApi.data.types.map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="eyebrow mb-1">Gas</div>
              <select
                className="select w-full"
                value={gasCode}
                onChange={(e) => setGasCode(e.target.value)}
                aria-label="Gas"
              >
                {gasOptions.map((g) => (
                  <option key={g.code} value={g.code}>
                    {g.name} ({g.formula})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="eyebrow mb-1">Evidence mode</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setMode('real')}
                  className={`h-7 rounded-md border text-[10.5px] ${
                    mode === 'real'
                      ? 'border-forest-700 bg-forest-50 text-forest-800'
                      : 'border-line bg-white text-muted'
                  }`}
                >
                  Real only
                </button>
                <button
                  type="button"
                  onClick={() => setMode('demo')}
                  disabled={availability ? !availability.can_run_demo : false}
                  className={`h-7 rounded-md border text-[10.5px] disabled:opacity-40 ${
                    mode === 'demo'
                      ? 'border-violet-500 bg-violet-50 text-violet-800'
                      : 'border-line bg-white text-muted'
                  }`}
                >
                  Demonstration
                </button>
              </div>
            </div>
            {hasSelection && (
              <div className="rounded-md border border-line px-2.5 py-2">
                <div className="mb-1 flex items-center justify-between">
                  <span className="eyebrow">Availability</span>
                  {availability && <ModeBadge mode={availability.mode} />}
                </div>
                {availabilityApi.loading && <div className="text-[10px] text-muted">Checking…</div>}
                {availabilityApi.error && <div className="text-[10px] text-critical">{availabilityApi.error}</div>}
                {availability && (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {(['available', 'limited', 'demonstration', 'unavailable', 'planned'] as const).map((key) =>
                        availability.summary[key] ? (
                          <span key={key} className={`chip ${SOURCE_STATUS[key].tone}`}>
                            {availability.summary[key]} {SOURCE_STATUS[key].label.toLowerCase()}
                          </span>
                        ) : null,
                      )}
                    </div>
                    {availability.warning && (
                      <p className="mt-1.5 text-[9.5px] leading-snug text-muted">{availability.warning}</p>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </details>
      </div>
    </div>
  )
}
