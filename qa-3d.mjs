import { writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = () => reject(new Error('ws error'))
})

let nextId = 1
const pending = new Map()
const problems = []
const net = { terrain: [], buildings: [], photoreal: [], ionFails: [], raster: {} }
const RASTER_HOSTS = { street: 'tile.openstreetmap.org', topo: 'tile.opentopomap.org', dark: 'dark_all', light: 'light_all', night: 'gibs.earthdata.nasa.gov', hybridLabels: 'World_Boundaries_and_Places' }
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
    if (url.includes('assets.ion.cesium.com') || url.includes('assets.cesium.com')) {
      if (status >= 400) net.ionFails.push(status + ' ' + url.split('?')[0].slice(0, 120))
      if (url.includes('/1/') || url.includes('layer.json')) net.terrain.push(status)
      if (url.includes('96188')) net.buildings.push(status)
      if (url.includes('2275207')) net.photoreal.push(status)
    }
    if (url.includes('tile.googleapis.com')) net.photoreal.push(status)
    for (const [key, host] of Object.entries(RASTER_HOSTS)) if (url.includes(host)) (net.raster[key] ??= []).push(status)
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

async function clickAria(label) {
  const point = await evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`)
  if (!point) throw new Error(`Control not found: ${label}`)
  await clickAt(point.x, point.y)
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

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function menuOpen() {
  return evaluate(`(() => {
    const head = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Map style');
    return Boolean(head?.getAttribute('aria-expanded') === 'true');
  })()`)
}

async function openMenu() {
  if (!(await menuOpen())) await clickAria('Map style')
  await sleep(300)
}

async function ensureAdvancedOpen() {
  const row = await evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('View controls'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const lastSpan = el.querySelector('span:last-child');
    return { open: Boolean(lastSpan && lastSpan.textContent.trim() === '−'), x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`)
  if (!row) throw new Error('View controls row not found')
  if (!row.open) await clickAt(row.x, row.y)
  await sleep(300)
}

async function pickMode(label) {
  await openMenu()
  await clickButtonText(label)
  await sleep(600)
  const started = Date.now()
  for (let i = 0; i < 120; i += 1) {
    const busy = await evaluate(`(() => {
      const head = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Map style');
      return Boolean(head && /Loading/.test(head.textContent));
    })()`)
    if (!busy) break
    await sleep(500)
  }
  log(`mode switch to ${label} settled in ${Math.round((Date.now() - started) / 1000)}s`)
  await sleep(1500)
}

