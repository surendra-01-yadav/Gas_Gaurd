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
const net = { terrain: [], buildings: [], night: [], ionFails: [] }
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
    }
    if (url.includes('gibs.earthdata.nasa.gov')) net.night.push(status)
  }
}

function send(method, params = {}) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} timed out`))
    }, 45000)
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

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://localhost:5176/' })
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

const tokenState = await evaluate(`(() => {
  const C = window.__gaspCesium;
  const t = C.Ion.defaultAccessToken || '';
  return { configured: t.length > 100, custom: t !== C.Ion.defaultAccessToken };
})()`)
check('Ion token loaded from environment', tokenState.configured, JSON.stringify({ configured: tokenState.configured }))

const globalView = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  return {
    height: Math.round(viewer.camera.positionCartographic.height),
    lon: viewer.camera.positionCartographic.longitude * 180 / Math.PI,
  };
})()`)
check('Default view is global Earth', globalView.height > 12_000_000, JSON.stringify(globalView))

await openMenu()
const enabled = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll('button')];
  const find = (label) => buttons.find((b) => b.textContent.trim() === label);
  return {
    terrain: Boolean(find('Terrain 3D')) && !find('Terrain 3D').disabled,
    buildings: Boolean(find('3D Buildings')) && !find('3D Buildings').disabled,
    night: Boolean(find('Night')) && !find('Night').disabled,
  };
})()`)
check('Terrain 3D mode enabled', enabled.terrain)
check('3D Buildings mode enabled', enabled.buildings)
check('Night mode enabled', enabled.night)
await shot('qa-ion-01-modes')
await clickAria('Map style')
await sleep(300)

// --- Terrain 3D ---
await pickMode('Terrain 3D')
const terrain = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const tp = viewer.terrainProvider;
  return {
    provider: tp && tp.constructor.name,
    exaggeration: viewer.scene.verticalExaggeration,
    imagery: viewer.imageryLayers.get(0)?.imageryProvider?.constructor?.name ?? null,
    error: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent.trim())[0] ?? null,
  };
})()`)
check('World Terrain provider active', terrain.provider === 'CesiumTerrainProvider', JSON.stringify(terrain))
check('Terrain exaggeration applied', Math.abs(terrain.exaggeration - 1.8) < 0.01, String(terrain.exaggeration))

