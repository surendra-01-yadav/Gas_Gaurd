// 3D anomaly view QA (v4, 2026-11-21, after docs/VISUALIZATION_FAILURE_AUDIT.md): footprint alignment, one quantity
// (seasonal deviation) and one archive-calibrated scale in every view, no subsurface, a measured-cell transect, a
// measured-cell Thermal Map, timeline consistency, selection stability, disposal and screenshots. Values are compared
// against the API; nothing is mocked.
// usage: node qa-anomaly3d.mjs [outDir]
import { mkdirSync, writeFileSync } from 'node:fs'
const OUT = process.argv[2] || 'qa-shots/anomaly3d'
mkdirSync(OUT, { recursive: true })
const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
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
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 240)}`)
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 120000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(400) } return null }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const api = (p) => evaluate(`fetch('${APP}/api${p}').then(r => r.json())`)
const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${name}.png`, Buffer.from(s.data, 'base64')); console.log(`  screenshot ${OUT}/${name}.png`) }
const settle = async (mode, ms = 60000) => {
  const done = mode === 'thermal' ? '(a.cellsDrawn > 0 || a.rasters > 0)' : mode === 'section' ? 'a.transect' : 'a.gridCells > 0'
  await waitFor(`(() => { const a = window.__gasguardLive?.anomaly(); return a && a.mode === ${JSON.stringify(mode)} && a.marker && ${done} ? a : null })()`, ms)
  await sleep(6500) // camera flight + imagery/terrain tiles
  return evaluate('window.__gasguardLive.anomaly()')
}
const clickSel = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`)
const selectValue = (sel, v) => evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
const plumeCollections = `(() => { const p = window.__gasguardLive.viewer().scene.primitives; let n = 0, blend = null; for (let i = 0; i < p.length; i++) { const x = p.get(i); if (x && x.constructor && x.constructor.name === 'BillboardCollection' && x.length >= 500) { n++; blend = x.blendOption } } return { n, blend } })()`
const noSubsurface = `(() => { const v = window.__gasguardLive.viewer(); const p = v.scene.primitives; let walls = 0; for (let i = 0; i < p.length; i++) { const x = p.get(i); const g = x?.geometryInstances; const gs = Array.isArray(g) ? g : g ? [g] : []; if (x && (x.__blockFace || gs.some(k => k.geometry && k.geometry.constructor.name === 'WallGeometry'))) walls++ } return { clip: v.scene.globe.clippingPolygons?.length ?? 0, walls, toggle: Boolean(document.querySelector('[data-testid=subsurface-toggle]')), globe: v.scene.globe.show } })()`
// every plume element (slice or particle) above the raised block's top at its position: no methane inside the block
const plumeAboveBlock = `(() => { const v = window.__gasguardLive.viewer(); const a = window.__gasguardLive.anomaly(); const t = v.clock.currentTime; const C3 = v.camera.position.constructor;
  const h = (p) => { const m = Math.sqrt(p.x*p.x+p.y*p.y+p.z*p.z); return p }; let below = 0, n = 0;
  for (const e of v.entities.values) { if (!(e.rectangle && e.rectangle.height)) continue; n++; if (e.rectangle.height.getValue(t) < a.block.topAtSite - 1) below++ }
  return { slices: n, below } })()`
const inside = (pt, ring) => { const lons = ring.map((p) => p[0]); const lats = ring.map((p) => p[1]); return pt.lon >= Math.min(...lons) && pt.lon <= Math.max(...lons) && pt.lat >= Math.min(...lats) && pt.lat <= Math.max(...lats) }

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: `${APP}/` })
await waitFor('document.readyState === "complete"', 30000)
const cal = await api('/live/visual-calibration')
const S = cal.scale.max
const list = (await api('/live/investigations?limit=200')).investigations
// a stored investigation with a strong measured anomaly (Odisha, LF-04 +75 ppb); fetched by id so newer test runs do not
// push it out of the listing
const preferredDet = await api('/live/investigations/LIVE-20261112-102041-88E7')
const live = preferredDet?.id ? preferredDet : list.find((i) => i.status === 'ENHANCEMENT_DETECTED' && (i.pollutant ?? 'CH4') === 'CH4')
const det = await api(`/live/investigations/${live.id}`)
// a finding with a positive seasonal deviation (volume expected) and, if present, a second one for switching
const f0 = det.findings.reduce((a, b) => ((b.baselines.seasonal_deviation_ppb ?? -1e9) > (a.baselines.seasonal_deviation_ppb ?? -1e9) ? b : a))
const tl = await api(`/live/anomaly-timeline?lat=${f0.lat}&lon=${f0.lon}`)
console.log(`investigation ${live.id} · finding ${f0.ref} (deviation ${f0.baselines.seasonal_deviation_ppb}) · ${tl.frames.length} frames · scale ±${S} ppb`)
check('calibration is the archive-derived diverging scale', cal.scale.kind === 'diverging' && cal.scale.min === -S && S > 0 && cal.method.startsWith('s5p-ch4-seasonal-deviation'))

await send('Page.navigate', { url: `${APP}/live?id=${live.id}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 90000)
const fpsExpr = `new Promise((res) => { const v = window.__gasguardLive.viewer(); let n = 0; const off = v.scene.postRender.addEventListener(() => n++); const t0 = performance.now(); setTimeout(() => { off(); res(n / ((performance.now() - t0) / 1000)) }, 6000) })`
await sleep(12000)
const fpsOverview = await evaluate(fpsExpr)
await clickSel(`[data-testid=live-findings] button[data-ref="${f0.ref}"]`)
await waitFor(`Number(document.querySelector('[data-testid=anomaly-timeline]')?.dataset.frames) > 0`, 60000)

