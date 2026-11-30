// Multi-pollutant UI + all-cities: pollutant pages, live selector + NO2 rendering, Explore city list / search / pollutant layer.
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
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`)
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 90000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(300) } return null }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const overflow = () => evaluate('({ sw: document.documentElement.scrollWidth, iw: innerWidth })')
const api = (p) => evaluate(`fetch('${APP}/api${p}').then(r => r.json())`)
const setInput = (sel, v) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const CITY_SELECT = `document.querySelector('[data-testid=city-select]')`
const findCityHit = `[...document.querySelectorAll('button')].find(b => /Coimbatore/.test(b.textContent) && /City \\/ town/.test(b.textContent))`

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: APP, isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')

// ---- overview, desktop + mobile
for (const [w, h, label] of [[1366, 800, 'desktop'], [375, 812, 'mobile']]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768 })
  await send('Page.navigate', { url: `${APP}/pollutants` })
  const cards = await waitFor(`document.querySelectorAll('[data-testid=pollutant-cards] [data-pollutant]').length`)
  check(`[${label}] overview shows all 7 pollutants`, cards === 7, `cards=${cards}`)
  const st = await api('/pollutants')
  const shown = await evaluate(`Object.fromEntries([...document.querySelectorAll('[data-testid=pollutant-cards] [data-pollutant]')].map(c => [c.dataset.pollutant, c.querySelector('[data-testid=readiness]').innerText.trim()]))`)
  check(`[${label}] overview readiness matches API`, st.pollutants.every((p) => shown[p.code]?.toUpperCase() === p.readiness.toUpperCase()), JSON.stringify(shown).slice(0, 140))
  const o = await overflow()
  check(`[${label}] overview: no horizontal overflow`, o.sw <= o.iw + 1, JSON.stringify(o))
}
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, deviceScaleFactor: 1, mobile: false })

// ---- data & preprocessing, model registry
const rep = await api('/pollutants/NO2/report')
await send('Page.navigate', { url: `${APP}/pollutants/data?p=NO2` })
const vr = await waitFor(`document.querySelector('[data-testid=valid-rows]')?.innerText`)
check('data page: NO2 valid rows match API', vr === rep.valid_rows.toLocaleString('en-IN'), `${vr} vs ${rep.valid_rows}`)
const rects = await waitFor(`(() => { const n = document.querySelectorAll('[data-testid=pollutant-map] rect').length; return n > 1000 ? n : null })()`, 30000)
check('data page: NO2 monthly map draws cells', Boolean(rects), `rects=${rects}`)
await send('Page.navigate', { url: `${APP}/pollutants/models?p=NO2` })
const hf = await waitFor(`document.querySelector('[data-testid=holdout-flagged]')?.innerText`)
const active = (await api('/pollutants/NO2/model')).models.find((m) => m.active)
check('registry page: active NO2 holdout matches API', Boolean(hf) && hf.startsWith(active.metadata.evaluation.holdout_flagged.toLocaleString('en-IN')), hf)
check('registry page: holdout flag rate is plausible (< 5%)', active.metadata.evaluation.holdout_flag_rate < 0.05, String(active.metadata.evaluation.holdout_flag_rate))
await evaluate(`[...document.querySelectorAll('[data-testid=pollutant-tabs] a')].find(a => a.dataset.pollutant === 'CH4')?.click()`)
const ch4 = await waitFor(`/supervised XGBoost/.test(document.querySelector('[data-testid=pollutant-models]')?.innerText ?? '')`)
check('registry page: CH4 points to the supervised model', Boolean(ch4))

// ---- live page
await send('Page.navigate', { url: `${APP}/live` })
await waitFor(`document.querySelectorAll('[data-testid=live-pollutant] button').length === 7`)
const disabled = await evaluate(`Object.fromEntries([...document.querySelectorAll('[data-testid=live-pollutant] button')].map(b => [b.dataset.pollutant, b.disabled]))`)
const avail = Object.fromEntries((await api('/pollutants')).pollutants.map((p) => [p.code, !p.live_investigation_available]))
check('live: 7 pollutant buttons, disabled exactly where no method is registered', Object.keys(avail).length === 7 && Object.keys(avail).every((k) => avail[k] === disabled[k]), JSON.stringify(disabled))
const no2 = (await api('/live/investigations?limit=100')).investigations.find((i) => i.pollutant === 'NO2' && /ENHANCEMENT/.test(i.status))
if (no2) {
  await send('Page.navigate', { url: `${APP}/live?id=${no2.id}` })
  const txt = await waitFor(`document.querySelector('[data-testid=live-result]') ? document.querySelector('[data-testid=live-panel]').innerText : null`, 30000)
  const resultTxt = await evaluate(`document.querySelector('[data-testid=live-result]')?.innerText ?? ''`)
  check('live NO2: unit µmol/m² shown, no ppb in the result', /µmol\/m²/.test(resultTxt) && !/\d ppb/.test(resultTxt))
  check('live NO2: statistical method, supervised "not justified"', /robust seasonal baseline/.test(txt ?? '') && /not justified/.test(txt ?? ''))
  // the pollutant list (/api/pollutants) can arrive after the deep-linked result; wait for all 7 buttons and the pressed one
  const pressed = await waitFor(`document.querySelectorAll('[data-testid=live-pollutant] button').length === 7 ? document.querySelector('[data-testid=live-pollutant] [aria-pressed=true]')?.dataset.pollutant : null`, 15000)
  check('live NO2: selector follows the opened result', pressed === 'NO2', pressed)
  const legend = await waitFor(`document.querySelector('[data-testid=legend]')?.innerText`, 10000)
  if (legend) check('live NO2: legend says no plume', /NO PLUME/i.test(legend), legend.slice(0, 60))
  const plume = await waitFor(`window.__gasguardLive ? String(window.__gasguardLive.state().plumeActive) : null`, 15000)
  check('live NO2: no plume particle system', plume === 'false', plume)
} else check('live NO2 result exists to render', false, 'run a NO2 live investigation first')

// ---- explore: all cities, city search, pollutant layer
await send('Page.navigate', { url: `${APP}/explore` })
await waitFor(`Boolean(window.__gaspViewer) && [...document.querySelectorAll('select')].some(s => [...s.options].some(o => o.value === 'Gujarat'))`, 40000)
await evaluate(`(() => { const el = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'Gujarat')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'Gujarat'); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
const cc = await waitFor(`document.querySelector('[data-testid=city-count]')?.innerText.match(/^([\\d,]+) cities/)?.[1]`, 20000)
const apiN = (await api('/geo/cities?state=Gujarat')).count
check('explore: Gujarat city selector lists every GeoNames town', Boolean(cc) && Number(cc.replace(/,/g, '')) === apiN && apiN > 300, `${cc} vs ${apiN}`)
const opts = await evaluate(`${CITY_SELECT}.options.length`)
check('explore: select holds all cities + "Whole state"', opts === apiN + 1, `options=${opts}`)
const setDistrict = (v) => evaluate(`(() => { const el = document.querySelector('[data-testid=district-select]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
const nDistricts = await evaluate(`document.querySelector('[data-testid=district-select]')?.options.length - 1`)
const apiD = (await api('/geo/districts?state=Gujarat')).districts.length
check('explore: district selector lists the state’s GeoNames districts', nDistricts === apiD && apiD > 20, `${nDistricts} vs ${apiD}`)
await setDistrict('Valsad')
await sleep(400)
const inValsad = (await api('/geo/cities?state=Gujarat&district=Valsad')).count
const vOpts = await evaluate(`${CITY_SELECT}.options.length - 1`)
check('explore: choosing a district narrows the city list to that district', vOpts === inValsad && inValsad > 5, `${vOpts} vs ${inValsad}`)
await setDistrict('')
await sleep(300)
await setInput('[data-testid=city-filter]', 'vapi')
await sleep(500)
const fl = await evaluate(`[...${CITY_SELECT}.options].map(o => o.textContent).slice(1)`)
check('explore: city filter narrows the list', fl.length >= 1 && fl.length < 10 && fl.every((t) => /vapi/i.test(t)), fl.join(', '))
await setInput('input[placeholder^="Search state"]', 'Coimbatore')
const hit = await waitFor(`${findCityHit} ? true : null`, 10000)
check('explore: search offers the city with its state', Boolean(hit))
await evaluate(`${findCityHit}?.click()`)
const cam = await waitFor(`(() => { const c = window.__gaspViewer.camera.positionCartographic; const lat = c.latitude * 57.2958, lon = c.longitude * 57.2958; return Math.abs(lat - 11.0) < 0.6 && Math.abs(lon - 76.96) < 0.6 && c.height < 200000 ? [lat.toFixed(2), lon.toFixed(2), Math.round(c.height)] : null })()`, 15000)
check('explore: choosing the city flies to it', Boolean(cam), JSON.stringify(cam))
const sel = await evaluate(`[...document.querySelectorAll('select')].map(s => s.options[s.selectedIndex]?.textContent).join(' | ')`)
check('explore: state + city selectors follow the search hit', /Tamil Nadu/.test(sel) && /Coimbatore/.test(sel), sel)
await evaluate(`document.querySelector('[aria-label="Toggle Sentinel-5P Nitrogen dioxide"]')?.click()`)
const leg = await waitFor(`(() => { const t = document.querySelector('[data-testid=pollutant-legend-pollutant_NO2]')?.innerText; return t && /cells/i.test(t) && /µmol/.test(t) ? t : null })()`, 20000)
check('explore: NO2 layer legend with real range', Boolean(leg), (leg ?? '').replace(/\n/g, ' ').slice(0, 80))
const pts = await waitFor(`(() => { const v = window.__gaspViewer; let n = 0; const cols = new Set(); for (let i = 0; i < v.scene.primitives.length; i++) { const p = v.scene.primitives.get(i); if (p instanceof window.__gaspCesium.PointPrimitiveCollection) for (let k = 0; k < p.length; k++) { n++; cols.add(p.get(k).color.toCssColorString()) } } return n > 50 && cols.size > 20 ? { n, c: cols.size } : null })()`, 15000)
check('explore: NO2 cells drawn with value-ramp colours', Boolean(pts), JSON.stringify(pts))

const md = await evaluate(`fetch('/api/layers/pollutant_NO2?state=Tamil%20Nadu').then(r => r.json()).then(j => j.metadata)`)
const fmtv = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(3))
check('audit: Explore NO2 legend range equals the layer API legend', Boolean(leg) && leg.includes(fmtv(md.legend.min)) && leg.includes(fmtv(md.legend.max)) && leg.includes(md.period),
  `${fmtv(md.legend.min)}–${fmtv(md.legend.max)} ${md.period}`)

// ---- product audit: every rendered metric on the overview / registry matches the backend
await send('Page.navigate', { url: `${APP}/overview` })
const ovRows = await waitFor(`(() => { const r = [...document.querySelectorAll('[data-testid=overview-pollutants] tbody tr')]; return r.length === 7 ? Object.fromEntries(r.map(x => [x.dataset.pollutant, x.querySelector('[data-rows]').innerText])) : null })()`, 30000)
const reg = (await api('/pollutants')).pollutants
check('audit: overview row counts equal the registry for all 7 pollutants', ovRows && reg.every((p) => ovRows[p.code] === p.historical_rows.toLocaleString('en-IN')), JSON.stringify(ovRows))
const totalShown = await evaluate(`document.querySelector('[data-stat="Historical observations"]')?.innerText`)
check('audit: overview total observations equals the sum of registry rows', totalShown === reg.reduce((n, p) => n + p.historical_rows, 0).toLocaleString('en-IN'), totalShown)
const geoShown = await evaluate(`document.querySelector('[data-stat="Cities & towns (≥ 1,000 people)"]')?.innerText`)
check('audit: overview city count equals /geo/coverage', geoShown === (await api('/geo/coverage')).cities.toLocaleString('en-IN'), geoShown)
const opShown = await evaluate(`document.querySelector('[data-stat="Pollutant pipelines operational"]')?.innerText`)
check('audit: overview operational count equals the registry', opShown === `${reg.filter((p) => p.readiness.startsWith('OPERATIONAL')).length} / ${reg.length}`, opShown)
for (const p of reg.filter((x) => x.code !== 'CH4')) {
  await send('Page.navigate', { url: `${APP}/pollutants/models?p=${p.code}` })
  const z = await waitFor(`document.querySelector('[data-testid=z-threshold]')?.innerText`, 20000)
  const active = (await api(`/pollutants/${p.code}/model`)).models.find((m) => m.active)
  const vs = await waitFor(`document.querySelector('[data-testid=validation-status]')?.innerText`, 20000)
  const vApi = (await api(`/pollutants/${p.code}/validation`)).status
  check(`audit: ${p.code} registry page z threshold + validation status match API`, z === String(active.metadata.z_threshold) && vs === vApi, `z ${z}/${active.metadata.z_threshold} · ${vs}`)
}

check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
