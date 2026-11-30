// Archive analysis page + 3D inspection + street-level viewer.
// Part A checks the page against the real archive API record. Part B checks the street-level viewer in two states:
//   1. the real backend state (no MAPILLARY_TOKEN configured -> honest "not available");
//   2. a TEST-ONLY intercepted response shaped like the backend's Mapillary output, so the viewer's rendering of
//      thumbnails, distance, bearing, links, attribution and radius can be exercised without a credential.
//      The fixture lives only in this script; it never reaches the backend, the database or the product.
const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) })
let nextId = 1
const pending = new Map()
const problems = []
let streetFixture = null
const streetRequests = []
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 90000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
ws.onmessage = (event) => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') problems.push(`EXCEPTION: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`)
  if (m.method === 'Fetch.requestPaused') {
    const { requestId, request } = m.params
    if (streetFixture && request.url.includes('/api/context/street')) {
      streetRequests.push(request.url)
      const body = Buffer.from(JSON.stringify(streetFixture(new URL(request.url)))).toString('base64')
      send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body }).catch(() => {})
    } else {
      send('Fetch.continueRequest', { requestId }).catch(() => {})
    }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(300) } return null }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const api = (p) => evaluate(`fetch('${APP}/api${p}').then(r => r.json())`)
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: `${APP}/` })
await sleep(1500)

// ---------------------------------------------------------------- A. archive analysis page (real data)
const list = (await api('/investigations?limit=200')).investigations
const inv = list.find((i) => i.evidence_mode === 'real' && (i.summary?.finding_count ?? 0) >= 2)
check('an archive investigation with findings exists', Boolean(inv), inv?.id)
const detail = await api(`/investigations/${inv.id}`)
await send('Page.navigate', { url: `${APP}/analysis/${inv.id}` })
await waitFor(`document.querySelectorAll('[data-question] > h2').length === 7 && document.querySelectorAll('[data-question="1"] tbody tr').length > 0`, 30000)
const qs = await evaluate(`[...document.querySelectorAll('[data-question] > h2')].map(h => h.textContent.replace(/^\\d+/, '').trim())`)
check('seven analysis questions shown', qs?.length === 7, (qs ?? []).join(' | '))
check('HISTORICAL label present', /Historical/i.test(await evaluate(`document.querySelector('main header')?.innerText ?? ''`)))
const rows = await evaluate(`[...document.querySelectorAll('[data-question="1"] tbody tr')].map(r => [...r.cells].map(c => c.textContent.trim()))`)
const tableOk = rows.length === detail.findings.length && detail.findings.every((f, i) =>
  rows[i][0] === f.finding_ref && rows[i][2] === f.observed_value.toFixed(1) && rows[i][3] === f.baseline_value.toFixed(1) &&
  rows[i][5] === (f.evidence?.anomaly_percentile != null ? f.evidence.anomaly_percentile.toFixed(3) : '—'))
check('findings table equals the API values (observed, baseline, percentile)', tableOk, `${rows.length} rows`)
const fact = await evaluate(`[...document.querySelectorAll('.grid > div')].map(d => d.innerText).find(t => /Cell-months scored/.test(t)) ?? ''`)
check('scored cell-months fact equals the API', fact.includes(detail.investigation.summary.coverage.scored_observations.toLocaleString('en-IN')), fact.replace(/\s+/g, ' '))
await sleep(1200)
const charts = await evaluate(`({
  trend: document.querySelectorAll('[data-testid=chart-trend] .recharts-line').length,
  trendTicks: [...document.querySelectorAll('[data-testid=chart-trend] .recharts-xAxis .recharts-cartesian-axis-tick-value')].map(t => t.textContent),
  model: document.querySelectorAll('[data-testid=chart-model] .recharts-scatter-symbol').length,
  findings: document.querySelectorAll('[data-testid=chart-findings] .recharts-bar-rectangle').length,
  quality: document.querySelectorAll('[data-testid=chart-quality] .recharts-bar-rectangle').length,
})`)
const months = new Set([...detail.observations.map((o) => o.observed_at.slice(0, 7)), ...detail.findings.map((f) => f.observed_at.slice(0, 7))])
check('trend chart drawn with observed + baseline lines', charts.trend === 2)
check('trend chart has only months present in the record', charts.trendTicks.every((t) => months.has(t)), `${charts.trendTicks.length} ticks of ${months.size} months`)
const scorable = detail.observations.filter((o) => o.baseline != null && o.percentile != null).length
check('model-output scatter plots every stored scored observation (+ findings)', charts.model >= scorable && charts.model <= scorable + detail.findings.length, `${charts.model} points, ${scorable} observations`)
check('finding enhancement bars = findings with observed and baseline', charts.findings === detail.findings.filter((f) => f.observed_value != null && f.baseline_value != null).length, String(charts.findings))
check('data-quality histogram drawn from stored uncertainties', charts.quality > 0)
check('no score is formatted as a percentage on the page', !/score[^\n]{0,20}\d+\.\d%/i.test(await evaluate('document.body.innerText')))