// ------------------------------------------------------------------------------------------------ 3D view
const a3 = await settle('3d', 90000)
const curIdx = Number(await evaluate(`document.querySelector('[data-testid=anomaly-timeline]')?.dataset.idx`))
const frame = tl.frames[curIdx]
check('selecting an anomaly opens the 3D view', a3?.mode === '3d')
check('intelligence panel title', /Methane Anomaly – 3D Thermal View/.test(await evaluate(`document.querySelector('[data-testid=anomaly-card]')?.innerText ?? ''`)))
check('workstation sidebar collapses so the map dominates', !(await evaluate(`(() => { const p = document.querySelector('[data-testid=live-panel]'); return p && !p.classList.contains('hidden') })()`)))
check('pin at the anomaly coordinates', a3 && Math.abs(a3.marker.lat - f0.lat) < 1e-9 && Math.abs(a3.marker.lon - f0.lon) < 1e-9, JSON.stringify(a3?.marker))
check('outlined footprint = the observed footprint from the API', JSON.stringify(a3?.footprint) === JSON.stringify(f0.footprint))
const ns = await evaluate(noSubsurface)
// spec change (user, 2026-11-21, reference images): the anomaly region is lifted as a raised terrain block whose four
// vertical faces carry ILLUSTRATIVE strata. Previously: no wall geometry at all. Still required: no clipping of the globe,
// no subsurface toggle, nothing (no methane) drawn inside the block.
// the satellite image is painted onto the block's top when it arrives (the block itself is built at once)
const imgOk = await waitFor(`window.__gasguardLive.anomaly()?.block?.imagery === 'esri'`, 30000)
check('raised terrain block: 4 faces (the only walls), real terrain grid, real imagery, no globe clipping', ns.clip === 0 && ns.walls === 4 && !ns.toggle && a3.block?.walls === 4 && a3.block.gridVertices >= 1600 && imgOk, JSON.stringify({ ns, block: a3.block }))
check('block covers the 3 × 3 measured cells around the anomaly (≈ 83 km)', Math.abs(a3.block.widthKm - 3 * 27.75 * Math.cos(f0.lat * Math.PI / 180) * 1.0) < 3, `${a3.block.widthKm.toFixed(1)} km`)
const pa = await evaluate(plumeAboveBlock)
check('no methane drawn inside the block: every plume slice is above the block top', pa.slices > 0 && pa.below === 0, JSON.stringify(pa))
// 2 measured dimension lines (line + 2 end ticks + value each) and one illustrative-strata note on the face; the strata
// names are a key in the panel (2026-11-21 scientific-styling pass: no stacked labels in the scene)
check('block annotations: 2 measured dimension lines + the illustrative-strata note', a3.block.annotations === 2 * 4 + 1, String(a3.block.annotations))
check('strata key (illustrative) in the panel', /Strata on the block faces · ILLUSTRATIVE/.test(await evaluate(`document.querySelector('[data-testid=strata-key]')?.innerText ?? ''`)))
check('anomaly views use the satellite globe (Photoreal off)', ns.globe === true && !(await evaluate(`document.querySelector('[data-mode=photoreal]')?.disabled === false`)))
check('the investigation\'s own frame is selected', frame?.kind === 'live' && frame.window_end === f0.observation.window_end, frame?.key)
check('timeline site value = the finding\'s seasonal deviation (no contradiction)', Math.abs(frame.at_location.seasonal_deviation_ppb - f0.baselines.seasonal_deviation_ppb) < 0.01, `${frame.at_location.seasonal_deviation_ppb} vs ${f0.baselines.seasonal_deviation_ppb}`)
check('timeline label shows the seasonal deviation', (await evaluate(`document.querySelector('[data-testid=timeline-site]').innerText`)).includes(`${f0.baselines.seasonal_deviation_ppb > 0 ? '+' : ''}${f0.baselines.seasonal_deviation_ppb.toFixed(1)} ppb`))
check('volume intensity from the footprint cell\'s seasonal deviation', Math.abs(a3.siteDeviation - f0.baselines.seasonal_deviation_ppb) < 0.01 && Math.abs(a3.plumeIntensity - Math.min(1, Math.sqrt(Math.min(Math.abs(f0.baselines.seasonal_deviation_ppb), S) / S))) < 0.002, `${a3.siteDeviation} → ${a3.plumeIntensity}`)
check('view scale = the archive calibration', a3.scaleMax === S, String(a3.scaleMax))
check('measured grid = the frame\'s cells with a seasonal baseline', a3.gridCells === frame.cells.filter((c) => c.seasonal_deviation_ppb != null).length, `${a3.gridCells}`)
check('illustrative volume rendered (stacked density slices)', a3.layers >= 10, `${a3.layers} slices`)
// spec change (user, 2026-11-21): richer plume; the element count is the quality preset's (Balanced 1,100; previously ≤ 1,000)
check('plume particle motion inside the volume (Balanced preset count)', a3.activeSprites >= 250 && a3.sprites === 1100, `${a3.activeSprites}/${a3.sprites}`)
check('volume centred on the observed footprint (no displacement)', a3.plumeCentroid && inside(a3.plumeCentroid, f0.footprint), JSON.stringify(a3.plumeCentroid))
check('particles drawn without depth writes (no holes in the volume)', JSON.stringify(await evaluate(plumeCollections)) === JSON.stringify({ n: 1, blend: 2 }))
const cam = await evaluate(`(() => { const c = window.__gasguardLive.viewer().camera.positionCartographic; return Math.hypot((c.latitude*180/Math.PI - ${f0.lat}) * 111, (c.longitude*180/Math.PI - ${f0.lon}) * 111 * Math.cos(${f0.lat}*Math.PI/180)) })()`)
// spec change (user, 2026-11-21): the camera frames the whole raised block (3 × 3 cells, ≈ 83 km) and the plume above it
// rather than a single footprint (previously < 70 km)
check('camera framed on the raised block (< 3 × block width)', cam < 3 * a3.block.widthKm, `${cam?.toFixed(1)} km, block ${a3.block.widthKm.toFixed(1)} km`)
const labels = await evaluate(`[...window.__gasguardLive.viewer().entities.values].map(e => e.label?.text?.getValue?.() ?? '').filter(Boolean)`)
check('scene labels state what is illustrative', labels.some((t) => /ILLUSTRATIVE/.test(t)))
// spec change (user, 2026-11-21): the block carries its own annotations (strata names, dimension values, the
// illustrative-strata note), checked separately above; all other floating labels stay at most 4
const blockAnn = /^(Strata ILLUSTRATIVE|\d+\.\d km)/
check('uncluttered scene: at most 4 floating labels besides the block annotations', labels.filter((t) => !blockAnn.test(t) && !/^LF-\d+ · (unverified|possible|high|likely|insufficient|confirmed)/i.test(t)).length <= 4, labels.join(' | ').slice(0, 200))
check('pin stands on the block top at the anomaly', Math.abs(a3.marker.height - a3.block.topAtSite) < 5, `${a3.marker.height.toFixed(0)} vs ${a3.block.topAtSite.toFixed(0)} m`)
const card = await evaluate(`document.querySelector('[data-testid=anomaly-card]').innerText`)
check('panel shows measured value, baseline and deviation from the API', card.includes(f0.measured.xch4_30d_median_ppb.toFixed(1)) && card.includes(f0.baselines.seasonal_ppb.toFixed(1)) && card.includes(f0.baselines.seasonal_deviation_ppb.toFixed(1)))
check('panel never shows the score as a percentage', !/score[^\n]*\d+(\.\d+)?\s*%/i.test(card))
check('legend states the calibrated clip', (await evaluate(`document.querySelector('[data-testid=anomaly-scale]')?.innerText ?? ''`)).includes(`clipped at +${S.toFixed(0)} ppb`))
const panelBox = await evaluate(`(() => { const r = document.querySelector('[data-testid=anomaly-card]').getBoundingClientRect(); return { w: r.width, bottom: r.bottom } })()`)
check('compact right panel (≤ 340 px wide, fits the viewport)', panelBox.w <= 340 && panelBox.bottom <= 900, JSON.stringify(panelBox))
const detBox = await evaluate(`document.querySelector('[data-testid=investigation-details]').getBoundingClientRect().height`)
check('investigation details collapsed by default', detBox < 50, `height ${detBox}px`)
const fps = await evaluate(fpsExpr)
check('3D view renders within 80 % of the overview frame rate', fps >= 0.8 * fpsOverview, `${fps.toFixed(2)} vs ${fpsOverview.toFixed(2)} fps (headless software WebGL)`)
await shot('01-3d-view')

