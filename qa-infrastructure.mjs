// GasGuard AI — Workflow D (infrastructure) browser QA (2026-11-27). Headless Chrome (CDP 9223), real backend.
// NGPL register (PNGRB MIS) and CGD Geographical Areas (PNGRB monthly progress): table = API, search, filter, detail
// metadata with the source document, and the honest separation from methane evidence. Read-only.
import { mkdirSync, writeFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:9223'
const APP = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8001'
const OUT = 'D:/gas_gaurd_qoder/qa-evidence/infrastructure-2026-11-27'
mkdirSync(OUT, { recursive: true })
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
const send = (method, params = {}) => { const id = nextId++; return new Promise((resolve, reject) => { const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 120000); pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result) }); ws.send(JSON.stringify({ id, method, params })) }) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed'); return r.result.value }
async function waitFor(expr, ms = 60000, every = 400) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(every) } return null }
const setInput = (sel, v) => evaluate(`(() => { const i=document.querySelector(${JSON.stringify(sel)}); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input',{bubbles:true})); return i.value })()`)
const setSelect = (sel, v) => evaluate(`(() => { const s=document.querySelector(${JSON.stringify(sel)}); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('change',{bubbles:true})); return s.value })()`)
async function shot(name) { try { const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85 }); writeFileSync(`${OUT}/${name}.jpg`, Buffer.from(data, 'base64')) } catch { /* optional */ } }
const results = []
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const rowCount = `document.querySelectorAll('table tbody tr').length`

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

// ------------------------------------------------------------ NGPL register
const pipes = await fetch(`${API}/api/pipelines`).then((r) => r.json())
check('NGPL API returns the PNGRB register rows', pipes.rows.length >= 30, `${pipes.rows.length} rows`)
const fromCsv = pipes.rows.every((r) => r.source_document_id != null && r.page != null)
check('Every NGPL row carries its source document and page', fromCsv)
await send('Page.navigate', { url: `${APP}/ngpl` })
const n0 = await waitFor(`${rowCount} > 0 ? ${rowCount} : 0`, 60000)
check('NGPL table renders the register', n0 >= Math.min(pipes.rows.length, 25), `${n0} rendered of ${pipes.rows.length}`)
await shot('01-ngpl-register')
const term = pipes.rows.find((r) => /Dahej|Hazira/i.test(r.name))?.name.split(/[ -]/)[0] ?? 'GAIL'
await setInput('input[placeholder^="Search pipeline"]', term)
const n1 = await waitFor(`(() => { const n = ${rowCount}; return n > 0 && n < ${n0} ? n : 0 })()`, 10000)
const allMatch = await evaluate(`[...document.querySelectorAll('table tbody tr')].every(tr => tr.innerText.toLowerCase().includes(${JSON.stringify(term.toLowerCase())}))`)
check('NGPL search narrows to matching pipelines', n1 > 0 && allMatch, `"${term}" → ${n1} rows`)
await setInput('input[placeholder^="Search pipeline"]', '')
await waitFor(`${rowCount} === ${n0}`, 10000)
const entities = await evaluate(`[...document.querySelector('select[aria-label="Filter entity"]').options].map(o => o.value).filter(Boolean)`)
const ent = entities.find((e) => e === 'GAIL') ?? entities[0]
await setSelect('select[aria-label="Filter entity"]', ent)
const expectEnt = pipes.rows.filter((r) => r.entity === ent).length
const n2 = await waitFor(`(() => { const n = ${rowCount}; return n > 0 && n <= ${n0} ? n : 0 })()`, 10000)
check('NGPL entity filter matches the API rows of that entity', n2 === expectEnt, `${ent}: UI ${n2} vs API ${expectEnt}`)
await evaluate(`document.querySelector('table tbody tr').click()`)
const detail = await waitFor(`(() => { const t = document.body.innerText; return /source page|Source document|page \\d+/i.test(t) && /mmscmd|MMSCMD/i.test(t) ? t.length : 0 })()`, 10000)
check('NGPL row opens its metadata (capacity, utilisation, source page)', Boolean(detail))
await shot('02-ngpl-detail')
check('NGPL page states values are reproduced without estimation', /without estimation/i.test(await evaluate('document.body.innerText')))

// ------------------------------------------------------------ CGD Geographical Areas
const cgd = await fetch(`${API}/api/cgd?limit=500`).then((r) => r.json())
check('CGD API returns the PNGRB GA list', cgd.total >= 200 && cgd.rows.length > 0, `${cgd.total} GAs · period ${cgd.period_label}`)
await send('Page.navigate', { url: `${APP}/cgd` })
const g0 = await waitFor(`${rowCount} > 0 ? ${rowCount} : 0`, 60000)
check('CGD table renders', g0 > 0, `${g0} rows`)
const ga = cgd.rows.find((r) => r.name && r.name.length > 6)
const gaTerm = ga.name.split(/[ ,(]/)[0]
await setInput('input[placeholder^="Search GA"]', gaTerm)
const g1 = await waitFor(`(() => { const n = ${rowCount}; return n > 0 && n < ${g0} ? n : 0 })()`, 10000)
check('CGD search finds the GA', g1 > 0 && (await evaluate(`[...document.querySelectorAll('table tbody tr')].some(tr => tr.innerText.includes(${JSON.stringify(gaTerm)}))`)), `"${gaTerm}" → ${g1}`)
await setInput('input[placeholder^="Search GA"]', '')
const states = await evaluate(`[...document.querySelector('select[aria-label="Filter state"]').options].map(o => o.value).filter(Boolean)`)
await setSelect('select[aria-label="Filter state"]', states[0])
const g2 = await waitFor(`(() => { const n = ${rowCount}; return n > 0 ? n : 0 })()`, 10000)
const apiState = await fetch(`${API}/api/cgd?limit=500&state=${encodeURIComponent(states[0])}`).then((r) => r.json())
check('CGD state filter matches the API', g2 === Math.min(apiState.total, g2 > 0 ? apiState.rows.length : -1) || g2 === apiState.rows.length, `${states[0]}: UI ${g2} vs API ${apiState.rows.length}`)
await evaluate(`document.querySelector('table tbody tr').click()`)
const drawer = await waitFor(`(() => { const t = document.body.innerText; return /GA ID|Geographical Area|month/i.test(t) && /PNGRB/.test(t) ? 1 : 0 })()`, 15000)
check('CGD GA opens its record with PNGRB attribution', Boolean(drawer))
await shot('03-cgd-detail')

// ------------------------------------------------------------ separation from methane evidence (live workstation)
const loc = await fetch(`${API}/api/infrastructure/locations`).then((r) => r.json()).catch(() => null)
check('Infrastructure locations API answers (context layer, not methane evidence)', loc !== null)
check('No uncaught exceptions / console errors', problems.filter((p) => !/ERR_|net::|favicon|cesium\.com|arcgisonline/i.test(p)).length === 0, problems.slice(0, 3).join(' | '))
const passed = results.filter((r) => r.ok).length
console.log(`\nSUMMARY ${passed}/${results.length} passed`)
writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), results, problems }, null, 2))
await send('Target.closeTarget', { targetId: target.id }).catch(() => null)
process.exit(passed === results.length ? 0 : 1)
