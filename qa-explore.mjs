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
log('viewer mounted:', ready)
check('Globe viewer mounted', ready)
await sleep(8000)
await evaluate('(() => { for (let i = 0; i < 20; i += 1) window.__gaspViewer.scene.render(); return true; })()')

const globalView = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  return {
    height: Math.round(viewer.camera.positionCartographic.height),
    lon: viewer.camera.positionCartographic.longitude * 180 / Math.PI,
  };
})()`)
check('Default view is global Earth', globalView.height > 12_000_000, JSON.stringify(globalView))

// Rotation in 3D before any changes.
const spinA = await evaluate('window.__gaspViewer.camera.positionCartographic.longitude')
const spinB = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  for (let i = 0; i < 60; i += 1) viewer.scene.render();
  return viewer.camera.positionCartographic.longitude;
})()`)
check('Idle rotation in 3D', Math.abs(spinB - spinA) > 1e-4, `Δlon=${(spinB - spinA).toExponential(2)}`)

// --- Realistic defaults: real terrain and real OSM buildings on from the start ---
await sleep(4000)
const defaults = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tilesets = 0;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tilesets += 1;
  }
  return { terrain: viewer.terrainProvider.constructor.name, tilesets, exaggeration: viewer.scene.verticalExaggeration };
})()`)
check('Default globe uses World Terrain (not a flat ellipsoid)', defaults.terrain === 'CesiumTerrainProvider', JSON.stringify(defaults))
check('Default globe streams OSM Buildings', defaults.tilesets === 1, JSON.stringify(defaults))
check('Default terrain is not exaggerated', defaults.exaggeration === 1, String(defaults.exaggeration))
// Return to the flat, building-free baseline the remaining toggle checks start from.
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Buildings')
await sleep(1500)
await clickButtonText('Terrain')
await sleep(2500)
const baseline = await evaluate(`(() => ({ terrain: window.__gaspViewer.terrainProvider.constructor.name }))()`)
check('Terrain and buildings can both be switched off', baseline.terrain === 'EllipsoidTerrainProvider', JSON.stringify(baseline))
if (await menuOpen()) await clickAria('Map style')
await sleep(300)

// --- Photoreal 3D mode ---
await openMenu()
const photorealEnabled = await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find((n) => n.textContent.trim() === 'Photoreal 3D');
  return Boolean(b) && !b.disabled;
})()`)
check('Photoreal 3D mode enabled in menu', photorealEnabled)
await clickAria('Map style')
await sleep(300)
await pickMode('Photoreal 3D')
const photoreal = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = null;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = p;
  }
  return {
    present: Boolean(tileset),
    terrain: viewer.terrainProvider.constructor.name,
    imagery: viewer.imageryLayers.get(0)?.imageryProvider?.constructor?.name ?? null,
    error: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent.trim())[0] ?? null,
  };
})()`)
check('Photoreal tileset added', photoreal.present, JSON.stringify(photoreal))
check('Photoreal uses flat ellipsoid beneath mesh', photoreal.terrain === 'EllipsoidTerrainProvider', photoreal.terrain)

await flyTo(144.9632, -37.8136, 700, -30, 1.2)
await sleep(12000)
let photoTiles = null
for (let i = 0; i < 90; i += 1) {
  photoTiles = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    let tileset = null;
    const primitives = viewer.scene.primitives;
    for (let i2 = 0; i2 < primitives.length; i2 += 1) {
      const p = primitives.get(i2);
      if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = p;
    }
    viewer.scene.render();
    return {
      withContent: tileset?.statistics?.numberOfTilesWithContentReady ?? 0,
      visibleTiles: tileset?.statistics?.visibleTiles ?? 0,
      lon: viewer.camera.positionCartographic.longitude * 180 / Math.PI,
      height: Math.round(viewer.camera.positionCartographic.height),
    };
  })()`)
  if (photoTiles.withContent > 4) break
  await sleep(1000)
}
check('Photoreal mesh streams city content', photoTiles.withContent > 0, JSON.stringify(photoTiles))
await evaluate('(() => { for (let i = 0; i < 30; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await sleep(3000)
await evaluate('(() => { for (let i = 0; i < 10; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await shot('qa-explore-01-photoreal')

// --- Exit photoreal: tileset cleaned ---
await pickMode('Satellite')
const revert = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = false;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = true;
  }
  return { tileset, imagery: viewer.imageryLayers.get(0)?.imageryProvider?.constructor?.name ?? null };
})()`)
check('Photoreal tileset removed on Satellite', revert.tileset === false, JSON.stringify(revert))

// --- Terrain visibility toggle over Satellite ---
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Terrain')
await sleep(4000)
const terrainToggle = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  return {
    provider: viewer.terrainProvider.constructor.name,
    exaggeration: viewer.scene.verticalExaggeration,
    label: [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Terrain')?.getAttribute('aria-pressed'),
  };
})()`)
check('Terrain toggle drapes World Terrain over Satellite', terrainToggle.provider === 'CesiumTerrainProvider', JSON.stringify(terrainToggle))
check('Terrain toggle keeps 1x exaggeration', terrainToggle.exaggeration === 1, String(terrainToggle.exaggeration))

