import { writeFileSync } from 'node:fs'
const BASE='http://127.0.0.1:9223'
const pages=await fetch(BASE+'/json').then(r=>r.json())
const page=pages.find(p=>p.type==='page'&&p.url.includes('localhost:5176'))||pages.find(p=>p.type==='page')
const ws=new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=1;const pending=new Map()
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}}
const send=(method,params={})=>new Promise((res,rej)=>{const i=id++;pending.set(i,m=>m.error?rej(new Error(m.error.message)):res(m.result));ws.send(JSON.stringify({id:i,method,params}))})
const evalx=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||'eval');return r.result.value}
await send('Runtime.enable')
const get=()=>evalx(`(()=>{const v=window.__gaspViewer;const c=v.camera.positionCartographic;return {lon:c.longitude*180/Math.PI,lat:c.latitude*180/Math.PI,h:c.height,listeners:v.scene.preRender.numberOfListeners,renderMode:v.scene.requestRenderMode,canvas:[v.scene.canvas.width,v.scene.canvas.height]}})()`)
console.log('a',await get())
await new Promise(r=>setTimeout(r,3000))
console.log('b',await get())
await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:700,y:450,button:'none'})
await new Promise(r=>setTimeout(r,3000))
console.log('c',await get())
const {data}=await send('Page.captureScreenshot',{format:'png'})
writeFileSync('D:/gas_gaurd_qoder/qa-rot-debug.png',Buffer.from(data,'base64'))
ws.close()
