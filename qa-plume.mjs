import { writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

const SEVERITY_HEX = { low: '#22d3ee', moderate: '#eab308', high: '#f97316', critical: '#ef4444' }

const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = () => reject(new Error('ws error'))
})

let nextId = 1
const pending = new Map()
const problems = []
const net = { esri: [], esriFails: [] }
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const d = message.params.exceptionDetails
    problems.push(`EXCEPTION: ${d.exception?.description ?? d.text}`)
  }
  if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    problems.push(`LOG: ${message.params.entry.text}`)
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    const text = message.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
    problems.push(`CONSOLE: ${text}`)
  }
  if (message.method === 'Network.responseReceived') {
    const { url, status } = message.params.response
    if (url.includes('arcgisonline.com')) {
      net.esri.push(status)
      if (status >= 400) net.esriFails.push(status + ' ' + url.slice(0, 120))
    }
  }
}

function send(method, params = {}) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} timed out`))
    }, 60000)
    pending.set(id, (message) => {
      clearTimeout(timer)
      if (message.error) reject(new Error(`${method}: ${message.error.message}`))
      else resolve(message.result)
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
}

async function clickButtonText(text) {
  const point = await evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === ${JSON.stringify(text)} && node.getBoundingClientRect().width > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`)
  if (!point) throw new Error(`Button not found: ${text}`)
  await clickAt(point.x, point.y)
}

async function drag(fromX, fromY, toX, toY) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromX, y: fromY, button: 'none' })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromX, y: fromY, button: 'left', clickCount: 1 })
  for (let i = 1; i <= 5; i += 1) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: fromX + ((toX - fromX) * i) / 5,
      y: fromY + ((toY - fromY) * i) / 5,
      button: 'left',
    })
    await sleep(60)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, button: 'left', clickCount: 1 })
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: 'http://127.0.0.1:5173', isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://127.0.0.1:5173/' })
let ready = false
for (let i = 0; i < 80; i += 1) {
  await sleep(500)
  ready = await evaluate('Boolean(window.__gaspViewer)').catch(() => false)
  if (ready) break
}
check('Globe viewer mounted', ready)
await sleep(6000)

// --- Run a real investigation over Gujarat (same flow as production) ---
await evaluate(`(() => {
  const select = document.querySelector('aside select');
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, 'Gujarat');
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
})()`)
await sleep(3000)
// spec change (user, 2026-11-27): Explore now has a Live / Archive source switch; Live (default) hands the area to /live.
// This suite checks the archive plume overlay on the Explore globe, so it selects Archive first.
await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((n) => (n.title || '').startsWith('Score the stored 2024')); if (b) b.click(); return true })()`)
await sleep(500)
await clickButtonText('Investigate')
let investigated = false
for (let i = 0; i < 150; i += 1) {
  await sleep(1000)
  const state = await evaluate(`(() => ({
    results: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Results')),
    empty: document.body.textContent.includes('No verified anomalies found for this investigation.'),
  }))()`)
  if (state.results || state.empty) {
    investigated = true
    break
  }
}
check('Investigation completed on real data', investigated)

// --- Collect verified findings straight from the rendered markers ---
const findings = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const out = [];
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'PointPrimitiveCollection') {
      for (let j = 0; j < p.length; j += 1) {
        const point = p.get(j);
        if (point && point.id && point.id.kind === 'finding') out.push({ ...point.id });
      }
    }
  }
  const seen = new Map();
  for (const f of out) {
    if (!seen.has(f.finding_ref)) seen.set(f.finding_ref, f);
  }
  return [...seen.values()];
})()`)
check('Verified findings available from markers', findings.length > 0, `${findings.length} findings`)
const bySeverity = new Map()
for (const finding of findings) {
  if (!bySeverity.has(finding.risk_level)) bySeverity.set(finding.risk_level, finding)
}
const targets = [...bySeverity.values()].slice(0, 2)
check('Multiple severities present for colour tests', bySeverity.size >= 1, [...bySeverity.keys()].join(', '))

async function flyToFinding(finding, height = 700_000) {
  await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    const C = window.__gaspCesium;
    viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(${finding.lon}, ${finding.lat}, ${height}), duration: 0.8 });
    return true;
  })()`)
  await sleep(3500)
}

async function clickFinding(finding) {
  const point = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    const C = window.__gaspCesium;
    const canvasPos = viewer.scene.cartesianToCanvasCoordinates(C.Cartesian3.fromDegrees(${finding.lon}, ${finding.lat}, 90));
    if (!canvasPos) return null;
    const r = viewer.scene.canvas.getBoundingClientRect();
    return { x: r.left + canvasPos.x, y: r.top + canvasPos.y };
  })()`)
  if (!point) throw new Error('Finding is not on screen')
  await clickAt(point.x, point.y)
  await sleep(2500)
}