async function flyTo(lon, lat, height, pitchDeg = -35, duration = 1.0) {
  await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    const C = window.__gaspCesium;
    viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(${lon}, ${lat}, ${height}),
      orientation: { heading: 0, pitch: C.Math.toRadians(${pitchDeg}), roll: 0 },
      duration: ${duration},
    });
    return true;
  })()`)
}


// ===== qa-3d: Prompt 3 realism / 3D verification on real assets =====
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

const cam = () => evaluate(`(() => {
  const c = window.__gaspViewer.camera.positionCartographic;
  return { lon: +(c.longitude * 180 / Math.PI).toFixed(3), lat: +(c.latitude * 180 / Math.PI).toFixed(3), h: Math.round(c.height) };
})()`)
const settle = async (ms) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    await evaluate('(() => { window.__gaspViewer.scene.render(); return true })()')
    await sleep(250)
  }
}
const view = async (lon, lat, h, pitch, heading = 0, ms = 14000) => {
  await evaluate(`(() => {
    const v = window.__gaspViewer, C = window.__gaspCesium;
    v.camera.setView({ destination: C.Cartesian3.fromDegrees(${lon}, ${lat}, ${h}),
      orientation: { heading: C.Math.toRadians(${heading}), pitch: C.Math.toRadians(${pitch}), roll: 0 } });
    return true })()`)
  await settle(ms)
}
const tilesetInfo = () => evaluate(`(() => {
  const v = window.__gaspViewer; const out = [];
  for (let i = 0; i < v.scene.primitives.length; i += 1) {
    const p = v.scene.primitives.get(i);
    if (!(p && p.constructor && p.constructor.name === 'Cesium3DTileset')) continue;
    const sel = p._selectedTiles || [];
    let minErr = Infinity; for (const t of sel) if (t.hasRenderableContent !== false && t.geometricError < minErr) minErr = t.geometricError;
    out.push({ ready: p.statistics.numberOfTilesWithContentReady, selected: sel.length, minGeometricError: minErr === Infinity ? null : +minErr.toFixed(2),
      geomMB: +(p.statistics.geometryByteLength / 1e6).toFixed(1), texMB: +(p.statistics.texturesByteLength / 1e6).toFixed(1) });
  }
  return out;
})()`)

// 1. Initial global Earth
const g = await cam()
check('Initial view is the whole Earth', g.h > 12_000_000, JSON.stringify(g))
const atmo = await evaluate(`(() => { const s = window.__gaspViewer.scene; return { sky: !!(s.skyAtmosphere && s.skyAtmosphere.show), ground: s.globe.showGroundAtmosphere, fog: s.fog.enabled } })()`)
check('Sky + ground atmosphere and fog on', atmo.sky && atmo.ground && atmo.fog, JSON.stringify(atmo))
await shot('qa-3d-01-global')

// 2. Real mouse-wheel zoom (user input, not flyTo) can reach city scale
await view(72.8777, 19.076, 60000, -90, 0, 6000)
for (let i = 0; i < 40; i += 1) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: -600 })
  await sleep(120)
}
await settle(3000)
const wheel = await cam()
check('Mouse-wheel zoom reaches street scale (<3 km)', wheel.h < 3000, JSON.stringify(wheel))

// 3. Terrain 3D: real elevation at known peaks, shading on
await pickMode('Terrain 3D')
await sleep(3000)
const peaks = await evaluate(`(async () => {
  const v = window.__gaspViewer, C = window.__gaspCesium;
  const pts = [['Everest', 86.9250, 27.9881, 8849], ['Kangchenjunga', 88.1475, 27.7025, 8586], ['Nanda Devi', 79.9707, 30.3755, 7816], ['Delhi (plains)', 77.2090, 28.6139, 216]];
  const carts = pts.map((p) => C.Cartographic.fromDegrees(p[1], p[2]));
  await C.sampleTerrainMostDetailed(v.terrainProvider, carts);
  return pts.map((p, i) => ({ name: p[0], sampled: Math.round(carts[i].height), reference: p[3], err: Math.round(carts[i].height - p[3]) }));
})()`)
console.log('peaks:', JSON.stringify(peaks))
for (const p of peaks) check(`Terrain elevation ${p.name}`, Math.abs(p.err) < Math.max(150, p.reference * 0.03), `${p.sampled} m vs ${p.reference} m`)
const shading = await evaluate(`(() => { const s = window.__gaspViewer.scene; return { lighting: s.globe.enableLighting, light: s.light.constructor.name, exaggeration: s.verticalExaggeration, terrain: window.__gaspViewer.terrainProvider.constructor.name } })()`)
check('Terrain relief shading on, true 1.0x elevation', shading.lighting && shading.light === 'DirectionalLight' && shading.exaggeration === 1, JSON.stringify(shading))
await view(86.80, 27.70, 9000, -12, 20, 22000)
await shot('qa-3d-02-terrain-everest')
await view(79.20, 30.20, 7000, -14, 60, 22000)
await shot('qa-3d-03-terrain-garhwal')

// 4. OSM 3D buildings in Indian cities
await pickMode('3D Buildings')
await sleep(3000)
for (const [name, lon, lat, file] of [['Mumbai', 72.8258, 18.9220, 'qa-3d-04-buildings-mumbai'], ['Delhi', 77.2167, 28.6315, 'qa-3d-05-buildings-delhi']]) {
  await view(lon, lat - 0.012, 1200, -28, 0, 18000)
  const info = await tilesetInfo()
  check(`OSM buildings stream in ${name}`, info.length === 1 && info[0].ready > 0, JSON.stringify(info))
  await shot(file)
}

// 5. Photorealistic 3D Tiles: coverage measured by achievable detail, not asset access
await pickMode('Photoreal 3D')
await sleep(3000)
const coverage = []
for (const [name, lon, lat, file] of [
  ['Melbourne (control)', 144.9631, -37.8180, 'qa-3d-06-photoreal-melbourne'],
  ['Mumbai', 72.8258, 18.9220, 'qa-3d-07-photoreal-mumbai'],
  ['Delhi', 77.2167, 28.6315, 'qa-3d-08-photoreal-delhi'],
  ['Bengaluru', 77.5946, 12.9716, 'qa-3d-09-photoreal-bengaluru'],
  ['Ahmedabad', 72.5714, 23.0225, 'qa-3d-10-photoreal-ahmedabad'],
  ['Kolkata', 88.3639, 22.5726, 'qa-3d-11-photoreal-kolkata'],
]) {
  await view(lon, lat - 0.008, 700, -25, 0, 25000)
  const info = (await tilesetInfo())[0] ?? null
  coverage.push({ name, ...info })
  await shot(file)
}
console.log('photoreal coverage:', JSON.stringify(coverage))
check('Photoreal tileset streams in the control city', coverage[0].ready > 0, JSON.stringify(coverage[0]))

// 6. Recovery from a failed Cesium ion asset: imagery stays, concise note shown
await pickMode('Satellite')
await sleep(2000)
// Satellite now starts with World Terrain + OSM Buildings already loaded; switch both
// off so the blocked request below is a genuine new terrain load that must fail.
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Buildings')
await sleep(1500)
await clickButtonText('Terrain')
await sleep(2500)
if (await menuOpen()) await clickAria('Map style')
await sleep(300)
await send('Network.setBlockedURLs', { urls: ['*api.cesium.com*', '*assets.ion.cesium.com*', '*assets.cesium.com*'] })
await pickMode('Terrain 3D')
await sleep(6000)
const rec = await evaluate(`(() => {
  const v = window.__gaspViewer;
  return { terrain: v.terrainProvider.constructor.name, layers: v.imageryLayers.length,
    imagery: v.imageryLayers.get(0)?.imageryProvider?.constructor?.name,
    note: (document.body.innerText.match(/(Terrain|Provider) unavailable[^\\n]{0,80}/) || [null])[0] };
})()`)
check('Failed terrain asset falls back to flat globe', rec.terrain === 'EllipsoidTerrainProvider', JSON.stringify(rec))
check('Imagery retained after asset failure', rec.layers >= 1 && rec.imagery === 'ArcGisMapServerImageryProvider', JSON.stringify(rec))
check('Concise failure note shown', Boolean(rec.note), JSON.stringify(rec.note))
await shot('qa-3d-12-recovery')
await send('Network.setBlockedURLs', { urls: [] })
await pickMode('Satellite')

const ignorable = (p) => /api\\.cesium\\.com|assets\\.(ion\\.)?cesium\\.com|ERR_BLOCKED_BY_CLIENT|net::ERR_FAILED/i.test(p)
const real = problems.filter((p) => !ignorable(p))
console.log('\nConsole problems (excluding the deliberately blocked ion requests):', real.length)
for (const p of real.slice(0, 10)) console.log(' -', p.slice(0, 240))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed, ${real.length} console problems`)
ws.close()
try { await fetch(`${BASE}/json/close/${target.id}`) } catch {}
process.exit(failed.length || real.length ? 1 : 0)