await flyTo(86.925, 27.9881, 130000, -45, 1.0)
await sleep(10000)
let terrainTiles = null
for (let i = 0; i < 40; i += 1) {
  terrainTiles = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    const C = window.__gaspCesium;
    const sample = viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(86.925, 27.9881));
    viewer.scene.render();
    return { everestHeight: sample === undefined ? null : Math.round(sample) };
  })()`)
  if (Number(terrainTiles.everestHeight) > 1500) break
  await sleep(500)
}
check('Toggled terrain loads real elevation', Number(terrainTiles.everestHeight) > 1500, JSON.stringify(terrainTiles))
await evaluate('(() => { for (let i = 0; i < 25; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await shot('qa-explore-02-terrain-toggle')

// --- Buildings visibility toggle (keeps World Terrain beneath, which they are aligned to) ---
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Buildings')
await sleep(5000)
const bldToggle = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = null;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = p;
  }
  return {
    present: Boolean(tileset),
    terrain: viewer.terrainProvider.constructor.name,
    terrainToggle: [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Terrain')?.disabled,
  };
})()`)
check('Buildings toggle adds OSM tileset over Satellite', bldToggle.present, JSON.stringify(bldToggle))
check('Buildings keep World Terrain beneath (terrain toggle locked on)', bldToggle.terrain === 'CesiumTerrainProvider' && bldToggle.terrainToggle === true, JSON.stringify(bldToggle))

await flyTo(72.58, 23.025, 900, -30, 1.2)
await sleep(12000)
let bldTiles = null
for (let i = 0; i < 60; i += 1) {
  bldTiles = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    let tileset = null;
    const primitives = viewer.scene.primitives;
    for (let i2 = 0; i2 < primitives.length; i2 += 1) {
      const p = primitives.get(i2);
      if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = p;
    }
    viewer.scene.render();
    return { withContent: tileset?.statistics?.numberOfTilesWithContentReady ?? 0 };
  })()`)
  if (bldTiles.withContent > 0) break
  await sleep(500)
}
check('Toggled buildings stream content', bldTiles.withContent > 0, JSON.stringify(bldTiles))
// Cheap seating probe: depth-buffer positions (pickPosition) against the terrain
// height at the same spot (globe.getHeight, CPU). Surfaces >2 m above terrain are
// building surfaces; with buildings on a flat ellipsoid they would sit ~ground
// height too high (e.g. +160 m in Delhi) or be missing below the terrain.
const seat = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const C = window.__gaspCesium;
  viewer.scene.render();
  const w = viewer.scene.canvas.clientWidth, h = viewer.scene.canvas.clientHeight;
  const above = [];
  let groundHits = 0;
  for (let gx = 0.1; gx <= 0.91; gx += 0.1) for (let gy = 0.45; gy <= 0.96; gy += 0.1) {
    const pos = viewer.scene.pickPosition(new C.Cartesian2(w * gx, h * gy));
    if (!pos) continue;
    const carto = C.Cartographic.fromCartesian(pos);
    const terrain = viewer.scene.globe.getHeight(carto);
    if (terrain === undefined) continue;
    const delta = carto.height - terrain;
    if (Math.abs(delta) <= 2) groundHits += 1;
    else above.push(Math.round(delta));
  }
  above.sort((a, b) => a - b);
  return { groundHits, buildingHits: above.length, minAbove: above[0] ?? null, medianAbove: above.length ? above[Math.floor(above.length / 2)] : null };
})()`)
check('Buildings sit on the terrain (no floating or sinking)', seat.groundHits > 0 && seat.buildingHits > 0 && seat.minAbove > 0 && seat.medianAbove < 120, JSON.stringify(seat))

