// Workspace / compare / timeline / dashboard / evidence ledger: real rendering, filters, no overflow, no console errors.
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
const setSelect = (sel, v) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
const overflow = () => evaluate('({ sw: document.documentElement.scrollWidth, iw: innerWidth })')

await send('Page.enable')
await send('DOMStorage.enable').catch(() => null)
await send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: APP, isLocalStorage: true }, key: 'gasguard_origin', value: 'qa' }).catch(() => null)
await send('Runtime.enable')
for (const [w, h, label] of [[1366, 800, 'desktop'], [375, 812, 'mobile']]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768 })
  await send('Page.navigate', { url: `${APP}/workspace` })
  const rowsN = await waitFor(`document.querySelectorAll('[data-testid=workspace-table] tbody tr').length`)
  check(`[${label}] workspace lists investigations`, rowsN > 0, `rows=${rowsN}`)
  const o = await overflow()
  check(`[${label}] workspace: no page-level horizontal overflow`, o.sw <= o.iw + 1, JSON.stringify(o))
  if (label === 'desktop') {
    await setSelect('select[aria-label=Pipeline]', 'live')
    await sleep(1500)
    const kinds = await evaluate(`[...document.querySelectorAll('[data-testid=workspace-table] tbody tr')].map(r => r.dataset.kind)`)
    check('workspace: pipeline filter shows only live rows', kinds.length > 0 && kinds.every((k) => k === 'live'), `${kinds.length} rows`)
    await setSelect('[data-testid=workspace-status]', 'LIVE_DATA_UNAVAILABLE')
    await sleep(1500)
    const st = await evaluate(`[...document.querySelectorAll('[data-testid=workspace-table] tbody tr')].map(r => r.innerText).every(t => /Live data unavailable/.test(t))`)
    check('workspace: status filter applied', st)
    await setSelect('[data-testid=workspace-status]', 'ANOMALY_DETECTED')
    await sleep(1500)
    await evaluate(`[...document.querySelectorAll('[data-testid=workspace-table] tbody input[type=checkbox]')].slice(0, 2).forEach(b => b.click())`)
    await sleep(300)
    await evaluate(`document.querySelector('[data-testid=workspace-compare]').click()`)
    const cmp = await waitFor(`document.querySelector('[data-testid=compare-table]') && document.querySelectorAll('[data-testid=compare-table] thead th').length`)
    check('compare: table for 2 investigations', cmp === 3, `columns=${cmp}`)
    const cav = await evaluate(`document.querySelector('[data-testid=compare-caveats]')?.innerText ?? ''`)
    check('compare: caveat about emissions vs concentration shown', /not, by itself, evidence/.test(cav))
    check('compare: map drawn', await evaluate(`Boolean(document.querySelector('[data-testid=compare-map] circle, [data-testid=compare-map] line'))`))
    await send('Page.navigate', { url: `${APP}/timeline?lat=23.02&lon=72.57&r=60` })
    const tl = await waitFor(`document.querySelectorAll('[data-testid=timeline-table] tbody tr').length`)
    check('timeline: events listed for Ahmedabad', tl > 0, `events=${tl}`)
    const dates = await evaluate(`[...document.querySelectorAll('[data-testid=timeline-table] tbody tr td:first-child')].map(td => td.innerText)`)
    check('timeline: chronological', JSON.stringify(dates) === JSON.stringify([...dates].sort()))
    check('timeline: persistence caveat', /do not establish a continuous/.test(await evaluate(`document.querySelector('[data-testid=timeline-assessment]').innerText`)))
  }
  await send('Page.navigate', { url: `${APP}/dashboard` })
  const tot = await waitFor(`document.querySelector('[data-testid=dashboard-totals]')?.innerText`)
  const api = await evaluate(`fetch('/api/workspace/dashboard').then(r => r.json()).then(d => d.totals.investigations)`)
  check(`[${label}] dashboard: total matches API record count`, Boolean(tot) && tot.includes(String(api)), `api=${api}`)
  const o2 = await overflow()
  check(`[${label}] dashboard: no page-level horizontal overflow`, o2.sw <= o2.iw + 1, JSON.stringify(o2))
}
// evidence ledger on a live investigation with findings
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, deviceScaleFactor: 1, mobile: false })
const withF = await evaluate(`fetch('${APP}/api/live/investigations?limit=60').then(r => r.json()).then(d => d.investigations.find(i => i.status === 'ENHANCEMENT_DETECTED')?.id)`)
await send('Page.navigate', { url: `${APP}/live?id=${withF}` })
const led = await waitFor(`(() => { const el = document.querySelector('[data-testid=evidence-ledger]'); return el && !/checking…/.test(el.innerText) ? el.innerText : null })()`, 60000)
check('evidence ledger: items with independence labels', Boolean(led) && /SATELLITE INPUT/.test(led) && /TROPOMI-DERIVED \(not independent\)/.test(led) && /MODEL OUTPUT/.test(led), (led ?? '').slice(0, 60))
check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
