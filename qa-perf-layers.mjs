// Globe performance with several pollutant layers at once (Explore). Headless Chrome renders with SwiftShader (CPU),
// so frame rates are a pessimistic lower bound; the relative cost of adding layers is what matters.
import { writeFileSync } from 'node:fs'
const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) })
let nextId = 1
const pending = new Map()
const problems = []
ws.onmessage = (event) => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') problems.push(`EXCEPTION: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200)}`)
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 120000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(250) } return null }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const POINTS = `(() => { const v = window.__gaspViewer; let n = 0; for (let i = 0; i < v.scene.primitives.length; i++) { const p = v.scene.primitives.get(i); if (p instanceof window.__gaspCesium.PointPrimitiveCollection) n += p.length } return n })()`
const FPS = (ms) => `new Promise((res) => { const v = window.__gaspViewer; let frames = 0; const t0 = performance.now(); const h = v.scene.postRender.addEventListener(() => frames++); const c = v.camera; const spin = setInterval(() => c.rotate(window.__gaspCesium.Cartesian3.UNIT_Z, 0.01), 16); setTimeout(() => { clearInterval(spin); h(); res(+(frames * 1000 / (performance.now() - t0)).toFixed(1)) }, ${ms}) })`
const HEAP = `performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null`
const LAYERS = ['pollutant_NO2', 'pollutant_SO2', 'pollutant_CO', 'pollutant_HCHO', 'pollutant_O3', 'pollutant_AER_AI']
const GLOBE_LAYERS = [...LAYERS, 's5p_ch4']
const report = { generated_at: new Date().toISOString(), renderer: 'headless Chrome, SwiftShader (CPU WebGL)', api: {}, globe: {} }

await send('Page.enable'); await send('Runtime.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: APP, isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, deviceScaleFactor: 1, mobile: false })

// API: all-India layer requests (largest payload the globe can receive)
await send('Page.navigate', { url: `${APP}/pollutants` })
await waitFor('document.readyState === "complete"')
for (const code of LAYERS) {
  const r = await evaluate(`(async () => { const t = performance.now(); const res = await fetch('/api/layers/${code}'); const txt = await res.text(); const t2 = performance.now(); const j = JSON.parse(txt); return { ms: Math.round(t2 - t), kb: Math.round(txt.length / 1024), features: j.features.length } })()`)
  report.api[code] = r
}
const apiMax = Math.max(...Object.values(report.api).map((r) => r.ms))
check('API: all-India pollutant layer responds < 3 s each', apiMax < 3000, JSON.stringify(report.api))

// Globe: baseline, then add layers one by one over a large AOI (Uttar Pradesh + Rajasthan scale via Rajasthan)
await send('Page.navigate', { url: `${APP}/explore` })
await waitFor(`Boolean(window.__gaspViewer) && [...document.querySelectorAll('select')].some(s => [...s.options].some(o => o.value === 'Rajasthan'))`, 60000)
await evaluate(`(() => { const el = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'Rajasthan')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'Rajasthan'); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
await sleep(4000)
report.globe.baseline = { fps: await evaluate(FPS(4000)), heap_mb: await evaluate(HEAP), points: await evaluate(POINTS) }
const steps = []
for (const code of GLOBE_LAYERS) {
  const before = await evaluate(POINTS)
  const t0 = Date.now()
  const found = await evaluate(`(() => { const lbl = { pollutant_NO2: 'Nitrogen dioxide', pollutant_SO2: 'Sulfur dioxide', pollutant_CO: 'Carbon monoxide', pollutant_HCHO: 'Formaldehyde', pollutant_O3: 'Ozone', pollutant_AER_AI: 'aerosol', s5p_ch4: 'Sentinel-5P methane' }[${JSON.stringify(code)}]
    const sw = [...document.querySelectorAll('[role=switch]')].find(s => (s.getAttribute('aria-label') || '').toLowerCase().includes(lbl.toLowerCase()))
    sw?.click(); return Boolean(sw) })()`)
  if (!found) console.log('   switch not found for', code)
  const after = await waitFor(`(() => { const n = ${POINTS}; return n > ${before} ? n : null })()`, 30000)
  const ms = Date.now() - t0
  steps.push({ layer: code, render_ms: ms, points: after, fps: await evaluate(FPS(3000)), heap_mb: await evaluate(HEAP) })
  console.log('   +', code, JSON.stringify(steps.at(-1)))
}
report.globe.steps = steps
const all = steps.at(-1)
check('globe: all seven pollutant layers drawn together', all && all.points > 7 * 200, `points=${all?.points}`)
const legendUnits = await evaluate(`Object.fromEntries([...document.querySelectorAll('[data-testid^=pollutant-legend-]')].map(e => [e.dataset.testid.replace('pollutant-legend-', ''), e.innerText]))`)
const unitOk = []
for (const code of LAYERS) {
  const md = await evaluate(`fetch('/api/layers/${code}?state=Rajasthan').then(r => r.json()).then(j => j.metadata)`)
  unitOk.push([code, Boolean(legendUnits[code]) && legendUnits[code].includes(md.unit) && legendUnits[code].includes(md.period)])
}
check('legends: every pollutant legend shows the API unit and period', unitOk.every(([, ok]) => ok), JSON.stringify(unitOk))
check('globe: each layer appears within 5 s', steps.every((s) => s.points && s.render_ms < 5000), steps.map((s) => s.render_ms).join(', ') + ' ms')
check('globe: frame rate with seven layers ≥ 50 % of baseline (SwiftShader)', all.fps >= 0.5 * report.globe.baseline.fps, `${report.globe.baseline.fps} → ${all.fps} fps`)
// switch layers off and on again: no leak of point primitives / heap
for (let k = 0; k < 2; k++) {
  for (const s of steps) await evaluate(`(() => { const lbl = { pollutant_NO2: 'Nitrogen dioxide', pollutant_SO2: 'Sulfur dioxide', pollutant_CO: 'Carbon monoxide', pollutant_HCHO: 'Formaldehyde', pollutant_O3: 'Ozone', pollutant_AER_AI: 'aerosol', s5p_ch4: 'Sentinel-5P methane' }[${JSON.stringify(s.layer)}]; [...document.querySelectorAll('[role=switch]')].find(x => (x.getAttribute('aria-label') || '').toLowerCase().includes(lbl.toLowerCase()))?.click(); return true })()`)
  await sleep(2500)
}
const pts2 = await waitFor(`(() => { const n = ${POINTS}; return n >= ${all.points} ? n : null })()`, 30000)
await evaluate('window.gc ? window.gc() : null')
const heap2 = await evaluate(HEAP)
report.globe.after_toggle_cycles = { points: pts2, heap_mb: heap2 }
check('globe: toggling all layers off/on twice restores the same point count (no duplicate primitives)', pts2 === all.points, `${all.points} → ${pts2}`)
check('globe: heap after toggle cycles within +60 MB', heap2 == null || heap2 - all.heap_mb < 60, `${all.heap_mb} → ${heap2} MB`)
// city switching with all layers on
const t1 = Date.now()
await evaluate(`(() => { const el = document.querySelector('[data-testid=city-select]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, el.options[1].value); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
const moved = await waitFor(`window.__gaspViewer.camera.positionCartographic.height < 300000`, 15000)
report.globe.city_fly_ms = Date.now() - t1
check('globe: city fly-to with six layers on completes', Boolean(moved), `${report.globe.city_fly_ms} ms`)
check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
writeFileSync('qa-logs/perf-layers.json', JSON.stringify(report, null, 2))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
