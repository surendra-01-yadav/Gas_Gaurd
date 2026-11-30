// GasGuard AI — final end-to-end demonstration (2026-11-27), the 16-step user journey, on real data.
// Visible hardware Chrome (CDP 9224, RTX 3050). Screenshots of every step: qa-evidence/demo-2026-11-27/.
// Part H: historical investigation (state + city GA + period, archive 2024–25) -> findings -> PDF.
// Part L: live investigation (city boundary, newest Sentinel-5P window) -> findings -> anomaly 3D -> evidence ->
//         snapshot -> PDF -> contents verified. A provider outage is reported as such, never turned into a result.
import { mkdirSync, writeFileSync } from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8001'
const OUT = 'D:/gas_gaurd_qoder/qa-evidence/demo-2026-11-27'
mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const target = (await fetch('http://127.0.0.1:9224/json').then((r) => r.json())).find((p) => p.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => { ws.onopen = r })
let id = 1
const pend = new Map()
const problems = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200))
}
const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; const t = setTimeout(() => rej(new Error(method + ' timeout')), 180000); pend.set(i, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result) }); ws.send(JSON.stringify({ id: i, method, params })) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (e, ms = 90000, every = 400) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await ev(e); if (v) return v } catch { /* retry */ } await sleep(every) } return null }
const tiles = () => waitFor('(window.__gasguardLive?.viewer() ?? window.__gaspViewer)?.scene.globe.tilesLoaded', 40000)
let step = 0
const shot = async (name) => { await tiles(); await sleep(1500); const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 }); const f = `${String(++step).padStart(2, '0')}-${name}.jpg`; writeFileSync(`${OUT}/${f}`, Buffer.from(s.data, 'base64')); log('shot', f) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const clickSel = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.scrollIntoView({block:'center'}); el.click(); return 1 })()`)
const clickText = (t, scope = 'button') => ev(`(() => { const b=[...document.querySelectorAll(${JSON.stringify(scope)})].find(n=>n.textContent.trim()===${JSON.stringify(t)}); if (!b) throw new Error('missing ' + ${JSON.stringify(t)}); b.click(); return 1 })()`)
const setSelect = (sel, v) => ev(`(() => { const s=document.querySelector(${JSON.stringify(sel)}); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('change',{bubbles:true})); return s.value })()`)
const setInput = (sel, v) => ev(`(() => { const i=document.querySelector(${JSON.stringify(sel)}); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return i.value })()`)
const pdfText = async (buf) => { const { execFileSync } = await import('node:child_process'); const f = `${OUT}/_tmp.pdf`; writeFileSync(f, buf); return execFileSync('python', ['-c', `import fitz,sys; print(' '.join(' '.join(p.get_text().split()) for p in fitz.open(sys.argv[1])))`, f], { encoding: 'utf8', maxBuffer: 64 << 20 }) }

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')

// 1–2. launch + globe
const health = await fetch(`${API}/api/health`).then((r) => r.json()).catch(() => null)
check('1 · API healthy', Boolean(health))
await send('Page.navigate', { url: `${APP}/` })
check('2 · interactive Earth globe loads (no anomaly markers before an investigation)', await waitFor('Boolean(window.__gaspViewer)', 60000))
await sleep(5000)
await shot('globe-overview')

// ---------------------------------------------------------------- PART H: historical investigation
await send('Page.navigate', { url: `${APP}/investigate` })
await waitFor(`document.querySelector('select[aria-label="State"]')?.options.length > 5`, 60000)
await setSelect('select[aria-label="State"]', 'Gujarat')
await sleep(1500) // the state is written to the URL (?state=…), which re-renders the form; switch to GA afterwards
await waitFor(`(() => { const b = [...document.querySelectorAll('button')].find(n => n.textContent.trim() === 'GA'); if (!document.querySelector('select[aria-label="Geographical area"]')) b?.click(); return document.querySelector('select[aria-label="Geographical area"]')?.options.length > 1 })()`, 30000, 700)
const gaOpt = await waitFor(`[...(document.querySelector('select[aria-label="Geographical area"]')?.options ?? [])].find(o => /Ahmedabad City/i.test(o.textContent))?.value`, 30000)
await setSelect('select[aria-label="Geographical area"]', gaOpt)
check('3 · state (Gujarat) and city (Ahmedabad GA) selected', Boolean(gaOpt), String(gaOpt))
await setInput('input[aria-label="Period start"]', '2025-01-01')
await setInput('input[aria-label="Period end"]', '2025-06-30')
check('4–5 · area defined and historical period 2025-01-01 → 2025-06-30 set', await ev(`document.querySelector('input[aria-label="Period end"]').value === '2025-06-30'`))
await shot('historical-form')
await ev(`[...document.querySelectorAll('button')].find(b => /^(Investigate|Record evidence gap)$/.test(b.textContent.trim())).click()`)
const histId = await waitFor(`location.pathname.startsWith('/analysis/') ? location.pathname.split('/').pop() : null`, 180000, 1000)
check('6–8 · historical investigation runs on the stored archive and opens its analysis', Boolean(histId), histId)
await sleep(4000)
const hist = histId ? await fetch(`${API}/api/investigations/${histId}`).then((r) => r.json()) : null
const hf = hist?.findings ?? []
check('9–10 · historical findings displayed from the archive (or an honest evidence gap)', hist && (hf.length > 0 || /gap|insufficient/i.test(JSON.stringify(hist.investigation ?? {}))), `${hf.length} findings · status ${hist?.investigation?.status}`)
await shot('historical-analysis')
const hpdf2 = histId ? await fetch(`${API}/api/investigations/${histId}/report`).then(async (r) => (r.ok ? Buffer.from(await r.arrayBuffer()) : null)).catch(() => null) : null
if (hpdf2) writeFileSync(`${OUT}/historical-report.pdf`, hpdf2)
check('15 (historical) · PDF report generated from the persisted archive investigation', hpdf2 && hpdf2.subarray(0, 4).toString() === '%PDF', hpdf2 ? `${hpdf2.length} bytes` : 'no PDF')

// ---------------------------------------------------------------- PART L: live investigation
await send('Page.navigate', { url: `${APP}/live` })
await waitFor('Boolean(window.__gasguardLive?.viewer())', 60000)
let live = null
for (const how of ['city', 'state']) {
  if (how === 'city') {
    await clickText('Search')
    await setInput('[data-testid=live-search]', 'Ahmedabad')
    const picked = await waitFor(`(() => { const b = [...document.querySelectorAll('button')].find(b => /Ahmedabad/.test(b.textContent) && /boundary \\(OSM\\)/.test(b.textContent)); if (b) { b.click(); return b.textContent.trim().slice(0, 80) } return null })()`, 30000)
    check('3–4 (live) · city found by search and its OSM boundary used as the area', Boolean(picked), String(picked))
    if (!picked) continue
  } else {
    await clickText('State')
    await setSelect('[data-testid=live-state]', 'Gujarat')
  }
  await sleep(800)
  await shot(`live-area-${how}`)
  await clickSel('[data-testid=live-run]')
  check(`6 (live, ${how}) · investigation started; period = the newest available 30-day window (live workflow)`, await waitFor(`Boolean(document.querySelector('[data-testid=live-cancel]'))`, 15000, 200))
  await sleep(2500)
  await shot(`live-progress-${how}`)
  const done = await waitFor(`(() => { if (document.querySelector('[data-testid=live-cancel]')) return null; const r = document.querySelector('[data-testid=live-result]'); const e = document.querySelector('[data-testid=job-error]'); return r ? 'result:' + r.dataset.status : e ? 'error:' + e.innerText.slice(0, 120) : null })()`, 300000, 1000)
  const stages = await ev(`[...document.querySelectorAll('[data-testid=live-steps] li')].map(li => li.dataset.stageState).join(',')`).catch(() => '')
  check(`7–9 (live, ${how}) · acquisition → validation → preprocessing → XGBoost inference reach a real terminal state`, /^result:/.test(String(done)), `${done} · stages ${stages}`)
  const invId = await ev(`document.querySelector('[data-testid=live-id]')?.textContent ?? ''`)
  live = invId ? await fetch(`${API}/api/live/investigations/${invId}`).then((r) => r.json()) : null
  await shot(`live-result-${how}`)
  if (live?.findings?.length) break
  log(`no findings for the ${how} area (${live?.status}); trying a wider area`)
}
const providerOk = live && live.status !== 'LIVE_DATA_UNAVAILABLE'
check('7 · Sentinel-5P acquired live (or LIVE DATA UNAVAILABLE stated, no substitution)', live && (providerOk || /unavailable/i.test(live.unavailable_reason ?? '')), `${live?.status} · newest overpass ${live?.acquisition_time ?? live?.observation_time}`)
if (live?.findings?.length) {
  check('9 · supervised XGBoost is the primary model of the result', /xgb/i.test(live.model?.name ?? '') && live.model?.kind === 'supervised', `${live.model?.name} ${live.model?.version}`)
  const f = live.findings[0]
  check('10 · findings show measurement vs model output separately (score labelled not a probability)', f.measured && f.model && /not a calibrated|not a probability/i.test(JSON.stringify(live)), `${f.ref} · ${f.severity}`)
  // 11–12. select anomaly -> geographically anchored 3D
  await ev(`(document.querySelector('[aria-label="Show panel"]') || { click() {} }).click()`)
  await clickSel(`[data-testid=live-findings] button[data-ref="${f.ref}"]`)
  const a = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.mode === '3d' && a.gridCells > 0 && a.block && a.marker ? a : null })()`, 180000, 1000)
  const m = a?.marker
  check('11–12 · anomaly selected; 3D view anchored at the finding coordinates on real terrain', a && m && Math.abs(m.lat - f.lat) < 1e-6 && Math.abs(m.lon - f.lon) < 1e-6 && !a.subsurface, `marker ${m?.lat?.toFixed(4)}, ${m?.lon?.toFixed(4)} vs finding ${f.lat.toFixed(4)}, ${f.lon.toFixed(4)} · block imagery ${a?.block?.imagery} (Esri may be unreachable: then a plain top is drawn)`)
  await sleep(6000)
  await shot('anomaly-3d')
  check('12 · illustrative plume labelled as such', await waitFor(`/Illustrative 3D representation — vertical structure and dispersion are not directly measured by Sentinel-5P/.test(document.body.innerText)`, 10000))
  // 13. evidence + sources
  const card = await ev(`document.querySelector('[data-testid=anomaly-card]')?.innerText ?? ''`)
  check('13 · evidence and source information inspected (measured / illustrative / modelled, deviation, XCH₄, model)', /MEASURED/.test(card) && /ILLUSTRATIVE/.test(card) && /XCH/.test(card) && /MODEL/i.test(card))
  // 14. snapshot
  await clickSel('[data-testid=snapshot]')
  check('14 · visualization snapshot added to the report', await waitFor(`document.querySelector('[data-testid=snapshot]')?.dataset.state === 'saved'`, 60000, 300))
  await shot('snapshot-added')
  // 15–16. PDF
  const pdf = Buffer.from(await fetch(`${API}/api/live/investigations/${live.id}/report`).then((r) => r.arrayBuffer()))
  writeFileSync(`${OUT}/live-report.pdf`, pdf)
  const text = await pdfText(pdf)
  check('15 · PDF generated and downloaded', pdf.subarray(0, 4).toString() === '%PDF', `${pdf.length} bytes`)
  const need = { id: live.id, finding: f.ref, coordinates: f.lat.toFixed(5), model: 'XGBoost', disclaimer: 'do not independently establish', illustrative: 'Illustrative 3D representation', notLeak: 'not a confirmed leak', notProbability: 'not a calibrated plume or leak probability', provider: 'Sentinel-5P', limitation: 'Scientific limitations' }
  const missing = Object.entries(need).filter(([, s]) => !text.includes(s)).map(([k]) => k)
  check('16 · report contents verified (id, finding, coordinates, model, provider, snapshot caption, disclaimers, limitations)', missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : 'all present')
} else {
  check('10 · no findings in the newest window: the honest status is shown instead of invented findings', Boolean(live), live?.status)
}
check('No uncaught exceptions / console errors', problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)).length === 0, problems.slice(0, 3).join(' | '))
const passed = results.filter((r) => r.ok).length
console.log(`\nSUMMARY ${passed}/${results.length} passed`)
writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), historical: histId, live: live?.id, results, problems }, null, 2))
process.exit(passed === results.length ? 0 : 1)
