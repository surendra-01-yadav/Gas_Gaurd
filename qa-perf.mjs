// First-render timing for the globe pages: time until the Cesium viewer exists, until the first imagery layer
// is attached, and until the visible tiles are loaded. Headless Chrome on :9223 (SwiftShader, so absolute times
// are slower than a GPU browser; use the numbers for before/after comparison).
const BASE = 'http://127.0.0.1:9223'
const APP = process.argv[2] || 'http://127.0.0.1:5173'
const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) })
let nextId = 1
const pending = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const send = (method, params = {}) => new Promise((resolve) => { const id = nextId++; pending.set(id, (m) => resolve(m.result)); ws.send(JSON.stringify({ id, method, params })) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true }); return r?.result?.value }
await send('Page.enable')
await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: false })
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, deviceScaleFactor: 1, mobile: false })
const pages = [['/live', 'window.__gasguardLive?.viewer()'], ['/', 'window.__gaspViewer']]
const out = {}
for (const [path, V] of pages) {
  for (const run of ['cold', 'warm']) {
    await send('Page.navigate', { url: `${APP}${path}` })
    const t0 = Date.now()
    const marks = {}
    while (Date.now() - t0 < 90000) {
      const s = await evaluate(`(() => { const v = ${V}; if (!v) return null; return { imagery: v.imageryLayers.length > 0 && v.imageryLayers.get(0).ready !== false, tiles: v.scene.globe.tilesLoaded, frames: v.scene.frameState.frameNumber } })()`).catch(() => null)
      const t = Date.now() - t0
      if (s && marks.viewer == null) marks.viewer = t
      if (s?.imagery && s.frames > 0 && marks.imagery == null) marks.imagery = t
      if (s?.imagery && s.tiles && marks.tilesLoaded == null) { marks.tilesLoaded = t; break }
      await sleep(150)
    }
    out[`${path} ${run}`] = marks
  }
}
console.log(JSON.stringify(out, null, 1))
ws.close()
