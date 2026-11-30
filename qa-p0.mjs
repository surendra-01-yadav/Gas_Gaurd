// P0 globe reliability checks: 2D/3D with 3D Tiles (OSM buildings, Photoreal), render-loop health,
// camera preservation and console errors, on the Live globe (LiveEarth) and the Explore globe (CesiumGlobe).
// Uses the shared headless Chrome on :9223 like the other qa-*.mjs scripts.
import { mkdirSync, writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
const OUT = 'D:/gas_gaurd_qoder/qa-overnight'
mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) })
let nextId = 1
const pending = new Map()
const problems = []
ws.onmessage = (event) => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') problems.push(`EXCEPTION: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`)
}
function send(method, params = {}) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 120000)
    pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed')
  return r.result.value
}
async function waitFor(expr, ms = 60000) {
  const end = Date.now() + ms
  while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(400) }
  return null
}
async function shot(name) {
  try { const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85, optimizeForSpeed: true }); writeFileSync(`${OUT}/${name}.jpg`, Buffer.from(data, 'base64')) } catch { /* optional */ }
}
const results = []
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }

// helpers parameterised by the viewer accessor of each page
const health = (V) => `(async () => { const v = ${V}; const f0 = v.scene.frameState.frameNumber; await new Promise(r => setTimeout(r, 2500));
  const tiles = []; for (let i = 0; i < v.scene.primitives.length; i += 1) { const p = v.scene.primitives.get(i); if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tiles.push(p.show) }
  return { frames: v.scene.frameState.frameNumber - f0, renderLoop: v.useDefaultRenderLoop, mode: v.scene.mode, globe: v.scene.globe.show, tilesShown: tiles } })()`
const centre = (V) => `(() => { const v = ${V}; const C = v.camera.pickEllipsoid({ x: v.canvas.clientWidth / 2, y: v.canvas.clientHeight / 2 }); if (!C) return null;
  const r = Math.hypot(C.x, C.y, C.z); return { lat: +(Math.asin(C.z / r) * 180 / Math.PI).toFixed(3), lon: +(Math.atan2(C.y, C.x) * 180 / Math.PI).toFixed(3) } })()`
const near = (a, b, d = 1.5) => Boolean(a && b && Math.abs(a.lat - b.lat) < d && Math.abs(a.lon - b.lon) < d)

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: 'http://127.0.0.1:5173', isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, deviceScaleFactor: 1, mobile: false })

// ---------------- Live globe ----------------
const L = 'window.__gasguardLive.viewer()'
const list = await evaluate(`fetch('${APP}/api/live/investigations?limit=60').then(r => r.json())`).catch(() => null)
await send('Page.navigate', { url: `${APP}/live` })
await waitFor('Boolean(window.__gasguardLive?.viewer())', 60000)
const withF = (await evaluate(`fetch('/api/live/investigations?limit=60').then(r => r.json())`)).investigations.find((i) => i.status === 'ENHANCEMENT_DETECTED')
check('Live: an investigation with findings exists', Boolean(withF), withF?.id ?? (list ? 'none' : 'api error'))
await send('Page.navigate', { url: `${APP}/live?id=${withF.id}` })
await waitFor('window.__gasguardLive?.state().plumeActive', 90000)
await waitFor(`${L}.camera.positionCartographic.height < 20000`, 30000)
await waitFor(`(() => { const v = ${L}; for (let i = 0; i < v.scene.primitives.length; i += 1) { const p = v.scene.primitives.get(i); if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') return true } return false })()`, 30000)
await evaluate(`document.querySelector('[data-camera=aoi]').click()`)
await sleep(5000)
const h0 = await evaluate(health(L))
check('Live 3D: rendering, OSM buildings tileset visible', h0.frames > 0 && h0.renderLoop && h0.tilesShown.includes(true), JSON.stringify(h0))
for (let round = 1; round <= 2; round += 1) {
  const c0 = await evaluate(centre(L))
  await evaluate(`document.querySelector('[data-testid=toggle-2d]').click()`)
  await evaluate(`document.querySelector('[data-testid=toggle-2d]').click()`) // rapid second click must be ignored during the morph
  await waitFor(`${L}.scene.mode === 2`, 20000)
  const h2 = await evaluate(health(L))
  check(`Live 2D (round ${round}): renders, 3D Tiles hidden, globe visible`, h2.mode === 2 && h2.frames > 0 && h2.renderLoop && !h2.tilesShown.includes(true) && h2.globe, JSON.stringify(h2))
  if (round === 1) await shot('qa-p0-live-2d')
  await evaluate(`document.querySelector('[data-testid=toggle-2d]').click()`)
  await waitFor(`${L}.scene.mode === 3`, 20000)
  await sleep(1500)
  const h3 = await evaluate(health(L))
  const c1 = await evaluate(centre(L))
  check(`Live back to 3D (round ${round}): renders, buildings restored, area kept`, h3.mode === 3 && h3.frames > 0 && h3.renderLoop && h3.tilesShown.includes(true) && near(c0, c1), JSON.stringify({ ...h3, c0, c1 }))
}
// Photoreal + 2D (Photoreal hides the globe in 3D; 2D must show the globe instead of a black map)
const photorealEnabled = await evaluate(`!document.querySelector('[data-mode=photoreal]').disabled`)
if (photorealEnabled) {
  await evaluate(`document.querySelector('[data-mode=photoreal]').click()`)
  await sleep(9000)
  await evaluate(`document.querySelector('[data-testid=toggle-2d]').click()`)
  await waitFor(`${L}.scene.mode === 2`, 20000)
  const hp = await evaluate(health(L))
  check('Live Photoreal → 2D: globe visible, tiles hidden, rendering', hp.globe && !hp.tilesShown.includes(true) && hp.frames > 0 && hp.renderLoop, JSON.stringify(hp))
  await evaluate(`document.querySelector('[data-testid=toggle-2d]').click()`)
  await waitFor(`${L}.scene.mode === 3`, 20000)
  await sleep(1500)
  const hp3 = await evaluate(health(L))
  check('Live 2D → 3D in Photoreal: tiles back, rendering', hp3.tilesShown.includes(true) && hp3.frames > 0 && hp3.renderLoop, JSON.stringify(hp3))
  await evaluate(`document.querySelector('[data-mode=satellite]').click()`)
  await sleep(2500)
} else check('Live Photoreal available (ion token)', false, 'button disabled')
const note = await evaluate(`[...document.querySelectorAll('[data-testid=live-earth] ~ div')].map(d => d.innerText).find(t => /Rendering (error|stopped)/.test(t)) ?? null`)
check('Live: no render-error recovery was needed', note === null, String(note))

