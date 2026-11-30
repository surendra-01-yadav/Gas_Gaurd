// Visualization QA: evidence-layer states, real raster/wind layers, anomaly selection, 3D scene anchoring, mode
// switching, resource disposal, thermal-inspired field inputs. Values are compared against the API; nothing is mocked.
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
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 240)}`)
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 90000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const api = (p) => evaluate(`fetch('${APP}/api${p}').then(r => r.json())`)
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: `${APP}/` })
await waitFor('Boolean(window.__gaspViewer)', 60000)
await sleep(3000)

// ---------------------------------------------------------------- A. evidence layers
const cat = (await api('/layers')).layers
const uiStates = await evaluate(`Object.fromEntries([...document.querySelectorAll('[data-layer-row]')].map(r => [r.dataset.layerRow, r.dataset.layerState]))`)
const expected = { available: 'AVAILABLE', partially_available: 'PARTIALLY_AVAILABLE', unavailable: 'UNAVAILABLE', provider_error: 'PROVIDER_ERROR', stale: 'STALE_DATA' }
check('every catalog layer has a row with the server state', cat.every((l) => uiStates[l.code] === expected[l.status]), JSON.stringify(uiStates).slice(0, 200))
check('thermal, wind and land cover are real datasets (not N/A)', ['thermal_infrared', 'wind_fields', 'land_cover'].every((c) => cat.find((l) => l.code === c)?.status !== 'unavailable'))
check('CAMS is classified as a model estimate', /model estimate/.test(cat.find((l) => l.code === 'cams_ch4_context')?.data_kind ?? ''))
// point layers without an AOI must not pretend to be on
await evaluate(`document.querySelector('[data-layer-row=s5p_ch4] [role=switch]').click()`)
await sleep(800)
check('point layer without an AOI shows "Select an area"', (await evaluate(`document.querySelector('[data-layer-row=s5p_ch4]').dataset.layerState`)) === 'SELECT_AREA')
await evaluate(`document.querySelector('[data-layer-row=s5p_ch4] [role=switch]').click()`)
for (const c of ['land_cover', 'wind_fields']) await evaluate(`document.querySelector('[data-layer-row=${c}] [role=switch]').click()`)
const loaded = await waitFor(`(() => { const s = ['land_cover','wind_fields'].map(c => document.querySelector('[data-layer-row='+c+']').dataset.layerState); return s.every(x => x !== 'LOADING') ? s : null })()`, 60000)
check('land cover and wind load (or report a provider error honestly)', loaded && loaded.every((s) => s === 'AVAILABLE' || s === 'PROVIDER_ERROR'), JSON.stringify(loaded))
if (loaded?.[0] === 'AVAILABLE') check('land-cover raster added to the globe', (await waitFor('window.__gaspRasters', 20000)) === 1)
if (loaded?.[1] === 'AVAILABLE') {
  const arrows = await evaluate(`(() => { const p = window.__gaspViewer.scene.primitives; let n = 0; for (let i = 0; i < p.length; i++) { const x = p.get(i); if (x && x.constructor && x.constructor.name === 'PolylineCollection') n += x.length } return n })()`)
  const windApi = await api('/layers/wind_fields')
  check('wind arrows = provider grid points (model data)', arrows === windApi.features.length && windApi.features.length > 0 && /model data/.test(windApi.metadata.classification), `${arrows} arrows / ${windApi.features.length} points`)
}

// ---------------------------------------------------------------- B. anomaly scene
const live = (await api('/live/investigations?limit=80')).investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED' && (i.pollutant ?? 'CH4') === 'CH4')
const det = await api(`/live/investigations/${live.id}`)
await send('Page.navigate', { url: `${APP}/live?id=${live.id}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 60000)
const f0 = det.findings[0]
await evaluate(`document.querySelector('[data-testid=live-findings] button[data-ref="${f0.ref}"]').click()`)
const st0 = await waitFor(`(() => { const s = window.__gasguardLive?.state(); return s && s.selectedRef === ${JSON.stringify(f0.ref)} && s.plumeActive && s.origin ? s : null })()`, 60000)
check('selecting an anomaly opens the investigation card', (await waitFor(`document.querySelector('[data-testid=anomaly-card]')?.dataset.ref`, 20000)) === f0.ref)
// the 3D anomaly view pins the analysed cell centre (the anomaly coordinates); the source inside the cell is unknown
check('plume is on by default and anchored at the anomaly position', Boolean(st0) && Math.abs(st0.origin.lat - f0.lat) < 1e-6 && Math.abs(st0.origin.lon - f0.lon) < 1e-6)
check('scene footprint is the observed footprint', JSON.stringify(st0?.footprint) === JSON.stringify(f0.footprint))
const card = await evaluate(`document.querySelector('[data-testid=anomaly-card]').innerText`)
check('card shows the measured value and baseline from the API', card.includes(f0.measured.xch4_30d_median_ppb.toFixed(1)) && card.includes(f0.baselines.seasonal_ppb.toFixed(1)))
check('card never shows the score as a percentage', !/score[^\n]*\d+(\.\d+)?\s*%/i.test(card))
check('wind shown only when a wind record exists', f0.wind.available ? /m\/s from/.test(card) : /Wind\s*not available/.test(card))
// spec change (user, 2026-11-21): the 3D view frames the raised block (3 × 3 cells) — within 3 block widths of the
// anomaly (previously < 80 km to a single footprint)
const cam = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); if (!a || !a.block) return null; const c = window.__gasguardLive.viewer().camera.positionCartographic; const d = Math.hypot((c.latitude*180/Math.PI - ${f0.lat}) * 111, (c.longitude*180/Math.PI - ${f0.lon}) * 111 * Math.cos(${f0.lat}*Math.PI/180)); return d < 3 * a.block.widthKm ? d : null })()`, 30000)
check('camera flew to the raised block of the anomaly (< 3 × block width)', cam != null, `${cam?.toFixed(1)} km`)
// the plume's particle collection (640 particles since the v3 volume redesign; the old 1,800-sprite plume used ≥ 1000)
const plumeCollections = `(() => { const p = window.__gasguardLive.viewer().scene.primitives; let n = 0; for (let i = 0; i < p.length; i++) { const x = p.get(i); if (x && x.constructor && x.constructor.name === 'BillboardCollection' && x.length >= 500) n++ } return n })()`

// switching anomalies leaves exactly one scene
let cur = f0
if (det.findings.length > 1) {
  const f1 = det.findings[1]
  await evaluate(`document.querySelector('[data-testid=live-findings] button[data-ref="${f1.ref}"]')?.click() ?? document.querySelector('[aria-label="Show panel"]')?.click()`)
  await sleep(500)
  await evaluate(`document.querySelector('[data-testid=live-findings] button[data-ref="${f1.ref}"]').click()`)
  const st1 = await waitFor(`(() => { const s = window.__gasguardLive.state(); const a = window.__gasguardLive.anomaly(); return s.selectedRef === ${JSON.stringify(f1.ref)} && a?.marker?.lat === ${f1.lat} && a.sprites > 0 ? s : null })()`, 60000)
  check('switching anomaly moves the scene to the new finding', Boolean(st1))
  check('previous plume removed (exactly one plume)', (await evaluate(plumeCollections)) === 1, String(await evaluate(plumeCollections)))
  cur = f1
}

check('plume disclaimer shown with the 3D display controls', /does not represent directly measured plume height, shape or emission rate/.test(await evaluate(`document.querySelector('[data-testid=plume-controls]')?.innerText ?? ''`)))
// spec addition (user, 2026-11-27): the exact illustrative statement required by the brief
check('plume disclaimer states that vertical structure and dispersion are not measured by Sentinel-5P', /Illustrative 3D representation — vertical structure and dispersion are not directly measured by Sentinel-5P/.test(await evaluate(`document.querySelector('[data-testid=plume-controls]')?.innerText ?? ''`)))
// spec change (user, 2026-11-21, failure audit): the subsurface visualization is removed entirely — no clipping, no
// toggle (previously: optional and off by default; when on it clipped the terrain)
check('3D view never clips the terrain (no subsurface)', Boolean(await waitFor(`(window.__gasguardLive.viewer().scene.globe.clippingPolygons?.length ?? 0) === 0 && window.__gasguardLive.anomaly()?.subsurface === false && !document.querySelector('[data-testid=subsurface-toggle]')`, 30000)))

// thermal map built from the selected measured frame only
await evaluate(`document.querySelector('[data-anomaly-view=thermal]').click()`)
const tf = await waitFor(`(() => { const t = window.__gaspThermalField; return t && t.frame ? t : null })()`, 30000)
const tl = await api(`/live/anomaly-timeline?lat=${cur.lat}&lon=${cur.lon}`)
const idx = Number(await evaluate(`document.querySelector('[data-testid=anomaly-timeline]')?.dataset.idx`))
// quantity change (failure audit §2–3): the map shows each cell's seasonal deviation, so cells without an archive baseline
// cannot be coloured and are not drawn
const withDev = (tl.frames[idx]?.cells ?? []).filter((c) => c.seasonal_deviation_ppb != null).length
check("thermal map uses exactly the selected frame's measured cells that have a seasonal baseline", tf && tf.cells === withDev, `${tf?.cells} vs ${withDev}`)
check('thermal-inspired banner states it is not measured thermal imagery', /not measured thermal imagery/.test(await evaluate(`document.querySelector('[data-testid=thermal-inspired-banner]')?.innerText ?? ''`)))
check('thermal map shows no temperature', !/°C/.test(await evaluate(`(document.querySelector('[data-testid=anomaly-card]')?.innerText ?? '') + (document.querySelector('[data-testid=legend]')?.innerText ?? '')`)))

// closing the anomaly view removes the cut; the overview thermal-inspired mode still uses cells with value + baseline
await evaluate(`document.querySelector('[aria-label="Close anomaly view"]').click()`)
check('leaving the anomaly view removes the clipping', Boolean(await waitFor(`!(window.__gasguardLive.viewer().scene.globe.clippingPolygons?.length)`, 30000)))
await evaluate(`document.querySelector('[aria-label="Close anomaly view"]')?.click()`) // second close deselects
await sleep(800)
await evaluate(`document.querySelector('[data-view=thermal]').click()`)
const tf2 = await waitFor(`(() => { const t = window.__gaspThermalField; return t && !t.frame ? t : null })()`, 20000)
const withBase = det.cells.filter((c) => c.value_ppb != null && c.seasonal_baseline_ppb != null).length
check('overview thermal-inspired field uses exactly the cells with a measured value and baseline', tf2 && tf2.cells === withBase, `${tf2?.cells} vs ${withBase}`)
check('overview thermal-inspired legend shows no temperature', !/°C/.test(await evaluate(`document.querySelector('[data-testid=legend]')?.innerText ?? ''`)))

check('No uncaught exceptions / console errors', problems.filter((p) => !/ERR_|net::|favicon|cesium\.com/i.test(p)).length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
try { await fetch(`${BASE}/json/close/${target.id}`) } catch { /* ignore */ }
process.exit(failed.length ? 1 : 0)
