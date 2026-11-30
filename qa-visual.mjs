// Visual inspection on the hardware GPU (CDP 9224): opens one live investigation, captures each anomaly view, the
// transect chart and the ground-level fallback, and prints the scene read-outs. Read-only.
// usage: node qa-visual.mjs <investigationId> <outDir> [frameKey]
import { mkdirSync, writeFileSync } from 'node:fs'
const [, , INV = 'LIVE-20261121-062922-9AE1', OUT = 'qa-evidence/visual', FRAME = '', REF = ''] = process.argv
mkdirSync(OUT, { recursive: true })
const APP = 'http://127.0.0.1:5173'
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
const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; const t = setTimeout(() => rej(new Error(method + ' timeout')), 120000); pend.set(i, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result) }); ws.send(JSON.stringify({ id: i, method, params })) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (e, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await ev(e); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const shot = async (n) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(s.data, 'base64')); console.log('  screenshot', `${OUT}/${n}.png`) }
const tiles = () => waitFor('window.__gasguardLive.viewer().scene.globe.tilesLoaded', 30000)
const settle = async (mode) => {
  const done = mode === 'thermal' ? 'a.cellsDrawn > 0 || a.rasters > 0' : mode === 'section' ? 'a.transect' : 'a.gridCells > 0'
  await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === ${JSON.stringify(mode)} && a.marker && (${done}) ? a : null })()`, 90000)
  await tiles(); await sleep(3500)
  return ev('window.__gasguardLive.anomaly()')
}
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')
await send('Page.navigate', { url: `${APP}/live?id=${INV}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 120000)
await tiles()
await ev(REF ? `document.querySelector('[data-testid=live-findings] button[data-ref="${REF}"]').click()` : `document.querySelector('[data-testid=live-findings] button').click()`)
// wait for the measured timeline (the view's field switches to the selected frame)
await waitFor(`Number(document.querySelector('[data-testid=anomaly-timeline]')?.dataset.frames) > 0`, 60000)
const a3 = await settle('3d')
if (FRAME) {
  await ev(`(() => { const s = document.querySelector('[data-testid=timeline-select]'); s.value = ${JSON.stringify(FRAME)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(3000)
}
const site = await ev(`document.querySelector('[data-testid=timeline-site]')?.innerText`)
console.log('3d', JSON.stringify({ layers: a3?.layers, sprites: a3?.activeSprites, siteDeviation: (await ev('window.__gasguardLive.anomaly().siteDeviation')), intensity: await ev('window.__gasguardLive.anomaly().plumeIntensity'), S: a3?.scaleMax, timelineSite: site, globe: await ev('window.__gasguardLive.viewer().scene.globe.show'), clipping: await ev('window.__gasguardLive.viewer().scene.globe.clippingPolygons?.length ?? 0') }))
await shot('01-3d-view')
await ev(`document.querySelector('[data-anomaly-view=section]').click()`)
const as = await settle('section')
console.log('section', JSON.stringify({ transect: as?.transect, chartSegments: await ev(`document.querySelector('[data-testid=transect-chart]')?.dataset.segments`) }))
await shot('02-cross-section')
await ev(`document.querySelector('[data-anomaly-view=thermal]').click()`)
const at = await settle('thermal')
console.log('thermal', JSON.stringify({ cellsDrawn: at?.cellsDrawn, rasters: at?.rasters, labels: at?.labels, fieldCells: at?.fieldCells, min: at?.fieldMin, max: at?.fieldMax }))
await shot('03-thermal-map')
await ev(`document.querySelector('[data-camera=street]').click()`)
await waitFor(`document.querySelector('[data-testid=ground-fallback], [data-testid=street-imagery]')`, 30000)
await sleep(800)
await shot('04-ground-level-context')
const hasFallback = await ev(`Boolean(document.querySelector('[data-testid=ground-fallback]'))`)
if (hasFallback) {
  await ev(`document.querySelector('[data-ground=photoreal]').click()`)
  await sleep(9000)
  await tiles(); await sleep(4000)
  await shot('05-ground-level-photoreal')
}
console.log('console problems', problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)).length, problems.slice(0, 3))
ws.close()
process.exit(0)