// ---------------------------------------------------------------- A2. select finding -> 3D -> evidence -> back
const pick = detail.findings[1]
await evaluate(`document.querySelectorAll('[data-question="1"] tbody tr')[1].click()`)
await sleep(300)
check('selecting a row updates the selected-finding panel', (await evaluate(`document.querySelector('[data-testid=selected-finding]')?.innerText ?? ''`)).includes(pick.finding_ref))
await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('View on 3D Earth')).click()`)
const origin = await waitFor(`document.querySelector('[data-testid=historical-ground-view]') && window.__gasguardLive?.state().plumeActive && window.__gasguardLive.state().origin`, 60000)
check('3D view anchors the plume at the selected finding', Boolean(origin) && Math.abs(origin.lat - pick.lat) < 1e-4 && Math.abs(origin.lon - pick.lon) < 1e-4, JSON.stringify(origin))
check('3D view keeps the HISTORICAL label', /Historical investigation/i.test(await evaluate(`document.querySelector('[data-testid=historical-ground-view]').innerText`)))
check('plume display controls present in the archive 3D view', await evaluate(`!!document.querySelector('[data-testid=historical-ground-view] [data-testid=plume-controls]')`))
const streetReal = await api(`/context/street?lat=${pick.lat}&lon=${pick.lon}`)
const streetUi = await waitFor(`document.querySelector('[data-testid=historical-ground-view] [data-testid=street-unavailable], [data-testid=historical-ground-view] [data-testid=street-imagery]')?.dataset.testid`, 30000)
check('street-level panel reflects the real backend state', streetReal.available ? streetUi === 'street-imagery' : streetUi === 'street-unavailable', `${streetUi}; configured=${streetReal.configured}`)
await evaluate(`document.querySelector('[data-testid=close-ground-view]').click()`)
await sleep(500)
check('Back returns to the analysis page', !(await evaluate(`Boolean(document.querySelector('[data-testid=historical-ground-view]'))`)) && await evaluate(`!!document.querySelector('[data-question="1"]')`))

// ---------------------------------------------------------------- B. street viewer rendering with a TEST-ONLY fixture
streetFixture = (u) => {
  const lat = Number(u.searchParams.get('lat'))
  const lon = Number(u.searchParams.get('lon'))
  const svg = (c) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='160' height='90'><rect width='160' height='90' fill='${c}'/></svg>`)}`
  return {
    available: true, configured: true, provider: 'Mapillary', attribution: 'Street-level imagery © Mapillary contributors, CC BY-SA 4.0',
    caveat: 'TEST FIXTURE', query: { lat, lon, radius_km: Number(u.searchParams.get('radius_km')) },
    images: [
      { id: '111', captured_at: '2024-03-01', thumb_url: svg('#8ab'), lat, lon: lon + 0.0049, compass_angle: 270, distance_km: 0.5, bearing_from_point_deg: 90, page_url: 'https://www.mapillary.com/app/?pKey=111' },
      { id: '222', captured_at: '2023-11-12', thumb_url: svg('#ba8'), lat: lat - 0.009, lon, compass_angle: 0, distance_km: 1.0, bearing_from_point_deg: 180, page_url: 'https://www.mapillary.com/app/?pKey=222' },
    ],
  }
}
await send('Fetch.enable', { patterns: [{ urlPattern: '*context/street*', requestStage: 'Request' }] })
const live = (await api('/live/investigations?limit=60')).investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED')
await send('Page.navigate', { url: `${APP}/live?id=${live.id}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 40000)
await evaluate(`document.querySelector('[data-testid=live-findings] button').click()`)
await waitFor(`document.querySelector('[data-camera=street]') && !document.querySelector('[data-camera=street]').disabled`, 20000)
await evaluate(`document.querySelector('[data-camera=street]').click()`)
const view = await waitFor(`(() => { const m = document.querySelector('[role=dialog] [data-testid=street-imagery]'); return m ? m.innerText : null })()`, 20000)
check('map camera control opens the street-level viewer', Boolean(view))
check('viewer shows distance and bearing from the finding', /500 m E of the finding/.test(view ?? ''), (view ?? '').slice(0, 120))
check('viewer shows capture date and camera heading', /2024-03-01/.test(view ?? '') && /camera facing W/.test(view ?? ''))
const link = await evaluate(`document.querySelector('[role=dialog] [data-testid=street-imagery] a[href*="mapillary.com"]')?.href`)
check('outbound link opens the Mapillary image page', link === 'https://www.mapillary.com/app/?pKey=111', link)
check('provider attribution shown', /CC BY-SA 4\.0/.test(view ?? ''))
const thumbs = await evaluate(`document.querySelectorAll('[role=dialog] [data-testid=street-imagery] button[aria-label^="Photograph"]').length`)
check('one thumbnail per returned image', thumbs === 2, String(thumbs))
await evaluate(`document.querySelector('[role=dialog] button[aria-label="Next photograph"]').click()`)
await sleep(200)
check('next/previous navigation changes the photograph', /2\/2/.test(await evaluate(`document.querySelector('[role=dialog] [data-testid=street-imagery]').innerText`)) && /1\.00 km S of the finding/.test(await evaluate(`document.querySelector('[role=dialog] [data-testid=street-imagery]').innerText`)))
const before = streetRequests.length
await evaluate(`[...document.querySelectorAll('[role=dialog] [data-testid=street-view] button')].find(b => b.textContent.trim() === '3 km').click()`)
await waitFor(`true`, 1500)
await sleep(800)
check('radius control re-queries with radius_km=3', streetRequests.slice(before).some((u) => u.includes('radius_km=3')), streetRequests.slice(-1)[0])
await send('Fetch.disable')
streetFixture = null

// ---------------------------------------------------------------- C. mobile layout of the analysis page
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Page.navigate', { url: `${APP}/analysis/${inv.id}` })
await waitFor(`document.querySelectorAll('[data-question]').length === 7`, 30000)
const ov = await evaluate('({ sw: document.documentElement.scrollWidth, iw: innerWidth })')
check('analysis page: no horizontal overflow at 390 px', ov.sw <= ov.iw + 1, JSON.stringify(ov))

check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
try { await fetch(`${BASE}/json/close/${target.id}`) } catch { /* ignore */ }
process.exit(failed.length ? 1 : 0)
