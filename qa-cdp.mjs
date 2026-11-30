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

const version = await waitFor(`${BASE}/json/version`)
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

function send(method, params = {}, sessionId) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, (message) => {
      if (message.error) reject(new Error(`${method}: ${message.error.message}`))
      else resolve(message.result)
    })
    ws.send(JSON.stringify({ id, method, params, sessionId }))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')

async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
}

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(`D:/gas_gaurd_qoder/${name}.png`, Buffer.from(data, 'base64'))
}

async function go(url, settle = 9000) {
  await send('Page.navigate', { url })
  await sleep(settle)
}

await viewport(1440, 900)
await go('http://localhost:5176/')
await shot('qa-cdp-globe-1440')

await viewport(1920, 1080)
await sleep(4000)
await shot('qa-cdp-globe-1920')

await viewport(900, 700)
await sleep(4000)
await shot('qa-cdp-globe-900')

await viewport(1440, 900)
await sleep(3000)
await shot('qa-cdp-globe-1440-restored')

await go('http://localhost:5176/analysis/INV-20261110-8CB905')
await shot('qa-cdp-result-1440')

await go('http://localhost:5176/investigate')
await shot('qa-cdp-investigate-1440')

await go('http://localhost:5176/reports')
await shot('qa-cdp-reports-1440')

await go('http://localhost:5176/analysis')
await shot('qa-cdp-analysis-1440')

const metrics = await send('Runtime.evaluate', {
  expression: 'JSON.stringify({w: innerWidth, h: innerHeight, scroll: document.documentElement.scrollHeight})',
  returnByValue: true,
})
console.log('metrics', metrics.result.value)
console.log('problems', problems.length)
for (const problem of problems.slice(0, 20)) console.log('-', problem)
ws.close()
process.exit(0)
