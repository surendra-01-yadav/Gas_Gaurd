// GasGuard AI — live investigation browser QA (Tests A, B, C, D, F, G, J).
// Drives the real UI in headless Chrome (CDP on 9223) against the real backend.
import { mkdirSync, writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
const OUT = 'D:/gas_gaurd_qoder/qa-overnight'
mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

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
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`)
}
function send(method, params = {}) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 180000)
    pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed')
  return r.result.value
}
async function shot(name) {
  // Headless Chrome renders WebGL in software (SwiftShader); an animated particle
  // plume makes frames slow, so capture tolerantly and never abort the run on it.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88, optimizeForSpeed: true })
      writeFileSync(`${OUT}/${name}.jpg`, Buffer.from(data, 'base64'))
      log('screenshot', name)
      return
    } catch (e) {
      log('screenshot retry', name, e.message)
    }
  }
  problems.push(`SCREENSHOT TIMEOUT: ${name}`)
}
async function clickSel(selector) {
  const p = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2} })()`)
  if (!p) throw new Error(`not found: ${selector}`)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none' })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 })
}
async function clickText(text) {
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(n=>n.textContent.trim()===${JSON.stringify(text)}); b.click(); return true })()`)
}
async function setSelect(selector, value) {
  await evaluate(`(() => { const s=document.querySelector(${JSON.stringify(selector)}); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change',{bubbles:true})); return s.value })()`)
}
async function setInput(label, value) {
  await evaluate(`(() => { const l=[...document.querySelectorAll('label')].find(n=>n.textContent.trim().startsWith(${JSON.stringify(label)})); const i=l.querySelector('input'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input',{bubbles:true})); return i.value })()`)
}
async function waitFor(expr, ms = 120000, every = 500) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ }
    await sleep(every)
  }
  return null
}
async function waitTiles(ms = 45000) {
  await waitFor(`(() => { const v = window.__gasguardLive?.viewer(); return v && v.scene.globe.tilesLoaded })()`, ms, 1000)
  await sleep(2500)
}
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const stageLog = []
async function runFromUi(progressShot) {
  const before = await evaluate(`document.querySelector('[data-testid=live-id]')?.textContent ?? ''`)
  await clickSel('[data-testid=live-run]')
  // record the backend-driven stage states while the job runs
  const t0 = Date.now()
  let shotTaken = false
  while (Date.now() - t0 < 180000) {
    const st = await evaluate(`[...document.querySelectorAll('[data-testid=live-steps] li')].map(li => li.dataset.stageState).join(',')`).catch(() => '')
    if (st && stageLog[stageLog.length - 1] !== st) stageLog.push(st)
    if (progressShot && !shotTaken && /running/.test(st) && /done/.test(st)) { await shot(progressShot); shotTaken = true }
    const running = await evaluate(`Boolean(document.querySelector('[data-testid=live-cancel]'))`).catch(() => false)
    if (!running && Date.now() - t0 > 1500) break
    await sleep(700)
  }
  const id = await waitFor(`(() => { const t = document.querySelector('[data-testid=live-id]')?.textContent; return t && t !== ${JSON.stringify(before)} && !document.querySelector('[data-testid=live-run]').disabled ? t : null })()`, 180000, 1000)
  return id
}
const api = (path, init) => evaluate(`fetch('/api${path}', ${JSON.stringify(init ?? {})}).then(r => r.json())`)

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: 'http://127.0.0.1:5173', isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: `${APP}/live` })
check('Live page mounts Cesium viewer', await waitFor('Boolean(window.__gasguardLive?.viewer())', 60000))
await waitFor(`window.__gasguardLive.state().terrain === 'world'`, 30000)
check('Cesium World Terrain active', (await evaluate('window.__gasguardLive.state().terrain')) === 'world')

