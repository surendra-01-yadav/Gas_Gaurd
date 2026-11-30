// Memory-growth investigation on the hardware GPU (CDP 9224): JS heap after GC per switching cycle, then the effect of
// trimming Cesium's terrain/imagery tile cache, to separate a cache from a leak. Also attributes the 3D view's frame
// cost (volume on / off). Read-only.
import { writeFileSync } from 'node:fs'
const BASE = 'http://127.0.0.1:9224'
const APP = 'http://127.0.0.1:5173'
const LIVE_ID = 'LIVE-20261120-102523-4617'
const target = (await fetch(`${BASE}/json`).then((r) => r.json())).find((p) => p.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res) => { ws.onopen = res })
let nextId = 1
const pending = new Map()
ws.onmessage = (event) => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 180000); pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) }); ws.send(JSON.stringify({ id, method, params })) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (e, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(e); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const clickSel = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`)
const heap = async () => { for (let i = 0; i < 3; i++) { await evaluate('window.gc(); 0'); await sleep(400) } return +(await evaluate('performance.memory.usedJSHeapSize / 1048576')).toFixed(1) }
const tiles = () => evaluate(`(() => { const s = window.__gasguardLive.viewer().scene.globe._surface; let n = 0; let t = s._tileReplacementQueue.head; while (t) { n++; t = t.replacementNext } return n })()`)
const settle = async (mode) => {
  const done = mode === 'thermal' ? 'a.contourSegments > 0' : mode === 'section' ? 'a.curtain' : 'a.gridCells > 0'
  await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === ${JSON.stringify(mode)} && a.marker && ${done} })()`, 90000)
  await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 30000)
  await sleep(2500)
}
const fps = (ms = 6000) => evaluate(`new Promise((res) => { let n = 0; const t0 = performance.now(); const loop = (t) => { n++; if (t - t0 < ${ms}) requestAnimationFrame(loop); else res(+(n / ((t - t0) / 1000)).toFixed(1)) }; requestAnimationFrame(loop) })`)

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')
await send('Page.navigate', { url: `${APP}/live?id=${LIVE_ID}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 120000)
await clickSel('[data-testid=live-findings] button')
await settle('3d')
const out = { cost: {}, cycles: [] }
out.cost.view3dFps = await fps()
await clickSel('[data-testid=plume-controls] [data-layer=plume]')
await waitFor(`window.__gasguardLive.anomaly()?.layers === 0 && window.__gasguardLive.anomaly()?.gridCells > 0`, 60000)
await sleep(4000)
out.cost.view3dVolumeOffFps = await fps()
await clickSel('[data-testid=plume-controls] [data-layer=plume]')
await settle('3d')
out.cycles.push({ cycle: 0, heapMB: await heap(), cachedTiles: await tiles() })
console.log(JSON.stringify(out.cost), JSON.stringify(out.cycles[0]))
for (let c = 1; c <= 8; c++) {
  for (const m of ['section', 'thermal', 'cutaway']) {
    await clickSel(`[data-anomaly-view=${m}]`)
    await settle(m === 'cutaway' ? '3d' : m)
  }
  const row = { cycle: c, heapMB: await heap(), cachedTiles: await tiles() }
  out.cycles.push(row)
  console.log(JSON.stringify(row))
}
// trim the tile cache: if the growth is cached terrain/imagery, the heap drops back
await evaluate(`(() => { const g = window.__gasguardLive.viewer().scene.globe; window.__prevCache = g.tileCacheSize; g.tileCacheSize = 0; return 0 })()`)
await sleep(6000)
out.afterTileTrim = { heapMB: await heap(), cachedTiles: await tiles() }
await evaluate(`window.__gasguardLive.viewer().scene.globe.tileCacheSize = window.__prevCache`)
console.log('after tile-cache trim', JSON.stringify(out.afterTileTrim))
writeFileSync('qa-shots/hw/hw-leak.json', JSON.stringify(out, null, 2))
ws.close()
process.exit(0)
