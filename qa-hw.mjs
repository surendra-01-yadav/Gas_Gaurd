// Hardware-GPU validation of the 3D anomaly view in a visible Chrome (CDP on 9224, launched with
// --force_high_performance_gpu --enable-precise-memory-info --js-flags=--expose-gc). Measures the GPU actually used,
// frame rate / frame time, JS heap, timeline playback, a mode/frame-switching leak check, the historical 3D view, and
// saves screenshots. Read-only: it only opens stored investigations.
// usage: node qa-hw.mjs [outDir]
import { mkdirSync, writeFileSync } from 'node:fs'
const OUT = process.argv[2] || 'qa-shots/hw'
mkdirSync(OUT, { recursive: true })
const BASE = 'http://127.0.0.1:9224'
const APP = 'http://127.0.0.1:5173'
const LIVE_ID = 'LIVE-20261120-102523-4617'
const pages = await fetch(`${BASE}/json`).then((r) => r.json())
const target = pages.find((p) => p.type === 'page') // the visible tab (foreground: rAF runs at full rate)
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) })
let nextId = 1
const pending = new Map()
const problems = []
ws.onmessage = (event) => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') problems.push(`EXCEPTION: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200)}`)
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 180000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${name}.png`, Buffer.from(s.data, 'base64')); console.log(`  screenshot ${OUT}/${name}.png`) }
const clickSel = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`)
const selectValue = (sel, v) => evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
const report = {}
// frame statistics from requestAnimationFrame deltas + Cesium postRender count over `ms`
const frames = (ms = 8000) => evaluate(`new Promise((res) => {
  const v = window.__gasguardLive?.viewer(); let n = 0; const off = v ? v.scene.postRender.addEventListener(() => n++) : () => {};
  const d = []; let last = performance.now(); const t0 = last; let raf;
  const loop = (t) => { d.push(t - last); last = t; if (t - t0 < ${ms}) raf = requestAnimationFrame(loop); else { off(); d.sort((a, b) => a - b);
    const p = (q) => d[Math.min(d.length - 1, Math.floor(q * d.length))];
    res({ cesiumFps: +(n / ((t - t0) / 1000)).toFixed(1), rafFps: +(d.length / ((t - t0) / 1000)).toFixed(1), frameMsP50: +p(0.5).toFixed(1), frameMsP95: +p(0.95).toFixed(1), frameMsMax: +d[d.length - 1].toFixed(1) }) } };
  raf = requestAnimationFrame(loop) })`)
const heap = async () => { await evaluate('window.gc && window.gc(); 0'); await sleep(500); await evaluate('window.gc && window.gc(); 0'); return evaluate('({ usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), totalMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(1) })') }
const sceneCounts = () => evaluate(`(() => { const v = window.__gasguardLive.viewer(); return { primitives: v.scene.primitives.length, entities: v.entities.values.length, imagery: v.imageryLayers.length, clipping: v.scene.globe.clippingPolygons?.length ?? 0 } })()`)
const settle = async (mode, ms = 90000) => {
  const done = mode === 'thermal' ? 'a.contourSegments > 0' : mode === 'section' ? 'a.curtain' : 'a.gridCells > 0'
  const i = await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === ${JSON.stringify(mode)} && a.marker && ${done} ? a : null })()`, ms)
  await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 30000)
  await sleep(2500)
  return i
}

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.bringToFront')
await send('Page.navigate', { url: `${APP}/live?id=${LIVE_ID}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 120000)
report.gpu = await evaluate(`(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); const e = gl.getExtension('WEBGL_debug_renderer_info'); return { vendor: gl.getParameter(e.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(e.UNMASKED_RENDERER_WEBGL), webgl2: true, devicePixelRatio, viewport: innerWidth + 'x' + innerHeight } })()`)
console.log('GPU', JSON.stringify(report.gpu))

// ---- 6. normal geographical overview (no anomaly view)
await waitFor(`window.__gasguardLive?.viewer()?.scene.globe.tilesLoaded`, 60000)
await clickSel('[data-camera=aoi]')
await sleep(4000)
await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 30000)
report.overview = { ...(await frames()), heap: await heap(), scene: await sceneCounts() }
console.log('overview', JSON.stringify(report.overview))
await shot('06-normal-geographical-overview')

