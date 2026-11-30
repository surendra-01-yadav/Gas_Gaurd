// Live workstation: verification, plain summary, view modes, honest thermal/street states, live-only, archive banner.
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
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`CONSOLE: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`)
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 90000)
  pending.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval'); return r.result.value }
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* retry */ } await sleep(300) } return null }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const overflow = () => evaluate('({ sw: document.documentElement.scrollWidth, iw: innerWidth })')
const api = (p) => evaluate(`fetch('${APP}/api${p}').then(r => r.json())`)
const setInput = (sel, v) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const CITY_SELECT = `document.querySelector('[data-testid=city-select]')`
const findCityHit = `[...document.querySelectorAll('button')].find(b => /Coimbatore/.test(b.textContent) && /City \\/ town/.test(b.textContent))`

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: APP, isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 820, deviceScaleFactor: 1, mobile: false })

// newest stored investigation that has findings (created by this session's live runs)
const items = (await api('/live/investigations?limit=60')).investigations
const withF = items.find((i) => i.status === 'ENHANCEMENT_DETECTED')
const detail = await api(`/live/investigations/${withF.id}`)
await send('Page.navigate', { url: `${APP}/live?id=${withF.id}` })
const plain = await waitFor(`document.querySelector('[data-testid=plain-summary]')?.innerText`, 40000)
check('plain-language summary present and states what was measured', Boolean(plain) && /Sentinel-5P last observed/.test(plain) && /not independently establish/.test(plain), (plain ?? '').slice(0, 90))
const badge = await evaluate(`document.querySelector('[data-testid=plain-summary] [data-testid=class-badge]')?.dataset.class`)
check('overall verification badge matches the API', badge === (detail.verification.classification ?? 'none'), `${badge} vs ${detail.verification.classification}`)
check('no finding is labelled confirmed without an authoritative record', detail.findings.every((f) => f.verification.classification !== 'CONFIRMED_EMISSION'))
const vp = await waitFor(`document.querySelector('[data-testid=verification-panel]')?.dataset.class`, 15000)
check('selected finding shows its verification assessment', vp === detail.findings[0].verification.classification, vp)
const kinds = await evaluate(`[...document.querySelectorAll('[data-testid=evidence-table] tr')].map(r => r.dataset.kind)`)
check('evidence table separates direct, modelled, contextual and model-derived evidence', ['direct measurement', 'modelled', 'model-derived'].every((k) => kinds.includes(k)) && kinds.some((k) => k.startsWith('contextual')), kinds.join(' | '))
const sums = await evaluate(`document.querySelector('[data-testid=evidence-summary]')?.innerText`)
check('supporting / contradicting / missing evidence listed', /SUPPORTING/i.test(sums) && /CONTRADICTING/i.test(sums) && /MISSING/i.test(sums))
const pct = await evaluate(`document.querySelector('[data-testid=verification-panel]').innerText`)
check('no invented leak or verification percentage in the assessment', !/\d+(\.\d+)?\s*%\s*(leak|probab|confiden)/i.test(pct))
check('live-only: no history list on the workstation', await evaluate(`!document.body.innerText.includes('LIVE INVESTIGATIONS') && Boolean(document.querySelector('[data-testid=archive-pointer]'))`))
const st = await waitFor(`window.__gasguardLive ? window.__gasguardLive.state() : null`, 15000)
check('illustrative plume is off by default', st && st.plumeActive === false)
check('actual cell footprints drawn', st && st.cellEntities === detail.cells.filter((c) => c.value_ppb != null).length, `${st?.cellEntities}`)
await evaluate(`document.querySelector('[data-view=thermal]').click()`)
const tb = await waitFor(`document.querySelector('[data-testid=thermal-inspired-banner]')?.innerText`, 5000)
check('thermal-inspired mode is labelled as not measured thermal imagery', Boolean(tb) && tb.includes('Thermal-inspired anomaly visualisation — not measured thermal imagery'), tb)
check('thermal-inspired mode shows no temperature values', !/°C/.test(await evaluate(`document.querySelector('[data-testid=legend]')?.innerText ?? ''`)))
await evaluate(`document.querySelector('[data-view=context]').click()`)
const mode = await waitFor(`window.__gasguardLive.state().mode === 'street' ? 'street' : null`, 8000)
check('geographic context mode switches to the street basemap with outline footprints', mode === 'street')
const towns = await waitFor(`document.querySelector('[data-testid=context-towns]')?.innerText`, 15000)
check('context lists real nearby towns with districts', Boolean(towns) && /district/.test(towns), (towns ?? '').slice(0, 60))
const street = await waitFor(`document.querySelector('[data-testid=street-unavailable], [data-testid=street-imagery]')?.innerText`, 15000)
check('street imagery: honest unavailable state (no token configured)', Boolean(street) && /Not available/.test(street))
await evaluate(`document.querySelector('[data-testid=thermal-load]').click()`)
const th = await waitFor(`(document.querySelector('[data-testid=thermal-info]') || document.querySelector('[data-testid=thermal-unavailable]'))?.innerText`, 90000)
const thApi = await api(`/context/thermal?lat=${detail.findings[0].lat}&lon=${detail.findings[0].lon}`)
check('measured thermal: real Landsat scene with acquisition date, or an honest unavailable state', thApi.available ? /Landsat|LANDSAT/.test(th) && /acquired/.test(th) && /°C/.test(th) : /Unavailable/.test(th), (th ?? '').slice(0, 90))
if (thApi.available) {
  await evaluate(`document.querySelector('[data-testid=thermal-toggle]').click()`)
  const on = await waitFor(`window.__gasguardLive.state().thermalLayer === true && document.querySelector('[data-testid=measured-thermal-banner]') ? true : null`, 10000)
  check('measured thermal layer can be shown and is labelled measured', Boolean(on))
}
// an old investigation opened directly is marked as archived, never as a current detection
const old = (await api('/live/investigations?limit=200')).investigations.find((i) => Date.now() - Date.parse(i.created_at) > 7 * 3600 * 1000)
check('an old investigation exists to test the archive banner', Boolean(old))
if (old) {
  await send('Page.navigate', { url: `${APP}/live?id=${old.id}` })
  const ab = await waitFor(`document.querySelector('[data-testid=archived-banner]')?.innerText`, 30000)
  check('an old investigation opens with an "archive — not a current detection" banner', Boolean(ab) && /not a current detection/.test(ab))
}
await send('Page.navigate', { url: `${APP}/overview` })
const cur = await api('/live/current?hours=24')
const shown = await waitFor(`document.querySelector('[data-testid=overview-recent]') ? document.querySelectorAll('[data-testid=overview-recent] li').length : null`, 20000)
check('overview lists only current (24 h, not stale) live investigations', shown === Math.min(8, cur.investigations.length), `${shown} vs ${cur.investigations.length}`)
check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