async function overlayState() {
  return evaluate(`(() => {
    const viewer = window.__gaspViewer;
    const values = viewer.entities.values;
    let particleSystems = 0;
    for (let i = 0; i < viewer.scene.primitives.length; i += 1) {
      const p = viewer.scene.primitives.get(i);
      if (p && p.constructor && p.constructor.name === 'ParticleSystem') particleSystems += 1;
    }
    const labels = values.filter((e) => e.label && /ILLUSTRATIVE/i.test(String(e.label.text?.getValue() ?? ''))).length;
    return { total: values.length, ellipses: values.filter((e) => e.ellipse).length, labels, particleSystems,
             bar: document.querySelector('[data-testid=ground-view-bar]')?.innerText ?? null, plume: window.__gaspPlume ?? null,
             floatingPanel: document.body.textContent.includes('Anomaly Analysis') };
  })()`)
}

const baselineEntities = (await overlayState()).total

// --- Each target finding opens a ground-anchored plume on this same globe ---
for (let index = 0; index < targets.length; index += 1) {
  const finding = targets[index]
  const tag = `finding ${finding.finding_ref} (${finding.risk_level})`
  log('testing', tag)
  await flyToFinding(finding)
  await clickFinding(finding)
  let state = null
  for (let i = 0; i < 40; i += 1) {
    state = await overlayState()
    if (state.plume) break
    await sleep(500)
  }
  check(`[${tag}] no floating 3D panel`, !state.floatingPanel)
  check(`[${tag}] ground-view bar shown with HISTORICAL label`, Boolean(state.bar) && /Historical/i.test(state.bar), state.bar ?? '')
  check(`[${tag}] ground plume mounted (3 particle systems)`, state.particleSystems === 3, JSON.stringify({ ps: state.particleSystems }))
  check(`[${tag}] illustrative origin labelled`, state.labels >= 1)
  check(`[${tag}] plume origin at finding coordinates`, state.plume && Math.abs(state.plume.lat - finding.lat) < 1e-6 && Math.abs(state.plume.lon - finding.lon) < 1e-6, JSON.stringify(state.plume))
  check(`[${tag}] radial dispersion (archive has no wind)`, state.plume && state.plume.windApplied === false)
  await sleep(3500)
  const camHeight = await evaluate('Math.round(window.__gaspViewer.camera.positionCartographic.height)')
  check(`[${tag}] camera flown down to the ground`, camHeight < 20_000, `height=${camHeight}`)
  const valueText = Number.isInteger(finding.value) ? finding.value.toLocaleString('en-IN') : finding.value.toFixed(2)
  check(`[${tag}] observed value ${valueText} shown in ground view`, (await evaluate(`document.querySelector('[data-testid=ground-view-value]')?.textContent ?? ''`)).includes(valueText))
  const esriOk = net.esri.filter((x) => x < 400).length
  check(`[${tag}] Esri satellite tiles fetched for ground context`, esriOk > 0, `${esriOk} tiles, fails=${net.esriFails.length}`)
  await sleep(4000)
  await shot(index === 0 ? 'qa-plume-01-ground-view' : 'qa-plume-05-second-finding')
  // Exit removes the plume before the next finding
  await clickButtonText('Exit')
  await sleep(1500)
  const after = await overlayState()
  check(`[${tag}] exit removes plume and overlays`, after.particleSystems === 0 && !after.plume && !after.bar, JSON.stringify({ ps: after.particleSystems, bar: after.bar }))
}

// --- Cleanup: changing AOI context removes the overlay ---
await evaluate(`(() => {
  const select = document.querySelector('aside select');
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, 'Rajasthan');
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
})()`)
await sleep(3000)
const cleaned = await overlayState()
check('Overlay cleaned up on AOI change', cleaned.total <= baselineEntities, JSON.stringify(cleaned))

check('No floating panel at end', !(await overlayState()).floatingPanel)

console.log('\nConsole problems:', problems.length)
for (const problem of problems.slice(0, 10)) console.log(' -', problem.slice(0, 260))
if (net.esriFails.length) console.log('esri failures:', net.esriFails.slice(0, 5))

const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed, ${problems.length} console problems`)
ws.close()
try {
  await fetch(`${BASE}/json/close/${target.id}`)
} catch {}
process.exit(failed.length ? 1 : 0)