// ---------------- TEST A: Gujarat via the State selector
await clickText('State')
await setSelect('[data-testid=live-state]', 'Gujarat')
const idA = await runFromUi('04-live-workflow-progress')
const resA = await api(`/live/investigations/${idA}`)
const statusA = await evaluate(`document.querySelector('[data-testid=live-result]').dataset.status`)
const freshA = await evaluate(`document.querySelector('[data-testid=live-result]').dataset.freshness`)
check('A · Gujarat investigation created from UI', idA?.startsWith('LIVE-'), idA)
check('A · status is a detection outcome', ['ENHANCEMENT_DETECTED', 'NO_ENHANCEMENT_DETECTED'].includes(statusA), statusA)
check('A · freshness badge LIVE or DELAYED', ['LIVE', 'DELAYED'].includes(freshA), freshA)
check('A · observation newer than historical archive (2025-12)', resA.observation_time > '2025-12-31', resA.observation_time)
await waitTiles()
await shot('A-gujarat-desktop')
// A cached run can finish inside one poll; Refresh bypasses the cache and shows real stage-by-stage progress.
stageLog.length = 0
{
  const before = await evaluate(`document.querySelector('[data-testid=live-id]')?.textContent ?? ''`)
  await clickSel('[data-testid=live-refresh]')
  const t0 = Date.now()
  let shotTaken = false
  while (Date.now() - t0 < 180000) {
    const st = await evaluate(`[...document.querySelectorAll('[data-testid=live-steps] li')].map(li => li.dataset.stageState).join(',')`).catch(() => '')
    if (st && stageLog[stageLog.length - 1] !== st) stageLog.push(st)
    if (!shotTaken && /running/.test(st) && /done/.test(st)) { await shot('04-live-workflow-progress'); shotTaken = true }
    const id = await evaluate(`document.querySelector('[data-testid=live-id]')?.textContent ?? ''`).catch(() => '')
    if (id && id !== before && !(await evaluate(`Boolean(document.querySelector('[data-testid=live-cancel]'))`))) break
    await sleep(600)
  }
}
check('Real progress · stages advanced through intermediate states (cache-bypassing refresh)', stageLog.some((x) => /running/.test(x) && /done/.test(x)), stageLog.slice(0, 5).join(' | '))
check('Acquisition and processing dates shown', /UTC/.test(await evaluate(`document.querySelector('[data-testid=live-processing]')?.textContent ?? ''`)))
check('LIVE PDF link present', Boolean(await evaluate(`document.querySelector('[data-testid=live-pdf]')?.href`)))

// ---------------- TEST B: Himachal Pradesh coverage + freshness
await setSelect('[data-testid=live-state]', 'Himachal Pradesh')
const idB = await runFromUi()
const resB = await api(`/live/investigations/${idB}`)
const covText = await evaluate(`[...document.querySelectorAll('[data-testid=live-result] span')].find(s=>s.textContent==='Coverage')?.nextElementSibling?.textContent ?? ''`)
check('B · Himachal coverage shown in UI', covText.includes(`${resB.coverage.cells_with_valid_retrieval}/${resB.coverage.cells_sampled}`), covText)
check('B · freshness consistent with observation age', resB.freshness === (resB.coverage.observation_age_days <= 7 ? 'LIVE' : 'DELAYED'), `${resB.freshness} · ${resB.coverage.observation_age_days} d`)
const missingShown = await evaluate(`Boolean(document.querySelector('[data-testid=live-missing]'))`)
check('B · limited coverage disclosed', resB.coverage.coverage_fraction >= 0.5 || missingShown, `coverage ${resB.coverage.coverage_fraction}`)
await waitTiles()
await shot('B-himachal-desktop')

// ---------------- TEST C: no observations (polar night)
await clickText('Coordinates')
await setInput('Lat', '86')
await setInput('Lon', '10')
await setInput('Radius km', '60')
await clickText('Use coordinates')
const idC = await runFromUi()
const statusC = await evaluate(`document.querySelector('[data-testid=live-result]').dataset.status`)
check('C · area without observations → INSUFFICIENT_EVIDENCE', statusC === 'INSUFFICIENT_EVIDENCE', `${idC} ${statusC}`)
await shot('C-insufficient-evidence')