// ---------------- Explore globe ----------------
const E = 'window.__gaspViewer'
await send('Page.navigate', { url: `${APP}/` })
await waitFor(`Boolean(${E})`, 60000)
await sleep(3000)
const clickText = (t) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(n => n.textContent.trim() === ${JSON.stringify(t)}); if (!b) return false; b.click(); return true })()`)
const menuOpen = () => evaluate(`[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Map style')?.getAttribute('aria-expanded') === 'true'`)
if (!(await menuOpen())) await evaluate(`[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Map style').click()`)
await sleep(500)
await evaluate(`(() => { const el = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('View controls')); const last = el?.querySelector('span:last-child'); if (el && last && last.textContent.trim() !== '−') el.click(); return true })()`)
await sleep(500)
await evaluate(`(() => { const v = ${E}; const C = window.__gaspCesium; v.camera.flyTo({ destination: C.Cartesian3.fromDegrees(77.209, 28.6139, 2500), orientation: { heading: 0, pitch: C.Math.toRadians(-35), roll: 0 }, duration: 0.5 }); return true })()`)
await sleep(2000)
const buildingsOn = await evaluate(`[...document.querySelectorAll('button')].find(n => n.textContent.trim() === 'Buildings')?.getAttribute('aria-pressed')`)
if (buildingsOn !== 'true') await clickText('Buildings')
await waitFor(`(() => { const v = ${E}; for (let i = 0; i < v.scene.primitives.length; i += 1) { const p = v.scene.primitives.get(i); if (p && p.constructor && p.constructor.name === 'Cesium3DTileset' && p.show) return true } return false })()`, 40000)
await sleep(6000)
const e0 = await evaluate(health(E))
check('Explore 3D (Delhi): rendering with OSM buildings', e0.frames > 0 && e0.renderLoop && e0.tilesShown.includes(true), JSON.stringify(e0))
const ec0 = await evaluate(centre(E))
await clickText('2D view')
await waitFor(`${E}.scene.mode === 2`, 20000)
const e2 = await evaluate(health(E))
check('Explore 2D with buildings on: renders, 3D Tiles hidden', e2.mode === 2 && e2.frames > 0 && e2.renderLoop && !e2.tilesShown.includes(true), JSON.stringify(e2))
await shot('qa-p0-explore-2d')
await clickText('2D view')
await waitFor(`${E}.scene.mode === 3`, 20000)
await sleep(2000)
const e3 = await evaluate(health(E))
const ec1 = await evaluate(centre(E))
check('Explore back to 3D: renders, buildings restored, area kept', e3.mode === 3 && e3.frames > 0 && e3.renderLoop && e3.tilesShown.includes(true) && near(ec0, ec1), JSON.stringify({ ...e3, ec0, ec1 }))

check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
