// GasGuard AI — Workflow F (failure recovery) and report-snapshot browser QA (2026-11-27).
// Headless Chrome (CDP 9223) against the real backend. The backend is REALLY restarted mid-investigation (the process on
// 127.0.0.1:8001 is stopped and started again with qa-logs/start-detached.ps1), then the UI must show the persisted job
// as 'interrupted' (never a result) and Retry must run it again to a real terminal state.
// Part 2 attaches a 3D snapshot to a stored investigation's report, checks the PDF, and removes the snapshot again.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8001'
const OUT = 'D:/gas_gaurd_qoder/qa-evidence/persistence-2026-11-27'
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
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`)
}
const send = (method, params = {}) => { const id = nextId++; return new Promise((resolve, reject) => { const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 180000); pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result) }); ws.send(JSON.stringify({ id, method, params })) }) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed'); return r.result.value }
async function waitFor(expr, ms = 120000, every = 500) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(every) } return null }
async function clickSel(selector) {
  const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true })()`)
  if (!ok) throw new Error(`not found: ${selector}`)
}
async function clickText(text) { await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(n=>n.textContent.trim()===${JSON.stringify(text)}); b.click(); return true })()`) }
async function setSelect(selector, value) { await evaluate(`(() => { const s=document.querySelector(${JSON.stringify(selector)}); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change',{bubbles:true})); return s.value })()`) }
async function shot(name) { try { const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85, optimizeForSpeed: true }); writeFileSync(`${OUT}/${name}.jpg`, Buffer.from(data, 'base64')); log('screenshot', name) } catch (e) { log('screenshot failed', name, e.message) } }
const results = []
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { encoding: 'utf8' })
const apiUp = async () => { try { return (await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(3000) })).ok } catch { return false } }