// ---------------- TEST D: blocked provider
const blockRes = await api('/live/providers/s5p_tropomi/block?blocked=true', { method: 'POST' })
// Outage simulation needs a backend started with GASGUARD_TEST_MODE=1; say so instead of failing later with a misleading status.
check('D · outage simulation accepted by backend (GASGUARD_TEST_MODE=1)', (blockRes.blocked_providers ?? []).includes('s5p_tropomi'), JSON.stringify(blockRes).slice(0, 160))
await clickText('State')
await setSelect('[data-testid=live-state]', 'Gujarat')
const idD = await runFromUi()
const statusD = await evaluate(`document.querySelector('[data-testid=live-result]').dataset.status`)
const textD = await evaluate(`document.querySelector('[data-testid=live-result]').innerText`)
const resD = await api(`/live/investigations/${idD}`)
check('D · blocked provider → LIVE_DATA_UNAVAILABLE', statusD === 'LIVE_DATA_UNAVAILABLE', statusD)
check('D · banner reads "LIVE DATA UNAVAILABLE"', textD.includes('LIVE DATA UNAVAILABLE'))
check('D · no cells/findings substituted', resD.cells.length === 0 && resD.findings.length === 0 && resD.observation_time === null)
check('D · latest available date explained', /latest historical archive month/i.test(textD), (textD.match(/Latest live observation[^\n]*/) ?? [''])[0])
await shot('D-live-data-unavailable')
await api('/live/providers/s5p_tropomi/block?blocked=false', { method: 'POST' })