// Fly to high relief to load real terrain tiles.
await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const C = window.__gaspCesium;
  viewer.camera.flyTo({
    destination: C.Cartesian3.fromDegrees(86.9250, 27.9881, 130000),
    orientation: { heading: 0, pitch: C.Math.toRadians(-45), roll: 0 },
    duration: 1.0,
  });
  return true;
})()`)
await sleep(12000)
let terrainTiles = null
for (let i = 0; i < 60; i += 1) {
  terrainTiles = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    const C = window.__gaspCesium;
    const sample = viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(86.9250, 27.9881));
    viewer.scene.render();
    return {
      tilesLoaded: viewer.scene.globe.tilesLoaded,
      provider: viewer.terrainProvider.constructor.name,
      everestHeight: sample === undefined ? null : Math.round(sample),
    };
  })()`)
  if (Number(terrainTiles.everestHeight) > 1500) break
  await sleep(500)
}
check('World Terrain tiles loaded', Number(terrainTiles.everestHeight) > 1500, JSON.stringify(terrainTiles))
await evaluate('(() => { for (let i = 0; i < 25; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await shot('qa-ion-02-terrain')

// --- 3D Buildings ---
await pickMode('3D Buildings')
await sleep(2000)
const buildings = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = null;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = p;
  }
  return {
    present: Boolean(tileset),
    ready: Boolean(tileset && tileset.ready),
    root: Boolean(tileset && tileset.root),
    terrain: viewer.terrainProvider.constructor.name,
    error: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent.trim())[0] ?? null,
  };
})()`)
check('OSM Buildings tileset added', buildings.present, JSON.stringify(buildings))
check('Buildings mode uses flat ellipsoid', buildings.terrain === 'EllipsoidTerrainProvider', buildings.terrain)

await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const C = window.__gaspCesium;
  viewer.camera.flyTo({
    destination: C.Cartesian3.fromDegrees(72.5800, 23.0250, 900),
    orientation: { heading: C.Math.toRadians(20), pitch: C.Math.toRadians(-30), roll: 0 },
    duration: 1.2,
  });
  return true;
})()`)
await sleep(15000)
await evaluate('(() => { for (let i = 0; i < 30; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await sleep(5000)
const buildingsLoaded = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = null;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = p;
  }
  return {
    tilesLoaded: Boolean(tileset && tileset.tilesLoaded),
    withContent: tileset?.statistics?.numberOfTilesWithContentReady ?? 0,
    visibleTiles: tileset?.statistics?.visibleTiles ?? 0,
    lon: viewer.camera.positionCartographic.longitude * 180 / Math.PI,
    height: viewer.camera.positionCartographic.height,
    error: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent.trim())[0] ?? null,
  };
})()`)
check('Buildings stream content', buildingsLoaded.withContent > 0, JSON.stringify(buildingsLoaded))
check(
  'Camera stays over the city while inspecting buildings',
  Math.abs(buildingsLoaded.lon - 72.58) < 0.05 && buildingsLoaded.height < 5000,
  `lon=${buildingsLoaded.lon.toFixed(4)} height=${Math.round(buildingsLoaded.height)}`,
)
await shot('qa-ion-03-buildings')

// --- Night ---
await pickMode('Night')
const night = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const provider = viewer.imageryLayers.get(0)?.imageryProvider;
  return {
    provider: provider?.constructor?.name ?? null,
    url: provider?.url ?? null,
    atmosphere: viewer.scene.skyAtmosphere ? viewer.scene.skyAtmosphere.show : null,
    error: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent.trim())[0] ?? null,
  };
})()`)
check('Night imagery provider active', night.provider === 'UrlTemplateImageryProvider' && /VIIRS_CityLights_2012/.test(String(night.url)), JSON.stringify({ provider: night.provider, url: String(night.url).slice(0, 80) }))
check('Night disables sky atmosphere', night.atmosphere === false, String(night.atmosphere))
await clickAria('Reset to global view')
await sleep(6000)
await evaluate('(() => { for (let i = 0; i < 30; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await sleep(3000)
await shot('qa-ion-04-night')

// --- Back to Satellite, buildings removed ---
await pickMode('Satellite')
const revert = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let tileset = false;
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'Cesium3DTileset') tileset = true;
  }
  return {
    imagery: viewer.imageryLayers.get(0)?.imageryProvider?.constructor?.name ?? null,
    terrain: viewer.terrainProvider.constructor.name,
    tileset,
    atmosphere: viewer.scene.skyAtmosphere ? viewer.scene.skyAtmosphere.show : null,
  };
})()`)
check('Satellite mode restored', revert.imagery === 'ArcGisMapServerImageryProvider', JSON.stringify(revert))
check('Buildings removed on mode exit', revert.tileset === false)
check('Terrain reset on mode exit', revert.terrain === 'EllipsoidTerrainProvider', revert.terrain)
check('Atmosphere restored after night', revert.atmosphere === true, String(revert.atmosphere))

// --- Regression: rotation, state fly, investigation markers ---
const spinA = await evaluate('window.__gaspViewer.camera.positionCartographic.longitude')
const spinB = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  for (let i = 0; i < 60; i += 1) viewer.scene.render();
  return viewer.camera.positionCartographic.longitude;
})()`)
check('Idle rotation preserved', Math.abs(spinB - spinA) > 1e-4, `Δlon=${(spinB - spinA).toExponential(2)}`)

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
await shot('qa-ion-05-findings')

const netLine = {
  terrain: { ok: net.terrain.filter((s) => s < 400).length, fail: net.terrain.filter((s) => s >= 400).length },
  buildings: { ok: net.buildings.filter((s) => s < 400).length, fail: net.buildings.filter((s) => s >= 400).length },
  night: { ok: net.night.filter((s) => s < 400).length, fail: net.night.filter((s) => s >= 400).length },
}
console.log('ion network:', JSON.stringify(netLine))
if (net.ionFails.length) console.log('ion failures:', net.ionFails.slice(0, 5))
check('Terrain asset requests succeeded', netLine.terrain.ok > 0 && netLine.terrain.fail === 0, JSON.stringify(netLine.terrain))
check('Buildings asset requests succeeded', netLine.buildings.ok > 0 && netLine.buildings.fail === 0, JSON.stringify(netLine.buildings))
check('Night imagery requests succeeded', netLine.night.ok > 0 && netLine.night.fail === 0, JSON.stringify(netLine.night))

console.log('\nConsole problems:', problems.length)
for (const problem of problems.slice(0, 10)) console.log(' -', problem.slice(0, 260))

const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed, ${problems.length} console problems`)
ws.close()
try {
  await fetch(`${BASE}/json/close/${target.id}`)
} catch {}
process.exit(failed.length ? 1 : 0)
