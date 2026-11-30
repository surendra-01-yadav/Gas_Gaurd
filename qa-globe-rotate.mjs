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
const problems = []
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    problems.push(`EXCEPTION: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`)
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
  if (result.exceptionDetails) return { __error: result.exceptionDetails.exception?.description }
  return result.result?.value
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`D:/gas_gaurd_qoder/${name}.png`, Buffer.from(data, 'base64'))
}
await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://localhost:5176/' })
await sleep(9000)

// Zoom out to the wide India view where the satellite is visible.
await evaluate(`(() => {
  const v = window.__gaspViewer
  v.camera.setView({ destination: window.__gaspCesium.Cartesian3.fromDegrees(79.2, 22.4, 5200000) })
  return true
})()`)
await sleep(2500)
await shot('qa-globe-sat-1')
await sleep(4000)
await shot('qa-globe-sat-2')

const sat = await evaluate(`(() => {
  const v = window.__gaspViewer
  const pts = v.entities.values.filter((e) => e.point && e.position)
  const pos = pts.length ? pts[0].position.getValue(v.clock.currentTime) : null
  return {
    pointEntities: pts.length,
    cameraHeight: Math.round(v.camera.positionCartographic.height),
    satCartesian: pos ? [Math.round(pos.x), Math.round(pos.y), Math.round(pos.z)] : null,
  }
})()`)
console.log('sat', JSON.stringify(sat))
console.log('problems', problems.length)
for (const p of problems.slice(0, 10)) console.log('-', p)
ws.close()
process.exit(0)