// ---------------- TEST F + G: geographic anchoring and switching findings
const list = await api('/live/investigations?limit=200')
let withF = list.investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED')
if (!withF) {
  await setSelect('[data-testid=live-state]', 'Odisha')
  await runFromUi()
  withF = (await api('/live/investigations?limit=5')).investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED')
}
check('F · a live investigation with findings exists', Boolean(withF), withF?.id ?? 'none today')
if (withF) {
  const res = await api(`/live/investigations/${withF.id}`)
  await send('Page.navigate', { url: `${APP}/live?id=${withF.id}` })
  await waitFor('Boolean(window.__gasguardLive?.viewer())', 60000)
  // 2026-11-20 (user decision): selecting an anomaly opens the 3D anomaly view, so the illustrative plume layer is ON by
  // default. It stays labelled illustrative and can be switched off; toggled off and on here to test both states.
  await waitFor(`window.__gasguardLive.state().origin`, 60000)
  await sleep(1500)
  check('F · illustrative plume is on by default for the selected anomaly', (await evaluate('window.__gasguardLive.state().plumeActive')) === true)
  await clickSel('[data-layer=plume]')
  await waitFor(`window.__gasguardLive.state().plumeActive === false`, 15000)
  check('F · plume layer can be switched off', (await evaluate('window.__gasguardLive.state().plumeActive')) === false)
  await clickSel('[data-layer=plume]')
  await waitFor(`window.__gasguardLive.state().plumeActive && window.__gasguardLive.state().origin`, 60000)
  await sleep(3500)
  for (const [i, f] of res.findings.slice(0, 3).entries()) {
    if (i > 0) {
      // 2026-11-20: clicking a finding opens the 3D anomaly view (the auto-selected first finding stays in the scientific
      // ground view). The sidebar collapses in the 3D view; reopen it to reach the findings list.
      await evaluate(`document.querySelector('[aria-label="Show panel"]')?.click()`)
      await sleep(400)
      await clickSel(`[data-testid=live-findings] [data-ref="${f.ref}"]`)
      await waitFor(`(() => { const s = window.__gasguardLive.state(); const a = window.__gasguardLive.anomaly(); return s.selectedRef === ${JSON.stringify(f.ref)} && s.plumeActive && a?.marker?.lat === ${f.lat} && a.sprites > 0 })()`, 60000)
      await sleep(6000)
    }
    const st = await evaluate('window.__gasguardLive.state()')
    const a3 = await evaluate('window.__gasguardLive.anomaly()')
    if (a3) {
      // 3D anomaly view: pin and plume anchored at the anomaly coordinates (cell centre), camera framing the scene
      const ground3 = await evaluate(`window.__gasguardLive.sampleGround(${f.lat}, ${f.lon})`)
      const panel3 = await evaluate(`({ ref: document.querySelector('[data-testid=finding-panel]')?.dataset.ref, value: document.querySelector('[data-testid=finding-value]')?.textContent, coords: document.querySelector('[data-testid=finding-coords]')?.textContent })`)
      check(`F · ${f.ref} 3D view anchored at the anomaly coordinates`, Math.abs(a3.marker.lat - f.lat) < 1e-6 && Math.abs(a3.marker.lon - f.lon) < 1e-6 && Math.abs(st.plumeOrigin.lat - f.lat) < 1e-6)
      // spec change (user, 2026-11-21): in the 3D view the anomaly region is a raised terrain block, so the pin stands on
      // the block's top at the anomaly (previously: on the terrain surface); the block's terrain is the sampled ground
      check(`F · ${f.ref} anomaly pin on the raised block top at the anomaly`, a3.block && Math.abs(a3.marker.height - a3.block.topAtSite) < 5 && Math.abs(a3.block.groundAtSite - ground3) < 1.0, `pin h=${a3.marker.height.toFixed(1)} m · block top=${a3.block?.topAtSite?.toFixed(1)} m · terrain=${ground3.toFixed(2)} m`)
      check(`F · ${f.ref} footprint = observed cell`, JSON.stringify(st.footprint) === JSON.stringify(f.footprint))
      check(`G · ${f.ref} panel + scene updated`, panel3.ref === f.ref && st.selectedRef === f.ref && panel3.value === `${f.measured.xch4_30d_median_ppb.toFixed(1)} ppb` && panel3.coords === `${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}`, JSON.stringify(panel3))
      check(`G · ${f.ref} wind lean only when wind data exist`, st.windApplied === Boolean(f.wind.available), `windApplied=${st.windApplied}`)
      const d3 = await evaluate(`(() => { const c = window.__gasguardLive.viewer().camera.positionCartographic; return Math.hypot((c.latitude*180/Math.PI - ${f.lat}) * 111, (c.longitude*180/Math.PI - ${f.lon}) * 111 * Math.cos(${f.lat}*Math.PI/180)) })()`)
      // spec change (user, 2026-11-21): the 3D view frames the whole raised block (3 × 3 cells) and the plume above it;
      // previously < 90 km to a single footprint
      check(`F · ${f.ref} camera framed on the raised block (< 3 × block width)`, a3.block && d3 < 3 * a3.block.widthKm, `${d3.toFixed(1)} km, block ${a3.block?.widthKm?.toFixed(1)} km`)
      const nPlumes = await evaluate(`(() => { const p = window.__gasguardLive.viewer().scene.primitives; let n = 0; for (let k = 0; k < p.length; k++) { const x = p.get(k); if (x && x.constructor && x.constructor.name === 'BillboardCollection' && x.length >= 500) n++ } return n })()`) // plume particle collection (640 since the v3 volume redesign)
      // 2026-11-21 (failure audit §2): the illustrative volume is drawn iff the footprint cell's measured seasonal deviation
      // is positive; at or below the baseline nothing is drawn (the panel says so). Exact both ways — previously it
      // asserted a volume for every finding, which would have required drawing one over below-baseline cells.
      const devF = f.baselines.seasonal_deviation_ppb
      const volumeExpected = devF != null && devF > 0
      check(`F · ${f.ref} illustrative volume iff measured deviation > 0 (${devF?.toFixed(1)} ppb)`, volumeExpected ? a3.activeSprites > 150 && a3.layers > 0 : a3.activeSprites === 0 && a3.layers === 0, `${a3.activeSprites} elements, ${a3.layers} slices`)
      check(`G · ${f.ref} previous plume removed (exactly one plume)`, nPlumes === 1 && st.plumeSystems === 0, `${nPlumes} plume collections, ${st.plumeSystems} particle systems`)
      await waitTiles(40000)
      check(`F · ${f.ref} no Cesium render error`, !(await evaluate(`Boolean(document.querySelector('.cesium-widget-errorPanel'))`)) && (await evaluate('window.__gasguardLive.viewer().useDefaultRenderLoop')))
      await shot(`FG-${f.ref}-3d-view`)
      continue
    }
    const ground = await evaluate(`window.__gasguardLive.sampleGround(${f.source.lat}, ${f.source.lon})`)
    const panel = await evaluate(`({ ref: document.querySelector('[data-testid=finding-panel]')?.dataset.ref, value: document.querySelector('[data-testid=finding-value]')?.textContent, coords: document.querySelector('[data-testid=finding-coords]')?.textContent, dev: document.querySelector('[data-testid=finding-deviation]')?.textContent })`)
    check(`F · ${f.ref} plume origin at source coordinates`, Math.abs(st.plumeOrigin.lat - f.source.lat) < 1e-6 && Math.abs(st.plumeOrigin.lon - f.source.lon) < 1e-6, `${st.plumeOrigin.lat.toFixed(5)}, ${st.plumeOrigin.lon.toFixed(5)}`)
    check(`F · ${f.ref} plume origin on terrain surface`, Math.abs(st.plumeOrigin.height - ground) < 1.0, `origin h=${st.plumeOrigin.height.toFixed(2)} m · terrain=${ground.toFixed(2)} m`)
    check(`F · ${f.ref} footprint = observed cell`, JSON.stringify(st.footprint) === JSON.stringify(f.footprint))
    check(`G · ${f.ref} panel + scene updated`, panel.ref === f.ref && st.selectedRef === f.ref && panel.value === `${f.measured.xch4_30d_median_ppb.toFixed(1)} ppb` && panel.coords === `${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}`, JSON.stringify(panel))
    check(`G · ${f.ref} wind drift only when wind data exist`, st.windApplied === Boolean(f.wind.available), `windApplied=${st.windApplied} toDeg=${st.windToDeg}`)
    const dist = await evaluate(`window.__gasguardLive.cameraDistanceTo(${f.source.lat}, ${f.source.lon}, ${ground})`)
    // Updated 2026-11-20 (user decision): since the scientific-scene rewrite the camera frames the whole 27.75 km
    // observation footprint obliquely from ~48 km (flyToGround range) instead of a 5 km close-up of an unknown point source.
    check(`F · ${f.ref} camera framed on the observed footprint (< 60 km)`, dist < 60000, `${Math.round(dist)} m`)
    // The illustrative volume is drawn as soft slices; the 3 particle systems (emission 14/10/7 per s) only add motion,
    // so the live particle count depends on the headless browser's frame rate.
    check(`F · ${f.ref} plume visible (volume + particles emitted)`, st.particleCount > 30 && st.plumeSystems === 3, `${st.particleCount} particles, ${st.plumeSystems} systems`)
    check(`G · ${f.ref} previous plume removed (exactly one plume)`, st.plumeSystems === 3)
    await waitTiles(40000)
    check(`F · ${f.ref} no Cesium render error`, !(await evaluate(`Boolean(document.querySelector('.cesium-widget-errorPanel'))`)))
    await shot(i === 0 ? '05-ground-plume' : `FG-${f.ref}-ground-view`)
    if (i === 0) {
      await evaluate(`document.querySelector('[data-testid=finding-panel]').scrollIntoView()`)
      await sleep(600)
      await shot('06-selected-anomaly-explanation')
      const sev = await evaluate(`document.querySelector('[data-testid=finding-panel] [data-severity]')?.dataset.severity`)
      check(`G · ${f.ref} severity chip matches finding`, sev === f.severity, `${sev} vs ${f.severity}`)
    }
  }
  // leave the 3D anomaly view (the selection stays) to return to the overview camera controls
  await evaluate(`document.querySelector('[aria-label="Close anomaly view"]')?.click()`)
  await sleep(1500)
  await clickSel('[data-camera=footprint]')
  await sleep(4000)
  await waitTiles(40000)
  await shot('F-observed-cell-footprint')
  await clickSel('[data-camera=aoi]')
  await sleep(4000)
  await waitTiles(40000)
  await shot('F-whole-area-overlay')
  // layer toggles
  await clickSel('[data-layer=wind]')
  await waitFor(`window.__gasguardLive.state().windApplied === false`, 15000)
  check('G · wind toggle removes drift', (await evaluate('window.__gasguardLive.state().windApplied')) === false)
  await clickSel('[data-layer=plume]')
  await waitFor(`window.__gasguardLive.state().plumeActive === false`, 15000)
  check('G · plume toggle removes particles', (await evaluate('window.__gasguardLive.state().plumeActive')) === false)
  await clickSel('[data-layer=plume]')
  await clickSel('[data-layer=wind]')
  check('Legend shows the five verification classes', (await evaluate(`[...document.querySelectorAll('[data-testid=severity-legend] > span')].length`)) === 5)
  // ---------------- Supervised ML display
  const sup = await evaluate(`({
    model: document.querySelector('[data-testid=live-model]')?.innerText ?? '',
    cls: document.querySelector('[data-testid=finding-class]')?.innerText ?? '',
    prob: document.querySelector('[data-testid=finding-probability]')?.innerText ?? '',
    legend: document.querySelector('[data-testid=legend]')?.innerText ?? '' })`)
  check('ML · primary supervised model + version shown', /s5p_ch4_plume_(xgb|rf) v2\.\d+\.\d+/.test(sup.model) && /XGBoost|RandomForest/.test(sup.model), sup.model.slice(0, 160))
  check('ML · measured test metrics shown', /precision \d+(\.\d)?%/.test(sup.model) && /ROC-AUC 0\.\d+/.test(sup.model), sup.model.slice(0, 200))
  check('ML · Isolation Forest shown as supplementary', /Supplementary[\s\S]*s5p_ch4_iforest v1\.0\.0/.test(sup.model))
  check('ML · predicted class shown on finding', sup.cls === 'METHANE PLUME DETECTED', sup.cls)
  // 2026-11-19: scores are shown as 0–1 ranking scores, not percentages (user decision)
  check('ML · model plume score shown as a 0–1 ranking score (not a percentage or probability)', /^[01]\.\d{3}$/.test(sup.prob), sup.prob)
  check('ML · severity legend explains probability band', /plume-score band/.test(sup.legend) && !/plume-probability/.test(sup.legend))
  // map modes replace imagery instead of stacking it; 2D/3D morph
  await clickSel('[data-mode=hybrid]')
  await waitFor(`window.__gasguardLive.viewer().imageryLayers.length === 3`, 20000)
  await clickSel('[data-mode=satellite]')
  await waitFor(`window.__gasguardLive.viewer().imageryLayers.length === 1`, 20000)
  check('Map modes swap imagery without duplicating layers', (await evaluate('window.__gasguardLive.viewer().imageryLayers.length')) === 1)
  await clickSel('[data-camera=aoi]')
  await sleep(4000)
  const centreBefore = await evaluate(`(() => { const v = window.__gasguardLive.viewer(); const C = v.camera.pickEllipsoid({ x: v.canvas.clientWidth / 2, y: v.canvas.clientHeight / 2 }); if (!C) return null; const r = Math.hypot(C.x, C.y, C.z); return { lat: Math.asin(C.z / r) * 180 / Math.PI, lon: Math.atan2(C.y, C.x) * 180 / Math.PI } })()`)
  await clickSel('[data-testid=toggle-2d]')
  check('2D mode', Boolean(await waitFor('window.__gasguardLive.viewer().scene.mode === 2', 20000)))
  await sleep(1500)
  await clickSel('[data-testid=toggle-2d]')
  check('back to 3D', Boolean(await waitFor('window.__gasguardLive.viewer().scene.mode === 3', 20000)))
  await sleep(1500)
  const centreAfter = await evaluate(`(() => { const v = window.__gasguardLive.viewer(); const C = v.camera.pickEllipsoid({ x: v.canvas.clientWidth / 2, y: v.canvas.clientHeight / 2 }); if (!C) return null; const r = Math.hypot(C.x, C.y, C.z); return { lat: Math.asin(C.z / r) * 180 / Math.PI, lon: Math.atan2(C.y, C.x) * 180 / Math.PI } })()`)
  check('2D/3D switch keeps the investigated area in view (no reset to the default globe view)',
    Boolean(centreBefore && centreAfter && Math.abs(centreBefore.lat - centreAfter.lat) < 1.5 && Math.abs(centreBefore.lon - centreAfter.lon) < 1.5),
    JSON.stringify({ centreBefore, centreAfter }))

  // ---------------- TEST J: mobile
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Page.navigate', { url: `${APP}/live?id=${withF.id}` })
  await waitFor(`window.__gasguardLive?.state().plumeActive`, 60000)
  await sleep(4000)
  await waitTiles(40000)
  const layout = await evaluate(`({ sw: document.documentElement.scrollWidth, iw: innerWidth, canvas: document.querySelector('[data-testid=live-earth] canvas')?.getBoundingClientRect().height, panel: document.querySelector('[data-testid=live-panel]')?.getBoundingClientRect().height })`)
  check('J · mobile: no horizontal overflow', layout.sw <= layout.iw + 1, JSON.stringify(layout))
  check('J · mobile: globe and panel both visible', layout.canvas > 250 && layout.panel > 150, JSON.stringify(layout))
  const overlay = await evaluate(`(() => {
    const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom } };
    const tb = r('[data-testid=toggle-2d]'); const lp = r('[data-layer=overlay]');
    const overlap = tb && lp && !(tb.r <= lp.l || lp.r <= tb.l || tb.b <= lp.t || lp.b <= tb.t);
    return { legendOpen: Boolean(document.querySelector('[data-testid=legend]')), legendToggle: Boolean(document.querySelector('[data-testid=legend-toggle]')), toolbarCoveredByLayers: Boolean(overlap) } })()`)
  check('J · mobile: legend collapsed and 2D/Reset toolbar not covered by layer controls', !overlay.legendOpen && overlay.legendToggle && !overlay.toolbarCoveredByLayers, JSON.stringify(overlay))
  await shot('08-mobile-layout')
  await evaluate(`document.querySelector('[data-testid=finding-panel]').scrollIntoView()`)
  await sleep(800)
  await shot('J-mobile-finding-panel')
  for (const [w, h] of [[768, 1024], [1366, 768]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 1024 })
    await send('Page.navigate', { url: `${APP}/live?id=${withF.id}` })
    await waitFor(`window.__gasguardLive?.state().plumeActive`, 60000)
    await sleep(2500)
    const lay = await evaluate(`({ sw: document.documentElement.scrollWidth, iw: innerWidth, run: Boolean(document.querySelector('[data-testid=live-run]')), legend: Boolean(document.querySelector('[data-testid=legend]')) })`)
    check(`J · ${w}px: no overflow, controls present`, lay.sw <= lay.iw + 1 && lay.run && lay.legend, JSON.stringify(lay))
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `${APP}/live?id=${withF.id}` })
  await waitFor(`window.__gasguardLive?.state().plumeActive`, 60000)
  await sleep(4000)
  await waitTiles(40000)
  await shot('J-desktop-finding')
}

