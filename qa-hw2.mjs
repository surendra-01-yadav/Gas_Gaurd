// Hardware benchmark on the RTX 3050 (visible Chrome, CDP 9224) with Windows GPU counters (qa-gpu-sampler.ps1).
// Scenarios A–J, 3 runs of the main 3D scenario, and a 20-cycle stability run. Each scenario measures for WINDOW_MS:
// requestAnimationFrame frame times (avg / min / 1 % low FPS, avg frame time) in the page, JS heap after GC, and the
// Windows counters averaged over the same wall-clock window. Read-only: opens stored investigations only.
// usage: node qa-hw2.mjs <outDir>
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
const OUT = process.argv[2] || 'qa-evidence/hw-benchmark'
mkdirSync(OUT, { recursive: true })
const APP = 'http://127.0.0.1:5173'
const WINDOW_MS = 12000
const WEAK = { inv: 'LIVE-20261121-062922-9AE1', ref: 'LF-01' } // Delhi, +2.8 ppb
const STRONG = { inv: 'LIVE-20261112-102041-88E7', ref: 'LF-04' } // Odisha, +75.3 ppb
const CSV = `${OUT}/gpu-samples.csv`
const STOP = `${OUT}/sampler.stop`
if (existsSync(STOP)) rmSync(STOP)
const sampler = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'qa-gpu-sampler.ps1', CSV, STOP], { stdio: 'ignore', detached: false })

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
const waitFor = async (e, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await ev(e); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const shot = async (n) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(s.data, 'base64')) }
const heap = async () => { for (let i = 0; i < 3; i++) { await ev('window.gc && window.gc(); 0'); await sleep(300) } return +(await ev('performance.memory.usedJSHeapSize / 1048576')).toFixed(1) }
const viewerTiles = (ms = 30000) => waitFor('window.__gasguardLive ? window.__gasguardLive.viewer().scene.globe.tilesLoaded : (window.__gaspViewer ? window.__gaspViewer.scene.globe.tilesLoaded : false)', ms)
const frameStats = (ms) => ev(`new Promise((res) => { const d = []; let last = performance.now(); const t0 = last;
  const loop = (t) => { d.push(t - last); last = t; if (t - t0 < ${ms}) requestAnimationFrame(loop); else { d.shift(); const s = d.slice().sort((a, b) => a - b); const avg = d.reduce((a, b) => a + b, 0) / d.length;
    const p99 = s[Math.min(s.length - 1, Math.floor(0.99 * s.length))];
    res({ avgFps: +(1000 / avg).toFixed(1), minFps: +(1000 / s[s.length - 1]).toFixed(1), low1Fps: +(1000 / p99).toFixed(1), avgFrameMs: +avg.toFixed(2), p99FrameMs: +p99.toFixed(1), frames: d.length }) } };
  requestAnimationFrame(loop) })`)
