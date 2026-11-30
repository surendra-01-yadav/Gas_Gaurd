import { writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const target = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = () => reject(new Error('ws error'))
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
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`D:/gas_gaurd_qoder/${name}.png`, Buffer.from(data, 'base64'))
}

async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: 'http://127.0.0.1:5173', isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://127.0.0.1:5173/' })
for (let i = 0; i < 80; i += 1) {
  await sleep(500)
  if (await evaluate('Boolean(window.__gaspViewer)').catch(() => false)) break
}
await sleep(3000)

await evaluate(`(() => {
  const select = document.querySelector('aside select');
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, 'Gujarat');
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`)
await sleep(3000)
// spec change (user, 2026-11-27): since the redesign the Explore panel has a Live / Archive source switch and Live (the
// default) hands the area to /live. This probe checks archive findings on the Explore globe, so it selects Archive first.
await evaluate(`(() => {
  const archive = [...document.querySelectorAll('button')].find((n) => (n.title || '').startsWith('Score the stored 2024'));
  if (archive) archive.click();
  return true;
})()`)
await sleep(500)
await evaluate(`(() => {
  [...document.querySelectorAll('button')].find((n) => n.textContent.trim() === 'Investigate').click();
  return true;
})()`)
for (let i = 0; i < 120; i += 1) {
  await sleep(1000)
  if (await evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Results'))`)) break
}
await sleep(4000)

const point = await evaluate(`(() => {
  const viewer = window.__gaspViewer;
  const C = window.__gaspCesium;
  for (let i = 0; i < viewer.scene.primitives.length; i += 1) {
    const p = viewer.scene.primitives.get(i);
    if (!(p && p.constructor && p.constructor.name === 'PointPrimitiveCollection')) continue;
    for (let j = 0; j < p.length; j += 1) {
      const point = p.get(j);
      if (point && point.id && point.id.kind === 'finding') {
        viewer.scene.render();
        const cartesian = point.position;
        const windowPos = C.SceneTransforms.worldToWindowCoordinates(viewer.scene, cartesian);
        if (!windowPos) continue;
        const rect = viewer.scene.canvas.getBoundingClientRect();
        return { x: rect.left + windowPos.x, y: rect.top + windowPos.y, ref: point.id.finding_ref };
      }
    }
  }
  return null;
})()`)
console.log('finding at:', JSON.stringify(point))
if (!point) throw new Error('no finding marker')
await clickAt(point.x, point.y)
await sleep(8000)

const panel = await evaluate(`(() => {
  const host = document.querySelector('[data-plume-color]');
  return host ? { color: host.dataset.plumeColor } : null;
})()`)
console.log('panel:', JSON.stringify(panel))

await sleep(8000)

const sceneInfo = await evaluate(`(() => {
  const scene = window.__plumeScene;
  if (!scene) return { hook: false };
  const planes = [];
  scene.traverse((obj) => {
    if (obj.isMesh && obj.geometry && obj.geometry.type === 'PlaneGeometry') {
      planes.push({
        w: Number(obj.geometry.parameters.width.toFixed(3)),
        h: Number(obj.geometry.parameters.height.toFixed(3)),
        x: Number(obj.position.x.toFixed(3)),
        y: Number(obj.position.y.toFixed(3)),
        z: Number(obj.position.z.toFixed(3)),
        hasMap: Boolean(obj.material.map),
        mapW: obj.material.map?.image?.width ?? null,
        visible: obj.visible,
        opacity: obj.material.opacity,
        tileZoom: obj.userData.tileZoom ?? null,
        mapOffset: obj.material.map ? [Number(obj.material.map.offset.x.toFixed(4)), Number(obj.material.map.offset.y.toFixed(4))] : null,
        mapRepeat: obj.material.map ? [Number(obj.material.map.repeat.x.toFixed(4)), Number(obj.material.map.repeat.y.toFixed(4))] : null,
      });
    }
  });
  const tiles = performance.getEntriesByType('resource').filter((e) => e.name.includes('World_Imagery/MapServer/tile/'));
  const tileZooms = [...new Set(tiles.map((e) => e.name.split('/tile/')[1].split('/')[0]))];
  const failed = tiles.filter((e) => e.responseStatus !== undefined && e.responseStatus !== 200).length;
  return { hook: true, planes, esriTiles: { requested: tiles.length, failed, zooms: tileZooms } };
})()`)
console.log('planes:', JSON.stringify(sceneInfo, null, 1))
await shot('qa-probe-panel')
ws.close()
process.exit(0)
