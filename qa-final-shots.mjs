// Final visual evidence from the running app in the visible hardware Chrome (CDP 9224). Read-only.
// usage: node qa-final-shots.mjs <outDir>
import { mkdirSync, writeFileSync } from 'node:fs'
const OUT = process.argv[2] || 'qa-evidence/final-2026-11-21'
mkdirSync(OUT, { recursive: true })
const APP = 'http://127.0.0.1:5173'
const WEAK = { inv: 'LIVE-20261121-062922-9AE1', ref: 'LF-01' }
const STRONG = { inv: 'LIVE-20261112-102041-88E7', ref: 'LF-04' }
const BELOW = { inv: 'LIVE-20261118-090630-2445', ref: 'LF-05' }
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
const waitFor = async (e, ms = 90000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await ev(e); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const tiles = () => waitFor('(window.__gasguardLive?.viewer() ?? window.__gaspViewer)?.scene.globe.tilesLoaded', 40000)
const log = []
const shot = async (n, note) => { await tiles(); await sleep(2500); const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(s.data, 'base64')); log.push({ file: `${n}.png`, note }); console.log('  ', n) }
const clickSel = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`)
async function open(inv) {
  await send('Page.navigate', { url: 'about:blank' }); await sleep(400)
  await send('Page.navigate', { url: `${APP}/live?id=${inv}` }); await sleep(2500)
  await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`)
  await tiles(); await sleep(1500)
}
async function anomaly(ref) {
  await ev(`(document.querySelector('[aria-label="Show panel"]') || { click() {} }).click()`); await sleep(300)
  await clickSel(`[data-testid=live-findings] button[data-ref="${ref}"]`)
  await waitFor(`document.querySelector('[data-testid=anomaly-card]')?.dataset.ref === ${JSON.stringify(ref)} && Number(document.querySelector('[data-testid=anomaly-timeline]')?.dataset.frames) > 0 && window.__gasguardLive.anomaly()?.gridCells > 0 && window.__gasguardLive.anomaly()?.block?.imagery === 'esri'`)
  await sleep(5000)
}
async function mode(m) {
  await clickSel(`[data-anomaly-view=${m}]`)
  const mm = m === 'cutaway' ? '3d' : m
  const done = m === 'thermal' ? '(a.cellsDrawn > 0 || a.rasters > 0)' : m === 'section' ? 'a.transect' : 'a.gridCells > 0'
  await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === ${JSON.stringify(mm)} && ${done} })()`)
  await sleep(3500)
}
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')

// 1. initial globe overview
await send('Page.navigate', { url: `${APP}/` }); await sleep(3000)
await waitFor('Boolean(window.__gaspViewer)'); await sleep(5000)
await shot('01-initial-globe-overview', 'Explore on first load: globe, evidence layers; no anomaly markers until a layer or investigation is chosen')
// 10. full investigation workspace (panel open, scientific overview of the whole area)
await open(STRONG.inv)
await clickSel('[data-camera=aoi]'); await sleep(4500)
await shot('10-full-investigation-workspace', `Live workstation, ${STRONG.inv}: panel, findings, measured cells, verification outlines`)
// 9. live investigation results (newest live CH4 investigation), scientific ground view of its lead finding
const newest = (await ev(`fetch('${APP}/api/live/investigations?limit=50').then(r => r.json())`)).investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED' && (i.pollutant ?? 'CH4') === 'CH4')
await open(newest.id)
await shot('09-live-investigation-results', `Newest live investigation ${newest.id} (scientific view, lead finding selected)`)
// 2. weak anomaly (Delhi, +2.8 ppb)
await open(WEAK.inv); await anomaly(WEAK.ref)
await shot('02-weak-anomaly-3d', 'Delhi LF-01, seasonal deviation +2.8 ppb (HIGH by the model): faint blue volume on the calibrated scale')
// 3./4. strong anomaly (Odisha, +75.3 ppb) and the 3D plume from a second angle
await open(STRONG.inv); await anomaly(STRONG.ref)
await shot('03-strong-anomaly-3d', 'Odisha LF-04, seasonal deviation +75.3 ppb: saturated magenta core (clipped at +34 ppb)')
await ev(`(() => { const v = window.__gasguardLive.viewer(); const a = window.__gasguardLive.anomaly(); const r = a.footprint.slice(0, -1);
  const lon = r.reduce((s, p) => s + p[0], 0) / r.length; const lat = r.reduce((s, p) => s + p[1], 0) / r.length; const C3 = v.camera.position.constructor; const M4 = v.camera.transform.constructor;
  const h = v.camera.heading + 1.15; const pt = -0.3; const R = 175000;
  v.camera.lookAt(C3.fromDegrees(lon, lat, a.marker.height + 6000), new C3(-Math.sin(h) * Math.cos(pt) * R, -Math.cos(h) * Math.cos(pt) * R, -Math.sin(pt) * R)); v.camera.lookAtTransform(M4.IDENTITY); return 1 })()`)
await sleep(3000)
await shot('04-3d-atmospheric-plume-oblique', 'Same volume from a lower oblique angle: stacked density slices over the footprint')
// 6. cross-section, 5. thermal map
await mode('section')
await shot('06-cross-section', 'Transect W–E through LF-04: each bar = one measured cell crossed, value printed, seasonal-baseline zero line')
await mode('thermal')
await shot('05-thermal-map', 'Thermal-style map of the 17 measured cells on the calibrated diverging scale, each value labelled')
// timeline playback mid-run
await mode('cutaway')
await ev(`(() => { const s = [...document.querySelectorAll('[data-testid=anomaly-timeline] select')].find(x => x.getAttribute('aria-label') === 'Playback speed'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
await ev(`(() => { const s = document.querySelector('[data-testid=timeline-select]'); s.value = s.options[10].value; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
await sleep(1500)
await clickSel('[data-testid=timeline-play]'); await sleep(2600)
const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/11-timeline-playback.png`, Buffer.from(s.data, 'base64')); log.push({ file: '11-timeline-playback.png', note: 'Playback running through stored monthly composites (same calibrated scale)' })
await clickSel('[data-testid=timeline-play]')
// below-baseline anomaly (no volume, explained)
await open(BELOW.inv); await anomaly(BELOW.ref)
await shot('12-below-baseline-no-volume', 'LF-05 at −33.6 ppb (HIGH by the model): no volume; the panel states why')
// 7. satellite geographical view (ground-level fallback, satellite close-up)
await open(STRONG.inv); await anomaly(STRONG.ref)
await clickSel('[data-camera=street]')
await waitFor(`document.querySelector('[data-testid=ground-fallback]')`)
await sleep(800)
await shot('07a-ground-level-context-panel', 'Ground-level context: honest unavailable state + working alternatives')
await clickSel('[data-ground=satellite]'); await sleep(9000)
await shot('07b-satellite-geographical-view', 'Satellite close-up of the LF-04 site (≈3 km), illustrative plume off')
// 8. historical investigation (archive → 3D Earth → 3D view)
await send('Page.navigate', { url: `${APP}/analysis/INV-20261112-3C545B` })
await waitFor(`[...document.querySelectorAll('button')].some(b => /View on 3D Earth/.test(b.textContent))`)
await ev(`[...document.querySelectorAll('button')].find(b => /View on 3D Earth/.test(b.textContent)).click()`)
await waitFor(`window.__gasguardLive?.state()?.origin`)
await clickSel('[data-testid=hgv-views] [data-view=cutaway]')
await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.mode === '3d' && a.fieldCells > 0 && a.block && a.block.imagery === 'esri' && a.layers > 0 })()`)
await sleep(6000)
await shot('08-historical-investigation-3d', 'Archive investigation INV-20261112-3C545B (Himachal Pradesh, 2025-08): stored monthly frame, +21.7 ppb')

writeFileSync(`${OUT}/index.json`, JSON.stringify({ captured: new Date().toISOString(), viewport: '1600x900', gpu: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU (Chrome 157, ANGLE D3D11)', shots: log, consoleProblems: problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)) }, null, 2))
console.log('console problems', problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)).length)
process.exit(0)
