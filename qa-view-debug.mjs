const pages=await fetch('http://127.0.0.1:9223/json').then(r=>r.json())
const page=pages.find(p=>p.type==='page'&&p.url.includes('localhost:5176'))||pages.find(p=>p.type==='page')
const ws=new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=1;const pending=new Map()
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}}
const send=(method,params={})=>new Promise((res,rej)=>{const i=id++;pending.set(i,m=>m.error?rej(new Error(m.error.message)):res(m.result));ws.send(JSON.stringify({id:i,method,params}))})
const evalx=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true});return r.result.value}
await send('Runtime.enable')
console.log(await evalx(`({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,canvas:[document.querySelector('canvas')?.width,document.querySelector('canvas')?.clientWidth]})`))
await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
await new Promise(r=>setTimeout(r,1000))
console.log(await evalx(`({w:innerWidth,h:innerHeight,canvas:[document.querySelector('canvas')?.width,document.querySelector('canvas')?.clientWidth]})`))
ws.close()