// --- Turn buildings off again ---
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Buildings')
await sleep(3000)
const bldOff = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = false;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = true;
  }
  return { tileset, terrain: viewer.terrainProvider.constructor.name };
})()`)
check('Buildings toggle off removes tileset', bldOff.tileset === false, JSON.stringify(bldOff))

// --- 2D / 3D morph ---
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('2D view')
await sleep(3500)
const morph2d = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const C = window.__gaspCesium;
  const lonA = viewer.camera.positionCartographic.longitude;
  for (let i = 0; i < 60; i += 1) viewer.scene.render();
  const lonB = viewer.camera.positionCartographic.longitude;
  return {
    mode: viewer.scene.mode,
    scene2D: C.SceneMode.SCENE2D,
    delta: Math.abs(lonB - lonA),
    pressed: [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '2D view')?.getAttribute('aria-pressed'),
  };
})()`)
check('Morphs to 2D map', morph2d.mode === morph2d.scene2D, JSON.stringify({ mode: morph2d.mode, want: morph2d.scene2D }))
check('Rotation paused in 2D', morph2d.delta < 1e-6, `Δlon=${morph2d.delta.toExponential(2)}`)
await shot('qa-explore-03-2d')

const centreOf = () => evaluate(`(() => { const v = window.__gaspViewer; const C = v.camera.pickEllipsoid({ x: v.canvas.clientWidth / 2, y: v.canvas.clientHeight / 2 }); if (!C) return null; const r = Math.hypot(C.x, C.y, C.z); return { lat: Math.asin(C.z / r) * 180 / Math.PI, lon: Math.atan2(C.y, C.x) * 180 / Math.PI } })()`)
const centre2d = await centreOf()
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('2D view')
await sleep(3500)
const morph3d = await evaluate(`(() => { const viewer = window.__gaspViewer; const C = window.__gaspCesium; return { mode: viewer.scene.mode, scene3D: C.SceneMode.SCENE3D } })()`)
const centre3d = await centreOf()
check('Morphs back to 3D globe', morph3d.mode === morph3d.scene3D, JSON.stringify({ mode: morph3d.mode, want: morph3d.scene3D }))
// Since the 2D/3D fix the camera returns to the area in view instead of Cesium's default global view
// (global auto-rotation is covered after "Reset to global view" below).
check('3D view keeps the area shown in 2D (no camera reset)', Boolean(centre2d && centre3d && Math.abs(centre2d.lat - centre3d.lat) < 1.5 && Math.abs(centre2d.lon - centre3d.lon) < 1.5), JSON.stringify({ centre2d, centre3d }))

