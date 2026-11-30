const pages=await fetch('http://127.0.0.1:9223/json').then(r=>r.json())
const page=pages.filter(p=>p.type==='page').slice(-1)[0]
console.log('target',page.url,page.id)
const ws=new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=1;const pending=new Map()
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}}
const send=(method,params={})=>new Promise((res,rej)=>{const i=id++;pending.set(i,m=>m.error?rej(new Error(m.error.message)):res(m.result));ws.send(JSON.stringify({id:i,method,params}))})
const evalx=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});return r.result?.value??r}
await send('Runtime.enable')
console.log('url',await evalx('location.href'))
console.log('viewer',await evalx('Boolean(window.__gaspViewer)'))
console.log('w',await evalx('innerWidth'))
ws.close()
