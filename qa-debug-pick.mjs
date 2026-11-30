import { writeFileSync } from 'node:fs'

const PORT = 9223
const BASE = `http://127.0.0.1:${PORT}`
const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})
let nextId = 1
const pending = new Map()
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
}
function send(method, params = {}) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, (message) => {
      if (message.error) reject(new Error(`${method}: ${message.error.message}`))
      else resolve(message.result)
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) {
    return { __error: result.exceptionDetails.exception?.description ?? result.exceptionDetails.text }
  }
  return result.result?.value
}
await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://localhost:5176/' })
await sleep(10000)

async function setSelect(index, value) {
  await evaluate(`(() => {
    const select = document.querySelectorAll('aside select')[${index}]
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
    setter.call(select, ${JSON.stringify(value)})
    select.dispatchEvent(new Event('change', { bubbles: true }))
    return select.value
  })()`)
  await sleep(1200)
}
await setSelect(0, 'Assam')
await setSelect(1, 'Dispur')
await sleep(4000)

// Project the first gaspProperties footprint's center to window coords and drillPick there.
const result = await evaluate(`(async () => {
  try {
  const viewer = window.__gaspViewer
  const Cesium = window.__gaspCesium
  if (!viewer) return { error: 'no viewer' }
  const entity = viewer.entities.values.find((e) => e.gaspProperties)
  if (!entity) return { error: 'no gasp entity' }
  const g = entity.gaspProperties
  const keys = Object.keys(g)
  const sample = {}
  for (const k of keys.slice(0, 20)) sample[k] = typeof g[k] === 'object' ? JSON.stringify(g[k])?.slice(0, 60) : String(g[k])?.slice(0, 60)
  const lon = Number(g.lon ?? g.longitude)
  const lat = Number(g.lat ?? g.latitude)
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return { keys, sample }
  const center = Cesium.Cartesian3.fromDegrees(lon, lat, 0)
  let win
  try {
    win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, center)
  } catch (e) {
    return { error: 'w2w threw', msg: e.message, gasp: { lat: g.lat, lon: g.lon, keys: Object.keys(g).slice(0, 10) } }
  }
  if (!win) return { error: 'no window coords', gasp: { lat: g.lat, lon: g.lon } }
  const canvas = viewer.scene.canvas
  const rect = canvas.getBoundingClientRect()
  const fx = win.x / rect.width
  const fy = win.y / rect.height
  const drill = viewer.scene.drillPick({ x: win.x, y: win.y }, 8)
  return {
    fx: +fx.toFixed(3),
    fy: +fy.toFixed(3),
    drill: drill.map((picked) => ({
      prim: picked?.primitive?.constructor?.name,
      hasGasp: !!picked?.id?.gaspProperties,
      entityId: picked?.id?.id,
    })),
    entityShow: entity.isShowing,
  }
  } catch (e) {
    return { fatal: e.message, stack: (e.stack ?? '').split('\\n').slice(0, 4) }
  }
})()`)
console.log(JSON.stringify(result, null, 1))
ws.close()
process.exit(0)