const sceneCounts = () => ev(`(() => { const v = window.__gasguardLive?.viewer() ?? window.__gaspViewer; return v ? { primitives: v.scene.primitives.length, entities: v.entities.values.length, imagery: v.imageryLayers.length, dataSources: v.dataSources.length } : null })()`)
const results = []
async function measure(name, extra = {}) {
  await sleep(1500)
  const t0 = Date.now()
  const fs = await frameStats(WINDOW_MS)
  const t1 = Date.now()
  const h = await heap()
  const row = { scenario: name, t0, t1, ...fs, jsHeapMB: h, scene: await sceneCounts(), ...extra }
  results.push(row)
  console.log(name, JSON.stringify({ ...fs, jsHeapMB: h }))
  return row
}
const clickSel = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`)
async function openInvestigation(inv) {
  await send('Page.navigate', { url: 'about:blank' }); await sleep(500)
  await send('Page.navigate', { url: `${APP}/live?id=${inv}` }); await sleep(2500)
  await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 120000)
  await viewerTiles()
}
async function anomaly(ref, mode = 'cutaway') {
  await ev(`(document.querySelector('[aria-label="Show panel"]') || { click() {} }).click()`)
  await sleep(300)
  await clickSel(`[data-testid=live-findings] button[data-ref="${ref}"]`)
  await waitFor(`Number(document.querySelector('[data-testid=anomaly-timeline]')?.dataset.frames) > 0`, 60000)
  await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === '3d' && a.gridCells > 0 })()`, 90000)
  if (mode !== 'cutaway') await setMode(mode)
  await viewerTiles(); await sleep(3000)
}
async function setMode(mode) {
  await clickSel(`[data-anomaly-view=${mode}]`)
  const m = mode === 'cutaway' ? '3d' : mode
  const done = mode === 'thermal' ? '(a.cellsDrawn > 0 || a.rasters > 0)' : mode === 'section' ? 'a.transect' : 'a.gridCells > 0'
  await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === ${JSON.stringify(m)} && ${done} })()`, 90000)
  await viewerTiles(); await sleep(2500)
}

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')
const env = await (async () => { await send('Page.navigate', { url: `${APP}/` }); await sleep(3000); return ev(`(() => { const gl = document.createElement('canvas').getContext('webgl2'); const e = gl.getExtension('WEBGL_debug_renderer_info'); return { renderer: gl.getParameter(e.UNMASKED_RENDERER_WEBGL), vendor: gl.getParameter(e.UNMASKED_VENDOR_WEBGL), ua: navigator.userAgent, viewport: innerWidth + 'x' + innerHeight, dpr: devicePixelRatio } })()`) })()
console.log('env', JSON.stringify(env))
await sleep(8000)
await measure('0 baseline · app idle on the Explore globe (no investigation)')

// A. globe overview (live workstation, whole investigation area, no anomaly view)
await openInvestigation(STRONG.inv)
await clickSel('[data-camera=aoi]'); await sleep(4000); await viewerTiles()
await measure('A · globe overview (investigation area)'); await shot('A-overview')
// B. weak anomaly 3D
await openInvestigation(WEAK.inv)
await anomaly(WEAK.ref)
await measure('B · weak anomaly · 3D view (+2.8 ppb)'); await shot('B-weak-3d')
// C. strong anomaly 3D × 3 runs
await openInvestigation(STRONG.inv)
await anomaly(STRONG.ref)
for (let r = 1; r <= 3; r++) await measure(`C · strong anomaly · 3D view (+75.3 ppb) · run ${r}`)
await shot('C-strong-3d')
// D. thermal, E. cross-section
await setMode('thermal'); await measure('D · Thermal Map (strong)'); await shot('D-thermal')
await setMode('section'); await measure('E · Cross-Section (strong)'); await shot('E-section')
await setMode('cutaway')
// H. timeline playback at 4× over every stored frame
await ev(`(() => { const s = [...document.querySelectorAll('[data-testid=anomaly-timeline] select')].find(x => x.getAttribute('aria-label') === 'Playback speed'); s.value = '4'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
await ev(`(() => { const s = document.querySelector('[data-testid=timeline-select]'); s.value = s.options[0].value; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
await sleep(2000)
await clickSel('[data-testid=timeline-play]')
const nFrames = Number(await ev(`document.querySelector('[data-testid=anomaly-timeline]').dataset.frames`))
await measure('H · timeline playback (4×, all stored frames)', { timelineFrames: nFrames })
await waitFor(`Number(document.querySelector('[data-testid=anomaly-timeline]').dataset.idx) >= ${nFrames - 1}`, 60000)
// F. historical investigation (archive → 3D Earth → 3D view)
const arch = (await ev(`fetch('${APP}/api/investigations?limit=200').then(r => r.json())`)).investigations.find((i) => i.id === 'INV-20261112-3C545B') ?? null
if (arch) {
  await send('Page.navigate', { url: `${APP}/analysis/${arch.id}` })
  await waitFor(`[...document.querySelectorAll('button')].some(b => /View on 3D Earth/.test(b.textContent))`, 60000)
  await ev(`[...document.querySelectorAll('button')].find(b => /View on 3D Earth/.test(b.textContent)).click()`)
  await waitFor(`window.__gasguardLive?.state()?.origin`, 90000)
  await clickSel('[data-testid=hgv-views] [data-view=cutaway]')
  await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.mode === '3d' && a.fieldCells > 0 })()`, 90000)
  await viewerTiles(); await sleep(3000)
  await measure('F · historical investigation · 3D view', { investigation: arch.id }); await shot('F-historical-3d')
}
// G. live investigation results (newest live CH4 investigation with findings), scientific view
const newest = (await ev(`fetch('${APP}/api/live/investigations?limit=50').then(r => r.json())`)).investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED' && (i.pollutant ?? 'CH4') === 'CH4')
await openInvestigation(newest.id)
await measure('G · live investigation results (newest)', { investigation: newest.id }); await shot('G-live-results')
// J. multiple geographical overlays (Explore: land cover + wind + land-surface temperature + S5P area layer)
await send('Page.navigate', { url: `${APP}/` }); await sleep(3000)
await waitFor('Boolean(window.__gaspViewer)', 60000)
for (const c of ['land_cover', 'wind_fields', 'thermal_infrared']) await ev(`document.querySelector('[data-layer-row=${c}] [role=switch]')?.click()`)
await waitFor(`['land_cover','wind_fields','thermal_infrared'].every(c => !/LOADING/.test(document.querySelector('[data-layer-row='+c+']')?.dataset.layerState ?? ''))`, 90000)
await sleep(6000)
await measure('J · Explore globe with 3 geographical overlays', { overlays: await ev(`['land_cover','wind_fields','thermal_infrared'].map(c => c + ':' + document.querySelector('[data-layer-row='+c+']')?.dataset.layerState).join(' ')`) })
await shot('J-overlays')
for (const c of ['land_cover', 'wind_fields', 'thermal_infrared']) await ev(`document.querySelector('[data-layer-row=${c}] [role=switch]')?.click()`)

// I. stability: 20 cycles of open → 3D → thermal → section → switch investigation → play/pause → overview
const stab = []
await openInvestigation(STRONG.inv)
const h0 = await heap()
stab.push({ cycle: 0, heapMB: h0, scene: await sceneCounts(), t: Date.now() })
const invs = [STRONG, WEAK]
for (let c = 1; c <= 20; c++) {
  const cur = invs[c % 2]
  await openInvestigation(cur.inv)
  await anomaly(cur.ref)
  await setMode('thermal')
  await setMode('section')
  await setMode('cutaway')
  await clickSel('[data-testid=timeline-play]'); await sleep(2500); await clickSel('[data-testid=timeline-play]')
  await clickSel('[aria-label="Close anomaly view"]'); await sleep(1500)
  const row = { cycle: c, investigation: cur.inv, heapMB: await heap(), scene: await sceneCounts(), anomalyGone: (await ev('window.__gasguardLive.anomaly()')) === null, t: Date.now() }
  stab.push(row)
  console.log('stability', JSON.stringify(row))
}
// return to the overview after cleanup, same investigation as cycle 0
await openInvestigation(STRONG.inv)
await sleep(4000)
stab.push({ cycle: 'after cleanup', heapMB: await heap(), scene: await sceneCounts(), t: Date.now() })
console.log('stability after cleanup', JSON.stringify(stab[stab.length - 1]))
await measure('I · after 20 switching cycles · overview')

// stop the sampler and attach Windows counters to every scenario window
writeFileSync(STOP, '')
await sleep(6000)
const rows = readFileSync(CSV, 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',').map(Number))
const win = (t0, t1) => rows.filter((r) => r[0] >= t0 - 2000 && r[0] <= t1 + 2000)
const avg = (a, i) => (a.length ? +(a.reduce((s, r) => s + r[i], 0) / a.length).toFixed(1) : null)
for (const r of results) {
  const w = win(r.t0, r.t1)
  Object.assign(r, { samples: w.length, nvidia3dPct: avg(w, 1), igpu3dPct: avg(w, 2), gpuProcDedicatedMB: avg(w, 3), gpuProcSharedMB: avg(w, 4), adapterDedicatedMB: avg(w, 5), chromeWorkingSetMB: avg(w, 6), gpuProcPrivateMB: avg(w, 7) })
}
for (const s of stab) {
  const w = rows.filter((r) => Math.abs(r[0] - s.t) < 6000)
  Object.assign(s, { gpuProcDedicatedMB: avg(w, 3), chromeWorkingSetMB: avg(w, 6) })
}
const report = { env, windowMs: WINDOW_MS, results, stability: stab, consoleProblems: problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)) }
writeFileSync(`${OUT}/hw-benchmark.json`, JSON.stringify(report, null, 2))
console.log(`REPORT ${OUT}/hw-benchmark.json · console problems ${report.consoleProblems.length}`)
ws.close()
process.exit(0)