// ---- 3D view, weak anomaly (the investigation's own window), subsurface disabled by default
const live = await evaluate(`fetch('${APP}/api/live/investigations/${LIVE_ID}').then(r => r.json())`)
const f0 = live.findings[0]
const tl = await evaluate(`fetch('${APP}/api/live/anomaly-timeline?lat=${f0.lat}&lon=${f0.lon}').then(r => r.json())`)
await clickSel(`[data-testid=live-findings] button[data-ref="${f0.ref}"]`)
const a3 = await settle('3d')
const own = tl.frames[Number(await evaluate(`document.querySelector('[data-testid=anomaly-timeline]').dataset.idx`))]
report.view3d = { ...(await frames()), heap: await heap(), scene: await sceneCounts(), info: { layers: a3.layers, particles: a3.activeSprites, subsurface: a3.subsurface, clipping: a3.clipping, siteEnhancement: a3.siteEnhancement, intensity: a3.plumeIntensity, frame: own.label } }
console.log('3d', JSON.stringify(report.view3d))
await shot('01-weak-anomaly-3d')
await shot('07-investigation-subsurface-disabled')

// ---- strong anomaly: the frame with the largest measured enhancement at the footprint
const strong = tl.frames.filter((f) => f.at_location.distance_km === 0).reduce((a, b) => (b.at_location.enhancement_ppb > a.at_location.enhancement_ppb ? b : a))
await selectValue('[data-testid=timeline-select]', strong.key)
const as = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && Math.abs(a.siteEnhancement - ${strong.at_location.enhancement_ppb}) < 0.01 ? a : null })()`, 20000)
await sleep(3000)
report.strong = { frame: strong.label, siteEnhancement: as?.siteEnhancement, intensity: as?.plumeIntensity }
await shot('02-strong-anomaly-3d')
// ---- 3. the volume from other camera angles (orbit around the footprint centre)
const orbit = (dHeadingDeg, pitchDeg, range) => evaluate(`(() => {
  const v = window.__gasguardLive.viewer(); const a = window.__gasguardLive.anomaly(); const r = a.footprint.slice(0, -1);
  const lon = r.reduce((s, p) => s + p[0], 0) / r.length; const lat = r.reduce((s, p) => s + p[1], 0) / r.length;
  const C3 = v.camera.position.constructor; const M4 = v.camera.transform.constructor;
  const h = v.camera.heading + ${dHeadingDeg} * Math.PI / 180; const pt = ${pitchDeg} * Math.PI / 180;
  const target = C3.fromDegrees(lon, lat, a.marker.height + 1500);
  // camera offset in the target's local east-north-up frame (camera looks along heading h, pitch pt)
  v.camera.lookAt(target, new C3(-Math.sin(h) * Math.cos(pt) * ${range}, -Math.cos(h) * Math.cos(pt) * ${range}, -Math.sin(pt) * ${range}));
  v.camera.lookAtTransform(M4.IDENTITY); return true })()`)
const ok1 = await orbit(65, -14, 40000).catch((e) => String(e))
await sleep(2500)
await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 20000)
await sleep(1500)
await shot('03a-3d-volume-low-oblique')
await orbit(-150, -34, 46000).catch(() => null)
await sleep(2500)
await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 20000)
await sleep(1500)
await shot('03b-3d-volume-opposite-side')
report.orbit = ok1

// ---- timeline playback performance (all frames at 4×)
await selectValue('[data-testid=timeline-select]', tl.frames[0].key)
await sleep(1500)
await evaluate(`(() => { const s = [...document.querySelectorAll('[data-testid=anomaly-timeline] select')].find(x => x.getAttribute('aria-label') === 'Playback speed'); s.value = '4'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
const heapBeforePlay = await heap()
await clickSel('[data-testid=timeline-play]')
const tPlay0 = Date.now()
const playFrames = await frames(8000)
await waitFor(`Number(document.querySelector('[data-testid=anomaly-timeline]').dataset.idx) >= ${tl.frames.length - 1}`, 60000)
const playMs = Date.now() - tPlay0
report.playback = { frames: tl.frames.length, speed: '4×', wallSeconds: +(playMs / 1000).toFixed(1), ...playFrames, heapBefore: heapBeforePlay, heapAfter: await heap(), plumeCollections: await evaluate(`(() => { const p = window.__gasguardLive.viewer().scene.primitives; let n = 0; for (let i = 0; i < p.length; i++) { const x = p.get(i); if (x && x.constructor.name === 'BillboardCollection' && x.length >= 500) n++ } return n })()`) }
console.log('playback', JSON.stringify(report.playback))
await selectValue('[data-testid=timeline-select]', own.key)
await sleep(2000)

// ---- 5. cross-section, 4. thermal map
await clickSel('[data-anomaly-view=section]')
await settle('section')
report.section = { ...(await frames(6000)), heap: await heap() }
await shot('05-cross-section')
await clickSel('[data-anomaly-view=thermal]')
await settle('thermal')
report.thermal = { ...(await frames(6000)), heap: await heap(), info: await evaluate('window.__gaspThermalField') }
await shot('04-thermal-map')

// ---- leak check: 4 cycles of 3D → section → thermal and 10 frame changes, then GC
await clickSel('[data-anomaly-view=cutaway]')
await settle('3d')
const heap0 = await heap()
const counts0 = await sceneCounts()
for (let c = 0; c < 4; c++) {
  for (const m of ['section', 'thermal', 'cutaway']) {
    await clickSel(`[data-anomaly-view=${m}]`)
    await settle(m === 'cutaway' ? '3d' : m, 90000)
  }
}
for (let k = 0; k < 10; k++) {
  await selectValue('[data-testid=timeline-select]', tl.frames[(k * 3) % tl.frames.length].key)
  await sleep(700)
}
await selectValue('[data-testid=timeline-select]', own.key)
await sleep(3000)
const heap1 = await heap()
const counts1 = await sceneCounts()
report.leak = { cycles: '4 × (3D→section→thermal) + 10 frame changes', heapBeforeMB: heap0.usedMB, heapAfterMB: heap1.usedMB, deltaMB: +(heap1.usedMB - heap0.usedMB).toFixed(1), sceneBefore: counts0, sceneAfter: counts1 }
console.log('leak', JSON.stringify(report.leak))
await clickSel('[aria-label="Close anomaly view"]')
await waitFor(`window.__gasguardLive.anomaly() === null`, 20000)
report.afterClose = { scene: await sceneCounts(), lighting: await evaluate('window.__gasguardLive.viewer().scene.globe.enableLighting') }

// ---- historical investigations: archive analysis page → 3D Earth. Case A: the first real archive investigation;
// case B: an archive finding whose stored month frame shows a positive local enhancement at its cell (volume expected).
const archList = (await evaluate(`fetch('${APP}/api/investigations?limit=200').then(r => r.json())`)).investigations.filter((i) => i.evidence_mode === 'real' && (i.summary?.finding_count ?? 0) >= 1)
const cases = [{ inv: archList.find((i) => (i.summary?.finding_count ?? 0) >= 2), tag: 'A' }]
for (const inv of archList.slice(0, 40)) {
  const d = await evaluate(`fetch('${APP}/api/investigations/${inv.id}').then(r => r.json())`)
  const f = d.findings?.[0]
  if (!f?.observed_at) continue
  const t = await evaluate(`fetch('${APP}/api/live/anomaly-timeline?lat=${f.lat}&lon=${f.lon}').then(r => r.json())`)
  const fr = t.frames.find((x) => x.key === `m:${f.observed_at.slice(0, 7)}`)
  if (fr && fr.at_location.distance_km === 0 && fr.at_location.enhancement_ppb > 1) { cases.push({ inv, tag: 'B', enh: fr.at_location.enhancement_ppb }); break }
}
report.historical = []
for (const { inv, tag, enh } of cases) {
  await send('Page.navigate', { url: `${APP}/analysis/${inv.id}` })
  await waitFor(`[...document.querySelectorAll('button')].some(b => /View on 3D Earth/.test(b.textContent))`, 60000)
  await evaluate(`[...document.querySelectorAll('button')].find(b => /View on 3D Earth/.test(b.textContent)).click()`)
  const hgv = await waitFor(`(() => { const s = window.__gasguardLive?.state(); return document.querySelector('[data-testid=historical-ground-view]') && s && s.origin ? s : null })()`, 90000)
  await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 30000)
  await sleep(3000)
  const row = { case: tag, id: inv.id, expectedEnhancement: enh ?? null, scientific: { plumeActive: hgv?.plumeActive, footprint: Boolean(hgv?.footprint), ...(await frames(5000)) } }
  if (tag === 'A') await shot('08-historical-investigation-scientific')
  await clickSel('[data-testid=hgv-views] [data-view=cutaway]')
  const ha = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.mode === '3d' && a.marker && a.fieldCells > 0 ? a : null })()`, 90000)
  await waitFor(`window.__gasguardLive.viewer().scene.globe.tilesLoaded`, 30000)
  await sleep(3500)
  const note = await evaluate(`document.querySelector('[data-testid=hgv-field-note]')?.innerText ?? ''`)
  row.view3d = { layers: ha?.layers, particles: ha?.activeSprites, fieldCells: ha?.fieldCells, siteEnhancement: ha?.siteEnhancement, subsurface: ha?.subsurface,
    footprintFromRecord: JSON.stringify(ha?.footprint) === JSON.stringify(hgv?.footprint), note,
    consistent: (ha?.siteEnhancement ?? 0) > 0 ? ha.layers > 0 : ha?.layers === 0 && /no volume is drawn/.test(note), ...(await frames(5000)) }
  await shot(tag === 'A' ? '09-historical-investigation-3d' : '10-historical-investigation-3d-positive')
  report.historical.push(row)
  console.log('historical', JSON.stringify(row))
}

report.consoleProblems = problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p))
writeFileSync(`${OUT}/hw-report.json`, JSON.stringify(report, null, 2))
console.log(`\nREPORT ${OUT}/hw-report.json · console problems: ${report.consoleProblems.length}`)
ws.close()
process.exit(0)