// --- Prompt 2: every raster map mode loads real tiles, no duplicate layers ---
const tilesetCount = () => evaluate(`(() => {
  const primitives = window.__gaspViewer.scene.primitives;
  let n = 0;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') n += 1;
  }
  return n;
})()`)
await flyTo(72.58, 23.025, 250000, -50, 1.0)
await sleep(3000)
for (const [label, key, layers] of [['Street', 'street', 1], ['Hybrid', 'hybridLabels', 2], ['Topographic', 'topo', 1], ['Dark', 'dark', 1], ['Light', 'light', 1], ['Night', 'night', 1]]) {
  await pickMode(label)
  await sleep(4000)
  const state = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    viewer.scene.render();
    const head = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Map style');
    return {
      layers: viewer.imageryLayers.length,
      provider: viewer.imageryLayers.get(0)?.imageryProvider?.constructor?.name,
      error: /unavailable/i.test(document.body.textContent),
      label: head?.textContent.trim().slice(0, 40),
    };
  })()`)
  const statuses = net.raster[key] ?? []
  const ok = statuses.filter((code) => code < 400).length
  const fail = statuses.filter((code) => code >= 400).length
  check(`${label} mode loads real tiles`, ok > 0 && fail === 0 && !state.error, JSON.stringify({ ok, fail, ...state }))
  check(`${label} mode has no duplicate imagery layers`, state.layers === layers, `layers=${state.layers} want=${layers}`)
}
await pickMode('Satellite')

// --- Prompt 2: buildings tileset is not duplicated by imagery-mode changes ---
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Buildings')
await sleep(5000)
await pickMode('Dark')
await pickMode('Light')
await pickMode('Satellite')
const tilesetsAfterSwitches = await tilesetCount()
check('Buildings stay a single tileset across mode changes', tilesetsAfterSwitches === 1, `tilesets=${tilesetsAfterSwitches}`)
await openMenu()
await ensureAdvancedOpen()
await clickButtonText('Buildings')
await sleep(2500)
check('Buildings off leaves no tileset after switches', (await tilesetCount()) === 0)
// Close the map-style menu: left open it sits over the camera control column.
if (await menuOpen()) await clickAria('Map style')
await sleep(300)

// --- Prompt 2: navigation scales (country, state city, coordinate) ---
async function searchFor(text) {
  await evaluate(`(() => {
    const input = document.querySelector('input[placeholder^="Search state"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
  await sleep(500)
  await evaluate(`(() => {
    const input = document.querySelector('input[placeholder^="Search state"]');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return true;
  })()`)
}
const camera = () => evaluate(`(() => {
  const c = window.__gaspViewer.camera.positionCartographic;
  return { lon: Number((c.longitude * 180 / Math.PI).toFixed(3)), lat: Number((c.latitude * 180 / Math.PI).toFixed(3)), h: Math.round(c.height) };
})()`)
await clickAria('Reset to global view')
await sleep(4000)
await searchFor('India')
await sleep(5000)
const indiaCam = await camera()
check('India search flies to the country', indiaCam.lon > 68 && indiaCam.lon < 98 && indiaCam.lat > 0 && indiaCam.lat < 38 && indiaCam.h > 1_500_000 && indiaCam.h < 12_000_000, JSON.stringify(indiaCam))

const citySet = await evaluate(`(() => {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  const stateSelect = document.querySelector('aside select');
  setter.call(stateSelect, 'Gujarat');
  stateSelect.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`)
await sleep(1500)
const cityName = await evaluate(`(() => {
  const label = [...document.querySelectorAll('span')].find((s) => s.textContent.trim() === 'City · zoom only');
  const select = label?.parentElement?.querySelector('select');
  if (!select) return null;
  const option = [...select.options].find((o) => o.value);
  if (!option) return null;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, option.value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return option.value;
})()`)
await sleep(5000)
const cityCam = await camera()
check('City selection zooms to city scale', Boolean(cityName) && cityCam.h < 80000, JSON.stringify({ city: cityName, ...cityCam }))

await searchFor('23.0225, 72.5714')
await sleep(5000)
const coordCam = await camera()
const coordNotice = await evaluate(`document.body.textContent.includes('Point AOI')`)
check('Exact coordinate navigation', coordNotice && Math.abs(coordCam.lon - 72.57) < 1.5 && Math.abs(coordCam.lat - 23.02) < 2.5, JSON.stringify(coordCam))
await searchFor('95, 200')
await sleep(1200)
const badCoord = await evaluate(`document.body.textContent.includes('outside India domain')`)
check('Invalid coordinate rejected with message', badCoord)
// The coordinate search switched the AOI to Point mode; return to State mode
// (tab text is lowercase in the DOM, capitalised by CSS) for later steps.
const stateTab = await evaluate(`(() => {
  const el = [...document.querySelectorAll('aside button')].find((b) => b.textContent.trim().toLowerCase() === 'state');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`)
if (!stateTab) throw new Error('State AOI tab not found')
await clickAt(stateTab.x, stateTab.y)
await sleep(800)

await clickAria('Reset to global view')
await sleep(8000) // flight + idle-rotation resume after the click's pointer pause
const homeCam = await camera()
check('Camera reset returns to global view', homeCam.h > 10_000_000, JSON.stringify(homeCam))
const rotLabel = await evaluate(`[...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'Pause globe rotation')`)
if (rotLabel) {
  await clickAria('Pause globe rotation')
  const a0 = await camera()
  await sleep(2500)
  const a1 = await camera()
  check('Rotation pauses', Math.abs(a1.lon - a0.lon) < 0.001, `Δlon=${(a1.lon - a0.lon).toFixed(4)}`)
  await clickAria('Rotate globe')
  const b0 = await camera()
  await sleep(2500)
  const b1 = await camera()
  check('Rotation resumes', Math.abs(b1.lon - b0.lon) > 0.001, `Δlon=${(b1.lon - b0.lon).toFixed(4)}`)
} else check('Rotation pause control present after reset', false)

// --- Fullscreen control (headless cannot enter fullscreen; presence + no error) ---
await clickAria('Fullscreen')
await sleep(800)
await sleep(1200)
const fsState = await evaluate(`(() => ({ element: Boolean(document.fullscreenElement), expanded: Boolean(document.querySelector('[data-expanded]')),
  canvasW: window.__gaspViewer.canvas.clientWidth, w: innerWidth }))()`)
// Headless Chrome ignores the Fullscreen API, so the globe must fall back to filling the window.
check('Fullscreen enters (API or in-window expansion)', fsState.element || (fsState.expanded && fsState.canvasW >= fsState.w - 20), JSON.stringify(fsState))
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await sleep(800)
if (await evaluate(`Boolean(document.fullscreenElement)`)) await evaluate('document.exitFullscreen()')
const fsExit = await evaluate(`({ element: Boolean(document.fullscreenElement), expanded: Boolean(document.querySelector('[data-expanded]')) })`)
check('Fullscreen exits with Esc', !fsExit.element && !fsExit.expanded, JSON.stringify(fsExit))

// --- Regression: state fly-to + investigation markers ---
await clickAria('Reset to global view')
await sleep(6000)
const stateSet = await evaluate(`(() => {
  const select = document.querySelector('aside select');
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, 'Gujarat');
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
})()`)
check('State selection preserved', stateSet === 'Gujarat')
await sleep(3500)
const stateHeight = await evaluate('window.__gaspViewer.camera.positionCartographic.height')
check('State fly-to preserved', stateHeight < 9_000_000, `height=${Math.round(stateHeight)}`)

// Redesign (2026-11-19): Explore has one Investigate action; the archive run is chosen with the 'Archive 2024–25' toggle.
await clickButtonText('Archive 2024–25')
await sleep(300)
await clickButtonText('Investigate')
let investigated = false
for (let i = 0; i < 120; i += 1) {
  await sleep(1000)
  const state = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    return {
      results: buttons.some((b) => b.textContent.includes('Results')),
      empty: document.body.textContent.includes('No verified anomalies found for this investigation.'),
    };
  })()`)
  if (state.results || state.empty) {
    investigated = true
    break
  }
}
check('Investigation workflow preserved', investigated)
await sleep(3000)
const markers = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let count = 0;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'PointPrimitiveCollection') {
      for (let j = 0; j < p.length; j += 1) {
        const point = p.get(j);
        if (point && point.id && point.id.kind === 'finding') count += 1;
      }
    }
  }
  const chip = [...document.querySelectorAll('span')].some((s) => /verified$/.test(s.textContent.trim()));
  return { count, chip };
})()`)
check('Verified anomaly markers preserved', markers.count > 0 && markers.chip, JSON.stringify(markers))
await shot('qa-explore-04-findings')

