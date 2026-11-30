// Screenshot helper for the QA Chrome (CDP on 9223): node qa-shot.mjs <url> <out.png> [waitMs] [js-before] [js-after-wait-ms] [js-after]
const [,, url, out, waitMs = '12000', jsBefore = '', afterWait = '0', jsAfter = ''] = process.argv
const BASE = 'http://127.0.0.1:9223'
const t = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 1; const pend = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result ?? m.error); pend.delete(m.id) } }
const send = (method, params = {}) => new Promise((res) => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url })
await sleep(Number(waitMs))
if (jsBefore) console.log('before:', JSON.stringify(await ev(jsBefore)))
await sleep(Number(afterWait))
if (jsAfter) console.log('after:', JSON.stringify(await ev(jsAfter)))
const shot = await send('Page.captureScreenshot', { format: 'png' })
const { writeFileSync } = await import('node:fs')
writeFileSync(out, Buffer.from(shot.data, 'base64'))
console.log('saved', out)
await fetch(`${BASE}/json/close/${t.id}`)
process.exit(0)