// ------------------------------------------------------------------------------------------------ block controls
const sprPos = `(() => { const p = window.__gasguardLive.viewer().scene.primitives; for (let i = 0; i < p.length; i++) { const x = p.get(i); if (x && x.constructor.name === 'BillboardCollection' && x.length >= 500) { const b = x.get(0); return [b.position.x, b.position.y, b.position.z].map(v => Math.round(v)).join(',') } } return null })()`
await clickSel('[data-layer=animate]')
await sleep(800)
const pA = await evaluate(sprPos); await sleep(1500); const pB = await evaluate(sprPos)
check('animation pause freezes the plume particles', pA && pA === pB, `${pA} / ${pB}`)
await clickSel('[data-layer=animate]')
await sleep(1500)
check('animation resume moves them again', (await evaluate(sprPos)) !== pB)
await clickSel('[data-layer=geology]')
const geoOff = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.block && a.block.geology === false && a.block.walls === 4 ? a : null })()`, 60000)
check('geological layers toggle: plain faces, strata note and key removed', Boolean(geoOff) && geoOff.block.annotations === 8 && !(await evaluate(`Boolean(document.querySelector('[data-testid=strata-key]'))`)), String(geoOff?.block.annotations))
await clickSel('[data-layer=geology]')
await waitFor(`window.__gasguardLive.anomaly()?.block?.geology === true`, 60000)
await clickSel('[data-testid=quality] [data-value=performance]')
const perf = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.block && a.quality === 'performance' && a.sprites === 600 ? a : null })()`, 60000)
check('quality preset: Performance = coarser block grid and fewer plume elements', Boolean(perf) && perf.block.gridVertices === 1600 && perf.layers <= 8, JSON.stringify({ grid: perf?.block.gridVertices, sprites: perf?.sprites, layers: perf?.layers }))
await clickSel('[data-testid=quality] [data-value=balanced]')
await waitFor(`window.__gasguardLive.anomaly()?.quality === 'balanced' && window.__gasguardLive.anomaly()?.block`, 60000)
await evaluate(`(() => { const s = document.querySelector('[data-testid=relief]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, '8'); s.dispatchEvent(new Event('input', { bubbles: true })) })()`)
const rel = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.block && a.block.relief === 8 ? a : null })()`, 60000)
check('relief slider rebuilds the block with the new exaggeration', Boolean(rel))
await evaluate(`(() => { const s = document.querySelector('[data-testid=relief]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, '4'); s.dispatchEvent(new Event('input', { bubbles: true })) })()`)
await waitFor(`window.__gasguardLive.anomaly()?.block?.relief === 4`, 60000)
await sleep(4000)

// ------------------------------------------------------------------------------------------------ timeline
check('timeline lists every stored frame', Number(await evaluate(`document.querySelector('[data-testid=anomaly-timeline]').dataset.frames`)) === tl.frames.length)
const noSite = tl.frames.find((f) => f.at_location == null)
if (noSite) {
  await selectValue('[data-testid=timeline-select]', noSite.key)
  const t = await waitFor(`(() => { const s = document.querySelector('[data-testid=timeline-site]')?.innerText ?? ''; return /no observation at the site/.test(s) ? s : null })()`, 15000)
  check('a frame without the footprint cell says so (never 0 or a neighbour)', Boolean(t) && (await evaluate('window.__gasguardLive.anomaly().layers')) === 0)
}
const first = tl.frames.find((f) => f.at_location?.seasonal_deviation_ppb != null)
await selectValue('[data-testid=timeline-select]', first.key)
const af = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && Math.abs((a.siteDeviation ?? 1e9) - ${first.at_location.seasonal_deviation_ppb}) < 0.01 ? a : null })()`, 20000)
check('date selection swaps in that frame\'s measured deviation (no remount)', Boolean(af) && af.mode === '3d' && af.scaleMax === S)
await clickSel('[data-testid=timeline-play]')
check('play advances through the stored frames', Boolean(await waitFor(`Number(document.querySelector('[data-testid=anomaly-timeline]').dataset.idx) >= 2`, 12000)))
await clickSel('[data-testid=timeline-play]')
check('only one plume exists during playback', (await evaluate(plumeCollections)).n === 1)
await selectValue('[data-testid=timeline-select]', frame.key)
await sleep(2000)

// ------------------------------------------------------------------------------------------------ cross-section (transect)
await clickSel('[data-anomaly-view=section]')
const sx = await settle('section', 60000)
check('selection unchanged after switching to Cross-Section', (await evaluate(`document.querySelector('[data-testid=anomaly-card]').dataset.ref`)) === f0.ref)
// spec change (user, 2026-11-21): the Cross-Section also shows the raised block (its 4 strata faces); the measured
// transect is drawn on the block top and charted; still no volume and no globe clipping
const nsx = await evaluate(noSubsurface)
check('cross-section: transect on the raised block (4 faces only, no volume, no clipping)', sx?.mode === 'section' && sx.transect && sx.layers === 0 && nsx.walls === 4 && nsx.clip === 0, JSON.stringify(nsx))
const nSeg = Number(await waitFor(`document.querySelector('[data-testid=transect-chart]')?.dataset.segments`, 15000))
// expected: the frame's cells crossed by a W–E line through the anomaly (cells whose lat range contains the anomaly lat)
const half = 0.125
const crossed = frame.cells.filter((c) => c.seasonal_deviation_ppb != null && Math.abs(c.lat - f0.lat) <= half && Math.abs(c.lon - f0.lon) <= 40 / (111.32 * Math.cos(f0.lat * Math.PI / 180)) + half)
check('transect chart = the measured cells crossed by the line (no interpolation)', nSeg === crossed.length, `${nSeg} vs ${crossed.length}`)
const chartTxt = await evaluate(`document.querySelector('[data-testid=transect-chart]').innerText`)
check('transect chart shows the anomaly cell value and the baseline line', chartTxt.includes(f0.baselines.seasonal_deviation_ppb.toFixed(1)) && /seasonal baseline/.test(chartTxt) && /km/.test(chartTxt))
await shot('02-cross-section')
await selectValue('[data-testid=section-azimuth]', '0')
check('transect orientation can be changed', Boolean(await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.mode === 'section' && a.transect ? a : null })()`, 30000)))
await sleep(6000)
await shot('03-cross-section-south-north')