// --- Phase 3: TROPOMI reference detections (SRON / CAMS) layer ---
const refCount = () => evaluate(`(() => {
  const v = window.__gaspViewer; let n = 0;
  for (let i = 0; i < v.scene.primitives.length; i += 1) { const p = v.scene.primitives.get(i);
    if (p && p.length && p.get) for (let j = 0; j < p.length; j += 1) if (p.get(j).id?.kind === 'reference_detection') n += 1 }
  return n })()`)
await searchFor('Gujarat')
await sleep(3000)
await clickAria('Toggle TROPOMI reference plumes (SRON / CAMS)')
let refAll = 0
for (let i = 0; i < 30 && refAll === 0; i += 1) { await sleep(500); refAll = await refCount() }
check('Reference layer: SRON/CAMS events drawn for Gujarat', refAll > 0, `points=${refAll}`)
await evaluate(`(() => { const sel = document.querySelector('[data-testid=reference-period-filter]');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, '2025');
  sel.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
await sleep(4000)
const ref2025 = await refCount()
check('Reference layer: period filter narrows events', ref2025 > 0 && ref2025 < refAll, `all=${refAll} 2025=${ref2025}`)
const refTarget = await evaluate(`(() => { const v = window.__gaspViewer; const r = v.canvas.getBoundingClientRect();
  for (let i = 0; i < v.scene.primitives.length; i += 1) { const p = v.scene.primitives.get(i);
    if (p && p.length && p.get) for (let j = 0; j < p.length; j += 1) { const pt = p.get(j);
      if (pt.id?.kind === 'reference_detection') { const c = v.scene.cartesianToCanvasCoordinates(pt.position);
        if (c && c.x > 5 && c.y > 5 && c.x < r.width - 5 && c.y < r.height - 5) return { x: c.x + r.left, y: c.y + r.top, lat: pt.id.lat, lon: pt.id.lon } } } }
  return null })()`)
if (refTarget) {
  await clickAt(refTarget.x, refTarget.y)
  await sleep(4500)
  const after = await evaluate(`(() => { const c = window.__gaspViewer.camera.positionCartographic;
    return { lat: c.latitude * 180 / Math.PI, lon: c.longitude * 180 / Math.PI, h: Math.round(c.height),
             card: document.querySelector('[data-testid=reference-card]')?.innerText ?? '' } })()`)
  check('Reference layer: click opens provenance card', /TROPOMI-DERIVED/i.test(after.card) && /not a confirmed leak/i.test(after.card), after.card.slice(0, 120))
  check('Reference layer: camera flies to the estimated origin', Math.abs(after.lat - refTarget.lat) < 0.3 && Math.abs(after.lon - refTarget.lon) < 0.3 && after.h < 200000, JSON.stringify({ ...after, card: undefined }))
  await shot('qa-explore-05-reference-detection')
} else {
  check('Reference layer: a point is on screen to click', false)
}

const netLine = {
  terrain: { ok: net.terrain.filter((s) => s < 400).length, fail: net.terrain.filter((s) => s >= 400).length },
  buildings: { ok: net.buildings.filter((s) => s < 400).length, fail: net.buildings.filter((s) => s >= 400).length },
  photoreal: { ok: net.photoreal.filter((s) => s < 400).length, fail: net.photoreal.filter((s) => s >= 400).length },
}
console.log('network:', JSON.stringify(netLine))
if (net.ionFails.length) console.log('ion failures:', net.ionFails.slice(0, 5))
check('Terrain asset requests succeeded', netLine.terrain.ok > 0 && netLine.terrain.fail === 0, JSON.stringify(netLine.terrain))
check('Buildings asset requests succeeded', netLine.buildings.ok > 0 && netLine.buildings.fail === 0, JSON.stringify(netLine.buildings))
check('Photoreal asset requests succeeded', netLine.photoreal.ok > 0 && netLine.photoreal.fail === 0, JSON.stringify(netLine.photoreal))

console.log('\nConsole problems:', problems.length)
for (const problem of problems.slice(0, 10)) console.log(' -', problem.slice(0, 260))

const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed, ${problems.length} console problems`)
ws.close()
try {
  await fetch(`${BASE}/json/close/${target.id}`)
} catch {}
process.exit(failed.length ? 1 : 0)
