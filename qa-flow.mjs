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

await waitFor(`${BASE}/json/version`)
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
    const detail = message.params.exceptionDetails
    problems.push(`EXCEPTION: ${detail.exception?.description ?? detail.text}`)
  }
  if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    problems.push(`LOG: ${message.params.entry.text}`)
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    const text = message.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
    problems.push(`CONSOLE: ${text}`)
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

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'eval failed')
  return result.result.value
}

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(`D:/gas_gaurd_qoder/${name}.png`, Buffer.from(data, 'base64'))
}

async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await sleep(350)
}

async function clickElement(expression) {
  const point = await evaluate(`(() => {
    const el = ${expression}
    if (!el) return null
    const rect = el.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  if (!point) throw new Error(`element not found: ${expression}`)
  await clickAt(Math.round(point.x), Math.round(point.y))
}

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

const step = (label, ok) => console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)

await send('Page.navigate', { url: 'http://localhost:5176/' })
await sleep(9000)

await setSelect(0, 'Assam')
await setSelect(1, 'Dispur')
await shot('qa-flow-city-zoom')

// Redesign (2026-11-19): Explore has one Investigate action; the archive run is chosen with the 'Archive 2024–25' toggle.
await clickElement(`[...document.querySelectorAll('aside button')].find((b) => b.textContent.trim() === 'Archive 2024–25')`)
await clickElement(`[...document.querySelectorAll('aside button')].find((b) => b.textContent.trim() === 'Investigate')`)

let ready = false
for (let i = 0; i < 150; i += 1) {
  ready = await evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Results'))`)
  if (ready) break
  await sleep(1000)
}
step('investigate completes + Results button appears', ready)
await sleep(2500)
await shot('qa-flow-investigated')

const hasResultsButton = await evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Results'))`)
step('globe keeps highlights, Results button available', hasResultsButton)

// Open the results overlay via the small button.
await clickElement(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Results'))`)
await sleep(2500)
const resultsShown = await evaluate(`document.body.innerText.includes('Methane concentration')`)
step('results overlay opens from Results button', resultsShown)
await shot('qa-flow-results')
await clickElement(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Return to globe'))`)
await sleep(1200)

// Click a methane cell on the globe to open the 3D analysis directly.
// Probe a grid of canvas points until the analysis opens (cells are sparse).
const fractions = [
  [0.5, 0.52], [0.4, 0.4], [0.6, 0.4], [0.3, 0.32], [0.5, 0.3],
  [0.7, 0.32], [0.35, 0.55], [0.55, 0.55], [0.75, 0.5], [0.25, 0.45],
  [0.45, 0.22], [0.65, 0.22],
]
let analysisOpen = false
for (const [fx, fy] of fractions) {
  const canvasPoint = await evaluate(`(() => {
    const canvas = document.querySelector('.cesium-widget canvas') ?? document.querySelector('section canvas')
    const rect = canvas.getBoundingClientRect()
    return { x: rect.left + rect.width * ${fx}, y: rect.top + rect.height * ${fy} }
  })()`)
  await clickAt(Math.round(canvasPoint.x), Math.round(canvasPoint.y))
  await sleep(2500)
  analysisOpen = await evaluate(`document.body.innerText.includes('Anomaly Analysis')`)
  if (analysisOpen) break
}
step('globe cell click opens 3D analysis', analysisOpen)
await shot('qa-flow-3d')

const hasBubbleRow = await evaluate(`document.body.innerText.includes('CH₄ (observed)')`)
step('3D side panel shows measurement rows', hasBubbleRow)

// Toggle the volume off and on.
await clickElement(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Volume')`)
await sleep(800)
await clickElement(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Volume')`)
await sleep(800)

// Close via the header close button.
await clickElement(`document.querySelector('button[aria-label="Close anomaly analysis"]')`)
await sleep(1500)
const closed = await evaluate(`!document.body.innerText.includes('Anomaly Analysis')`)
step('closing 3D returns to the globe', closed)
await shot('qa-flow-back-to-globe')

console.log('problems', problems.length)
for (const problem of problems.slice(0, 20)) console.log('-', problem)
ws.close()
process.exit(0)