// ---------------- Integration across the app
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: `${APP}/analysis` })
check('Investigations page lists LIVE investigations separately', Boolean(await waitFor(`document.querySelectorAll('[data-testid=live-investigation-list] li').length > 0`, 30000)))
check('Investigations page labels archive as Historical', /historical/i.test(await evaluate('document.body.innerText')))
await send('Page.navigate', { url: `${APP}/sources` })
await waitFor(`document.querySelectorAll('[data-testid=supervised-row]').length >= 2`, 30000)
{
  const rowsTxt = await evaluate(`[...document.querySelectorAll('[data-testid=supervised-row]')].map(r => r.dataset.active + '|' + r.innerText.replace(/\\s+/g, ' ')).join(' || ')`)
  check('ML · Sources page compares XGBoost and Random Forest with measured metrics', /XGBoost/.test(rowsTxt) && /RandomForest/.test(rowsTxt) && /0\.\d{3}/.test(rowsTxt), rowsTxt.slice(0, 220))
  check('ML · exactly one supervised model marked PRIMARY', (rowsTxt.match(/PRIMARY/g) || []).length === 1)
  check('ML · Isolation Forest relabelled supplementary', /Isolation Forest anomaly detector/.test(await evaluate('document.body.innerText')))
  await evaluate(`document.querySelector('[data-testid=supervised-models]').scrollIntoView()`)
  await sleep(800)
  await shot('09-supervised-model-comparison')
}
await send('Page.navigate', { url: `${APP}/reports` })
check('Reports page lists LIVE PDFs', Boolean(await waitFor(`[...document.querySelectorAll('[data-testid=live-investigation-list] a')].some(a => a.textContent.includes('LIVE PDF'))`, 30000)))
const pdf = await evaluate(`(async () => { const a = [...document.querySelectorAll('[data-testid=live-investigation-list] a')].find(x => x.textContent.includes('LIVE PDF')); const r = await fetch(a.href); const b = new Uint8Array(await r.arrayBuffer()); return { type: r.headers.get('content-type'), head: String.fromCharCode(...b.slice(0, 5)), size: b.length } })()`)
check('LIVE PDF downloads as a valid PDF', pdf.type === 'application/pdf' && pdf.head === '%PDF-' && pdf.size > 5000, JSON.stringify(pdf))
await send('Page.navigate', { url: `${APP}/` })
await waitFor('Boolean(window.__gaspViewer)', 60000)
await sleep(2500)
await evaluate(`(() => { const sel = document.querySelector('aside select'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, 'Gujarat'); sel.dispatchEvent(new Event('change', { bubbles: true })); return sel.value })()`)
await sleep(1500)
await clickSel('[data-testid=explore-live]')
check('Explore "Live investigation" opens /live with the AOI', Boolean(await waitFor(`location.pathname === '/live' && location.search.includes('state=Gujarat') && (document.querySelector('[data-testid=live-selection]')?.textContent ?? '').includes('Gujarat')`, 30000)))
const hist = await api('/investigations?limit=200')
const histWithF = hist.investigations.find((i) => i.evidence_mode === 'real' && (i.summary?.finding_count ?? 0) > 0)
if (histWithF) {
  await send('Page.navigate', { url: `${APP}/analysis/${histWithF.id}` })
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('View on 3D Earth'))`, 30000)
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('View on 3D Earth')).click()`)
  const hv = await waitFor(`document.querySelector('[data-testid=historical-ground-view]') && window.__gasguardLive?.state().plumeActive && window.__gasguardLive.state().origin`, 60000)
  const hs = await evaluate('window.__gasguardLive?.state() ?? null')
  check('Historical finding opens on the 3D Earth (HISTORICAL label)', Boolean(hv) && /Historical investigation/i.test(await evaluate(`document.querySelector('[data-testid=historical-ground-view]')?.innerText ?? ''`)))
  if (hs?.origin) {
    const g = await evaluate(`window.__gasguardLive.sampleGround(${hs.origin.lat}, ${hs.origin.lon})`)
    check('Historical plume origin on terrain', Math.abs(hs.origin.height - g) < 1, `${hs.origin.height.toFixed(2)} vs ${g.toFixed(2)}`)
    check('Historical plume radial (no wind stored)', hs.windApplied === false)
  }
  await waitTiles(40000)
  await shot('07-historical-ground-view')
}

const relevant = problems.filter((p) => !/ERR_ABORTED|net::|favicon/.test(p))
check('No uncaught exceptions / console errors', relevant.length === 0, relevant.slice(0, 5).join(' | '))
writeFileSync('D:/gas_gaurd_qoder/qa-logs/qa-live.json', JSON.stringify({ when: new Date().toISOString(), results, problems }, null, 2))
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
await send('Target.closeTarget', { targetId: target.id }).catch(() => {})
ws.close()
process.exit(failed ? 1 : 0)
