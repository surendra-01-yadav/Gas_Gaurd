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

const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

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

async function clickText(text, tag = '*') {
  const point = await evaluate(`(() => {
    const nodes = [...document.querySelectorAll('${tag}')];
    const el = nodes.find((node) => node.textContent.trim() === ${JSON.stringify(text)} && node.getBoundingClientRect().width > 0);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`)
  if (!point) throw new Error(`Element not found: ${text}`)
  await clickAt(point.x, point.y)
}

async function clickAria(label) {
  const point = await evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`)
  if (!point) throw new Error(`Control not found: ${label}`)
  await clickAt(point.x, point.y)
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://localhost:5176/' })
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')
log('navigated')

let ready = false
for (let i = 0; i < 80; i += 1) {
  await sleep(500)
  try {
    ready = await evaluate('Boolean(window.__gaspViewer)')
    if (ready) break
  } catch {}
}
log('viewer mounted:', ready)
check('Globe viewer mounted', ready)
// Let the imagery tiles, atmosphere and satellite settle, then force a few
// frames because headless Chrome throttles requestAnimationFrame.
await sleep(9000)
await evaluate('(() => { for (let i = 0; i < 30; i += 1) window.__gaspViewer.scene.render(); return true; })()')
await sleep(3000)

const initial = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const carto = viewer.camera.positionCartographic;
  const select = document.querySelector('aside select');
  return {
    height: carto.height,
    lon: viewer.camera.positionCartographic.longitude * 180 / Math.PI,
    stateValue: select ? select.value : null,
    selectText: select ? select.options[select.selectedIndex]?.textContent ?? '' : '',
    verifiedChip: [...document.querySelectorAll('span')].some((s) => s.textContent.trim() === 'verified'),
    resultsButton: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Results')),
    modeButton: [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Map style')?.textContent.trim() ?? null,
    search: [...document.querySelectorAll('input')].find((i) => i.placeholder?.includes('Search'))?.value ?? null,
  };
})()`)
check('No state preselected', initial.stateValue === '', JSON.stringify(initial.stateValue))
check('Camera starts global', initial.height > 12_000_000, `height=${Math.round(initial.height)}`)
check('No findings before investigation', !initial.verifiedChip && !initial.resultsButton)
check('Map style control present', Boolean(initial.modeButton), initial.modeButton ?? '')
await shot('qa-master-01-globe')

const spinA = await evaluate('window.__gaspViewer.camera.positionCartographic.longitude')
const spinB = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  // Headless Chrome throttles requestAnimationFrame, so drive the scene's own
  // preRender loop explicitly and verify the idle-rotation callback advances it.
  for (let i = 0; i < 90; i += 1) viewer.scene.render();
  return viewer.camera.positionCartographic.longitude;
})()`)
check('Globe rotates while idle', Math.abs(spinB - spinA) > 1e-4, `Δlon=${(spinB - spinA).toExponential(2)}`)
const satellite = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  let entity = null;
  for (const candidate of viewer.entities.values) if (candidate.point) { entity = candidate; break; }
  if (!entity) return { points: 0, moved: false };
  const C = window.__gaspCesium;
  const before = entity.position.getValue(viewer.clock.currentTime);
  for (let i = 0; i < 60; i += 1) viewer.scene.render();
  const after = entity.position.getValue(viewer.clock.currentTime);
  return {
    points: 1,
    moved: Boolean(before && after) && C.Cartesian3.distance(before, after) > 1,
    altitude: Math.round(viewer.camera.positionCartographic.height),
  };
})()`)
check('Satellite animation entity exists', satellite.points >= 1, JSON.stringify(satellite))
check('Satellite orbits over time', satellite.moved === true, JSON.stringify(satellite))

// Map modes
await clickAria('Map style')
await sleep(500)
await shot('qa-master-02-modes')
const ionState = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll('button')];
  const find = (label) => buttons.find((b) => b.textContent.trim() === label);
  return {
    terrainDisabled: Boolean(find('Terrain 3D')?.disabled),
    buildingsDisabled: Boolean(find('3D Buildings')?.disabled),
    nightDisabled: Boolean(find('Night')?.disabled),
    banner: document.body.textContent.includes('default ion access token'),
  };
})()`)
check('Token-gated modes disabled with fallback', ionState.terrainDisabled && ionState.buildingsDisabled && ionState.nightDisabled, JSON.stringify(ionState))
check('No Cesium default-token credit banner', !ionState.banner)

await clickText('Street', 'button')
await sleep(6000)
const street = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const layer = viewer.imageryLayers.get(0);
  return layer ? layer.imageryProvider.constructor.name : null;
})()`)
check('Street raster provider active', street === 'UrlTemplateImageryProvider', String(street))
await shot('qa-master-03-street')