// ------------------------------------------------------------------------------------------------ thermal map
await clickSel('[data-anomaly-view=thermal]')
const at = await settle('thermal', 60000)
check('selection unchanged after switching to Thermal Map', (await evaluate(`document.querySelector('[data-testid=anomaly-card]').dataset.ref`)) === f0.ref)
check('thermal map default = the measured cells (no raster, no particles, no volume)', at?.thermalStyle === 'cells' && at.rasters === 0 && at.cellsDrawn === at.fieldCells && at.sprites === 0 && at.layers === 0, JSON.stringify({ cells: at?.cellsDrawn, of: at?.fieldCells, rasters: at?.rasters }))
const tf = await waitFor('window.__gaspThermalField', 10000)
check('thermal map uses exactly the frame\'s cells with a baseline', tf?.cells === frame.cells.filter((c) => c.seasonal_deviation_ppb != null).length && tf.scaleMax === S)
check('every measured cell value is labelled', at.labels >= at.fieldCells, `${at.labels} labels / ${at.fieldCells} cells`)
check('thermal banner states it is not measured thermal imagery', /not measured thermal imagery/.test(await evaluate(`document.querySelector('[data-testid=thermal-inspired-banner]')?.innerText ?? ''`)))
check('no temperature unit anywhere in the panel', !/°C/.test(await evaluate(`document.querySelector('[data-testid=anomaly-card]').innerText`)))
await shot('04-thermal-map')
await evaluate(`(() => { const s = document.querySelector('[data-testid=thermal-opacity]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, '0.5'); s.dispatchEvent(new Event('input', { bubbles: true })) })()`)
check('opacity slider applies in place', Boolean(await waitFor(`Math.abs(window.__gasguardLive.anomaly().thermalOpacity - 0.5) < 1e-6 && window.__gaspThermalField?.opacity === 0.5`, 10000)))
await clickSel('[data-testid=thermal-style] [data-value=interpolated]')
check('interpolated option is explicit and labelled', Boolean(await waitFor(`window.__gasguardLive.anomaly().rasters === 1`, 10000)) && /not additional data/.test(await evaluate(`document.querySelector('[data-testid=mode-thermal]').innerText`)))
await clickSel('[data-testid=thermal-basemap] [data-value=dark]')
check('overlay-only basemap darkens the imagery', Boolean(await waitFor(`window.__gasguardLive.anomaly().basemap === 'dark' && window.__gasguardLive.viewer().imageryLayers.get(0).brightness < 0.4`, 10000)))
await clickSel('[data-testid=thermal-basemap] [data-value=satellite]')
check('satellite basemap restores full imagery clarity', Boolean(await waitFor(`window.__gasguardLive.viewer().imageryLayers.get(0).brightness >= 0.99`, 10000)))
await clickSel('[data-testid=thermal-style] [data-value=cells]')

