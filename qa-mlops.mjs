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
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false })
const reg = await api('/ml/registry')
const exps = (await api('/ml/experiments?limit=20')).experiments
const h2h = exps.find((e) => e.study === 'methane_v3_head_to_head')
const h2hFull = h2h ? await api(`/ml/experiments/${h2h.id}`) : null
await send('Page.navigate', { url: `${APP}/mlops` })
const n = await waitFor(`document.querySelectorAll('[data-testid=registry-table] tbody tr').length`, 30000)
check('registry table lists every registered model', n === reg.models.length, `${n} vs ${reg.models.length}`)
const st = await evaluate(`Object.fromEntries([...document.querySelectorAll('[data-testid=registry-table] tbody tr')].map(r => [r.dataset.model, r.dataset.status]))`)
check('every model status matches the API', reg.models.every((m) => st[`${m.name}-${m.version}`] === m.status))
const out = await waitFor(`document.querySelector('[data-testid=h2h-outcome]')?.innerText`, 20000)
check('head-to-head outcome matches the stored evaluation', Boolean(h2hFull) && out === `${h2hFull.outcome}.`, out)
const act = await evaluate(`document.querySelector('[data-testid=h2h] tr[data-row=active]')?.innerText`)
check('active model PR-AUC shown equals the stored value', Boolean(act) && act.includes(h2hFull.active.ap.toFixed(3)), act)
const gt = (await api('/ground-truth/status')).connectors
const rowsGt = await evaluate(`[...document.querySelectorAll('[data-testid=gt-connectors] tbody tr')].map(r => r.dataset.source)`)
check('all ground-truth connectors listed', gt.every((c) => rowsGt.includes(c.source)), rowsGt.join(','))
// credentialed connectors: unconfigured -> "needs KEY" and no count; configured -> the real stored count and its last successful run
for (const c of gt.filter((x) => x.credential)) {
  const row = await evaluate(`document.querySelector('[data-testid=gt-connectors] tr[data-source=${c.source}]')?.innerText ?? ''`)
  const ok = c.credential.configured
    ? row.includes(c.records.toLocaleString('en-IN')) && (c.last_successful_run ? /completed/.test(row) : true)
    : new RegExp(`needs ${c.credential.env}`).test(row)
  check(`${c.source}: credential state and record count match the API`, ok, row.replace(/\s+/g, ' ').slice(0, 90))
}
check('drift section shows the no-automatic-action principle', /never acted on automatically|not proof of model degradation/.test(await evaluate(`document.querySelector('[data-testid=mlops-page]').innerText`)))
check('No uncaught exceptions / console errors', problems.length === 0, problems.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