await clickAria('Map style')
await sleep(400)
await clickText('Dark', 'button')
await sleep(6000)
const darkMode = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const layer = viewer.imageryLayers.get(0);
  return layer ? layer.imageryProvider.url : null;
})()`)
check('Dark basemap provider active', /dark_all/.test(String(darkMode)), String(darkMode))
await shot('qa-master-04-dark')

await clickAria('Map style')
await sleep(400)
await clickText('Topographic', 'button')
await sleep(6000)
const topoMode = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const layer = viewer.imageryLayers.get(0);
  return layer ? layer.imageryProvider.url : null;
})()`)
check('Topographic provider active', /opentopomap/.test(String(topoMode)), String(topoMode))

await clickAria('Map style')
await sleep(400)
await clickText('Satellite', 'button')
await sleep(7000)
const satelliteMode = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const layer = viewer.imageryLayers.get(0);
  return layer ? layer.imageryProvider.constructor.name : null;
})()`)
check('Satellite imagery provider active', satelliteMode === 'ArcGisMapServerImageryProvider', String(satelliteMode))
await shot('qa-master-05-satellite')
check('No Cesium ion banner after mode switches', !(await evaluate(`document.body.textContent.includes('default ion access token')`)))

// State + city selection
const stateSet = await evaluate(`(() => {
  const select = document.querySelector('aside select');
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, 'Gujarat');
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
})()`)
check('State selected by user', stateSet === 'Gujarat')
await sleep(3500)
const afterState = await evaluate('window.__gaspViewer.camera.positionCartographic.height')
check('Camera flies to state', afterState < 9_000_000, `height=${Math.round(afterState)}`)
await shot('qa-master-06-state')

const citySelectReady = await evaluate(`(() => {
  const selects = [...document.querySelectorAll('aside select')];
  return selects.map((s) => [...s.options].map((o) => o.value)).flat();
})()`)
if (citySelectReady.includes('Gandhinagar')) {
  await evaluate(`(() => {
    const selects = [...document.querySelectorAll('aside select')];
    const select = selects.find((s) => [...s.options].some((o) => o.value === 'Gandhinagar'));
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, 'Gandhinagar');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await sleep(3000)
  const afterCity = await evaluate('window.__gaspViewer.camera.positionCartographic.height')
  check('Camera zooms to city', afterCity < 1_000_000, `height=${Math.round(afterCity)}`)
  await shot('qa-master-07-city')
} else {
  check('City selector available', false, citySelectReady.join(','))
}