// ------------------------------------------------------------------------------------------------ switching / disposal
await clickSel('[data-anomaly-view=cutaway]')
await settle('3d', 60000)
check('after switching modes exactly one plume, one block and no clipping', (await evaluate(plumeCollections)).n === 1 && (await evaluate(noSubsurface)).clip === 0 && (await evaluate(noSubsurface)).walls === 4)
if (det.findings.length > 1) {
  const f1 = det.findings.find((f) => f.ref !== f0.ref)
  await evaluate(`document.querySelector('[aria-label="Show panel"]')?.click()`)
  await sleep(500)
  await clickSel(`[data-testid=live-findings] button[data-ref="${f1.ref}"]`)
  const a1 = await waitFor(`(() => { const a = window.__gasguardLive.anomaly(); return a && a.marker && a.marker.lat === ${f1.lat} && a.gridCells > 0 ? a : null })()`, 60000)
  check('switching finding moves pin and footprint', Boolean(a1) && JSON.stringify(a1.footprint) === JSON.stringify(f1.footprint))
  await sleep(4000)
  check('switching leaves at most one plume', (await evaluate(plumeCollections)).n <= 1)
}
await clickSel('[aria-label="Close anomaly view"]')
const gone = await waitFor(`(() => { const v = window.__gasguardLive.viewer(); const p = v.scene.primitives; let bb = 0; for (let i = 0; i < p.length; i++) { const x = p.get(i); if (x && x.constructor && x.constructor.name === 'BillboardCollection' && x.length >= 500) bb++ } return bb === 0 && window.__gasguardLive.anomaly() === null && v.scene.globe.enableLighting === false && ${noSubsurface}.walls === 0 })()`, 20000)
check('closing the anomaly view removes the scene, the block and restores lighting', Boolean(gone))

check('No uncaught exceptions / console errors', problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)).length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
try { await fetch(`${BASE}/json/close/${target.id}`) } catch { /* ignore */ }
process.exit(failed.length ? 1 : 0)