await send('Page.enable'); await send('Runtime.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: APP, isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

// ------------------------------------------------------------ WORKFLOW F: real restart during a live investigation
await send('Page.navigate', { url: `${APP}/live` })
check('Live page mounts', await waitFor('Boolean(window.__gasguardLive?.viewer())', 60000))
let interruptedJob = null
for (const state of ['Tripura', 'Mizoram', 'Nagaland', 'Manipur']) {
  await clickText('State').catch(() => null)
  await setSelect('[data-testid=live-state]', state)
  await sleep(500)
  await clickSel('[data-testid=live-run]')
  // wait until a stage is actually running in the backend (real progress), then stop the API process
  const running = await waitFor(`[...document.querySelectorAll('[data-testid=live-steps] li')].some(li => li.dataset.stageState === 'running') && document.querySelector('[data-testid=live-cancel]') ? sessionStorage.getItem('gasguard.liveJob') : null`, 60000, 150)
  if (!running) { log('job finished before it could be interrupted:', state); continue }
  const stagesBefore = await evaluate(`[...document.querySelectorAll('[data-testid=live-steps] li')].map(li => li.dataset.stageState).join(',')`)
  log('job', running, 'stages', stagesBefore, '→ stopping the API')
  ps("Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8001 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -Confirm:$false }")
  await sleep(1500)
  check('API really stopped', !(await apiUp()))
  check('UI says the API is not responding (polling continues, no result shown)', await waitFor(`Boolean(document.querySelector('[data-testid=api-offline]')) && !document.querySelector('[data-testid=job-error]')`, 20000, 300))
  await shot('01-api-offline-during-investigation')
  ps('powershell -ExecutionPolicy Bypass -File D:\\gas_gaurd_qoder\\qa-logs\\start-detached.ps1')
  const back = await (async () => { for (let i = 0; i < 120; i++) { if (await apiUp()) return true; await sleep(1000) } return false })()
  check('API restarted', back)
  const st = await waitFor(`document.querySelector('[data-testid=job-error]')?.dataset.status`, 60000, 500)
  check('After the restart the job is reported as interrupted (not completed, no result)', st === 'interrupted', `status=${st}`)
  const errText = await evaluate(`document.querySelector('[data-testid=job-error]')?.innerText ?? ''`)
  check('Interrupted message says no result was stored and names the stage reached', /No result was stored/.test(errText) && /stage reached/.test(errText), errText.slice(0, 160))
  check('Interrupted stage is marked in the progress list', await evaluate(`[...document.querySelectorAll('[data-testid=live-steps] li')].some(li => li.dataset.stageState === 'interrupted')`))
  check('Retry button offered', await evaluate(`Boolean(document.querySelector('[data-testid=job-retry]'))`))
  const persisted = await fetch(`${API}/api/live/jobs/${running}`).then((r) => r.json())
  check('API returns the persisted job after the restart', persisted.status === 'interrupted' && persisted.persisted === true && persisted.result_id === null, JSON.stringify({ status: persisted.status, persisted: persisted.persisted }))
  await shot('02-interrupted-with-retry')
  interruptedJob = running
  // Retry runs the stored request again, as a new job linked to the interrupted one
  await clickSel('[data-testid=job-retry]')
  const newJob = await waitFor(`(() => { const j = sessionStorage.getItem('gasguard.liveJob'); return j && j !== ${JSON.stringify(running)} ? j : null })()`, 20000, 200)
  check('Retry starts a new job', Boolean(newJob), String(newJob))
  const done = await waitFor(`(() => { const r = document.querySelector('[data-testid=live-result]'); const e = document.querySelector('[data-testid=job-error]'); return !document.querySelector('[data-testid=live-cancel]') && (r || e) ? (r ? 'result:' + r.dataset.status : 'error:' + e.dataset.status) : null })()`, 240000, 1000)
  const nj = newJob ? await fetch(`${API}/api/live/jobs/${newJob}`).then((r) => r.json()) : {}
  check('Retried job reaches a real terminal state recorded by the backend', /^result:/.test(String(done)) && nj.status === 'completed' && nj.retry_of === running, `${done} · job ${nj.status} · retry_of ${nj.retry_of}`)
  await shot('03-after-retry')
  break
}
check('A running job was interrupted by a real restart (not finished before the stop)', Boolean(interruptedJob))

// ------------------------------------------------------------ WORKFLOW E addition: 3D snapshot into the PDF report
const INV = 'LIVE-20261112-102041-88E7'
await send('Page.navigate', { url: `${APP}/live?id=${INV}` })
await waitFor(`!!document.querySelector('[data-testid=live-findings] button')`, 90000)
await evaluate(`(document.querySelector('[aria-label="Show panel"]') || { click() {} }).click()`)
await clickSel('[data-testid=live-findings] button[data-ref="LF-04"]')
await waitFor(`document.querySelector('[data-testid=anomaly-card]')?.dataset.ref === 'LF-04' && window.__gasguardLive.anomaly()?.gridCells > 0 && window.__gasguardLive.anomaly()?.block?.imagery === 'esri'`, 180000, 1000)
await waitFor('window.__gasguardLive.viewer().scene.globe.tilesLoaded', 60000, 1000)
await sleep(6000) // camera flight (2 s) and slice textures settle
check('Snapshot button on the anomaly card', await evaluate(`Boolean(document.querySelector('[data-testid=snapshot]'))`))
await clickSel('[data-testid=snapshot]')
check('Snapshot saved', await waitFor(`document.querySelector('[data-testid=snapshot]')?.dataset.state === 'saved'`, 60000, 300))
const snaps = await fetch(`${API}/api/live/investigations/${INV}/snapshots`).then((r) => r.json())
const s3d = snaps.snapshots.find((s) => s.kind === '3d' && s.finding_ref === 'LF-04')
check('Snapshot stored as a JPEG of the rendered view', s3d && /\.jpg$/.test(s3d.file) && s3d.bytes > 20000, JSON.stringify(s3d ?? {}))
const pdf = Buffer.from(await fetch(`${API}/api/live/investigations/${INV}/report`).then((r) => r.arrayBuffer()))
writeFileSync(`${OUT}/report-with-3d-snapshot.pdf`, pdf)
check('Report regenerated as a PDF including the image', pdf.subarray(0, 4).toString() === '%PDF' && /\/Subtype\s*\/Image/.test(pdf.toString('latin1')), `${pdf.length} bytes`)
const del = await fetch(`${API}/api/live/investigations/${INV}/snapshots/3d/LF-04`, { method: 'DELETE' })
check('Snapshot removed again (stored investigation unchanged)', del.status === 200)

check('No uncaught exceptions / console errors (excluding network errors during the deliberate API stop)', problems.filter((p) => !/ERR_|net::|Failed to fetch|favicon|cesium\.com|arcgisonline|NetworkError|ECONNREFUSED|500 \(Internal|502|503|504/i.test(p)).length === 0, problems.slice(0, 3).join(' | '))
const passed = results.filter((r) => r.ok).length
console.log(`\nSUMMARY ${passed}/${results.length} passed`)
writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), results, problems }, null, 2))
await send('Target.closeTarget', { targetId: target.id }).catch(() => null)
process.exit(passed === results.length ? 0 : 1)