// Investigation
const started = Date.now()
// Redesign (2026-11-19): Explore has one Investigate action; the archive run is chosen with the 'Archive 2024–25' toggle.
await clickText('Archive 2024–25', 'button')
await sleep(300)
await clickText('Investigate', 'button')
let complete = false
for (let i = 0; i < 200; i += 1) {
  await sleep(1000)
  const state = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const investigate = buttons.find((b) => b.textContent.trim() === 'Investigate');
    const results = buttons.find((b) => b.textContent.includes('Results'));
    const empty = document.body.textContent.includes('No verified anomalies found for this investigation.');
    return { running: !investigate, results: Boolean(results), empty };
  })()`)
  if (state.results || state.empty) {
    complete = true
    break
  }
}
check('Investigation completed', complete, `${Math.round((Date.now() - started) / 1000)}s`)
// Let the findings-bounds camera fly settle before projecting marker pixels.
await sleep(3500)

const findingSummary = await evaluate(`(async () => {
  const viewer = window.__gaspViewer;
  const C = window.__gaspCesium;
  const chip = [...document.querySelectorAll('span')].find((s) => /verified$/.test(s.textContent.trim()));
  const rect = viewer.scene.canvas.getBoundingClientRect();
  let pointIds = [];
  const collections = [];
  const primitives = viewer.scene.primitives;
  for (let i = 0; i < primitives.length; i += 1) {
    const p = primitives.get(i);
    if (p && p.constructor && p.constructor.name === 'PointPrimitiveCollection') collections.push(p);
  }
  for (const collection of collections) {
    for (let j = 0; j < collection.length; j += 1) {
      const point = collection.get(j);
      if (point && point.id && point.id.kind === 'finding') {
        const win = C.SceneTransforms.worldToWindowCoordinates(viewer.scene, point.position);
        pointIds.push({
          ref: point.id.finding_ref,
          lat: point.id.lat,
          lon: point.id.lon,
          x: win ? win.x + rect.left : null,
          y: win ? win.y + rect.top : null,
        });
      }
    }
  }
  return { chip: chip ? chip.textContent.trim() : null, rect: { l: rect.left, t: rect.top, w: rect.width, h: rect.height }, points: pointIds.slice(0, 30) };
})()`)
check('Findings rendered after investigation', Boolean(findingSummary.chip), findingSummary.chip ?? 'none')
await shot('qa-master-08-findings')

if (findingSummary.points.length) {
  const { l, t, w, h } = findingSummary.rect
  const target =
    findingSummary.points.find((p) => p.x > l + 30 && p.x < l + w - 30 && p.y > t + 30 && p.y < t + h - 30) ??
    findingSummary.points[0]
  log('clicking finding at', Math.round(target.x), Math.round(target.y), 'of', findingSummary.points.length)
  await clickAt(target.x, target.y)
  await sleep(1800)
  const analysis = await evaluate(`(() => {
    const text = document.body.textContent;
    return {
      open: text.includes('Anomaly Analysis'),
      volume: text.includes('illustrative') || text.includes('reconstruction') || text.includes('ILLUSTRATIVE'),
      coords: text.includes(${JSON.stringify(target.lat.toFixed(4))} + '°') || text.includes(${JSON.stringify(target.lon.toFixed(4))} + '°'),
    };
  })()`)
  check('Finding click opens 3D analysis', analysis.open, JSON.stringify(analysis))
  await shot('qa-master-09-analysis')
  const close = await evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Close anomaly analysis');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`)
  if (close) await clickAt(close.x, close.y)
  await sleep(700)
} else {
  check('Finding markers clickable', false, 'no finding point ids in scene')
}

// Reset camera -> global
const home = await evaluate(`(() => {
  const el = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Reset to global view');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`)
if (home) {
  await clickAt(home.x, home.y)
  await sleep(2500)
  const afterHome = await evaluate('window.__gaspViewer.camera.positionCartographic.height')
  check('Reset camera returns to global Earth', afterHome > 12_000_000, `height=${Math.round(afterHome)}`)
  const spinA2 = await evaluate('window.__gaspViewer.camera.positionCartographic.longitude')
  const spinB2 = await evaluate(`(() => {
    const viewer = window.__gaspViewer;
    for (let i = 0; i < 60; i += 1) viewer.scene.render();
    return viewer.camera.positionCartographic.longitude;
  })()`)
  check('Global globe keeps rotating after reset', Math.abs(spinB2 - spinA2) > 1e-4, `Δlon=${(spinB2 - spinA2).toExponential(2)}`)
  await shot('qa-master-10-home')
} else {
  check('Reset camera button present', false)
}

// Changing AOI clears stale results
await evaluate(`(() => {
  const select = document.querySelector('aside select');
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, '');
  select.dispatchEvent(new Event('change', { bubbles: true }));
})()`)
await sleep(800)
const cleared = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll('button')];
  return {
    results: buttons.some((b) => b.textContent.includes('Results')),
    verified: [...document.querySelectorAll('span')].some((s) => /verified$/.test(s.textContent.trim())),
  };
})()`)
check('Changing AOI clears stale findings', !cleared.results && !cleared.verified, JSON.stringify(cleared))

console.log('\nConsole problems:', problems.length)
for (const problem of problems.slice(0, 12)) console.log(' -', problem.slice(0, 300))

const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed, ${problems.length} console problems`)
ws.close()
try {
  await fetch(`${BASE}/json/close/${target.id}`)
} catch {}
process.exit(failed.length ? 1 : 0)
