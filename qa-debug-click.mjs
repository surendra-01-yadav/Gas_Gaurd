import { writeFileSync } from 'node:fs'

const PORT = 9223
const BASE = `http://127.0.0.1:${PORT}`

async function waitFor(url, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url)
      if (res.ok) return res.json()
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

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
  const result = await send('Runtime.evaluate', { expression, returnByValue: true })
  return result.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://localhost:5176/' })
await sleep(9000)

// Select Assam + Dispur like the main flow.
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
await sleep(3000)

const probe = await evaluate(`(() => {
  const canvas = document.querySelector('.cesium-widget canvas')
  const rect = canvas.getBoundingClientRect()
  const x = rect.left + rect.width * 0.5
  const y = rect.top + rect.height * 0.5
  const top = document.elementFromPoint(x, y)
  return {
    rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    topTag: top?.tagName,
    topClass: top?.className?.toString?.().slice(0, 120) ?? null,
    isCanvas: top === canvas,
  }
})()`)
console.log('probe', JSON.stringify(probe))

// Attach a temporary listener to see if pointer/mouse events reach the canvas.
await evaluate(`(() => {
  window.__hits = []
  const canvas = document.querySelector('.cesium-widget canvas')
  for (const type of ['pointerdown', 'mousedown', 'click']) {
    canvas.addEventListener(type, (e) => window.__hits.push(type + '@' + e.clientX + ',' + e.clientY))
  }
  return true
})()`)

const fractions = [
  [0.593, 0.292], [0.335, 0.292], [0.43, 0.292], [0.72, 0.292],
  [0.335, 0.42], [0.52, 0.42], [0.335, 0.543], [0.5, 0.3],
]
let opened = false
for (const [fx, fy] of fractions) {
  const point = await evaluate(`(() => {
    const canvas = document.querySelector('.cesium-widget canvas')
    const rect = canvas.getBoundingClientRect()
    return { x: rect.left + rect.width * ${fx}, y: rect.top + rect.height * ${fy} }
  })()`)
  const x = Math.round(point.x)
  const y = Math.round(point.y)
  await evaluate(`window.__hits = []`)
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
  await sleep(2000)
  const hits = await evaluate(`JSON.stringify(window.__hits)`)
  opened = await evaluate(`document.body.innerText.includes('Anomaly Analysis')`)
  console.log(`click ${fx},${fy} hits=${hits} opened=${opened}`)
  if (opened) break
}

const { data } = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('D:/gas_gaurd_qoder/qa-debug-click.png', Buffer.from(data, 'base64'))
ws.close()
process.exit(0)
