// usage: node drv.mjs <port> '<json steps>'
const port = process.argv[2]; const steps = JSON.parse(process.argv[3]);
const list = await (await fetch(`http://localhost:${port}/json`)).json();
const t = list.find(x => x.type === "page");
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params={}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({id:i, method, params})); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = async (expression) => { const r = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}); return r.result.result?.value ?? r.result.exceptionDetails?.exception?.description ?? r.result; };
await send("Emulation.setDeviceMetricsOverride", {width:1280,height:800,deviceScaleFactor:1,mobile:false});
const center = async (sel) => ev(`(()=>{const q=${JSON.stringify(sel)};let el=q.startsWith("text=")?[...document.querySelectorAll("button,[role],a,li,div,span,p,label")].reverse().find(e=>e.textContent.trim()===q.slice(5)&&e.offsetParent):(q.startsWith("has=")?[...document.querySelectorAll("button,[role],a,li,div,span")].reverse().find(e=>e.textContent.includes(q.slice(4))&&e.offsetParent):document.querySelector(q));if(!el)return null;el.scrollIntoView({block:"nearest",inline:"nearest"});const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
const click = async (x,y,count=1) => { await send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y,button:"none"});
  for (let c=1;c<=count;c++){ await send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",buttons:1,clickCount:c}); await send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",buttons:0,clickCount:c}); } };
for (const s of steps) {
  const [k, a, b, c] = s;
  if (k === "goto") { await send("Page.navigate", {url:a}); await sleep(b ?? 3000); }
  else if (k === "eval") console.log(JSON.stringify(await ev(a)));
  else if (k === "shot") { const r = await send("Page.captureScreenshot", {format:"png"}); (await import("fs")).writeFileSync(a, Buffer.from(r.result.data, "base64")); console.log("saved", a); }
  else if (k === "click" || k === "dbl" || k === "rclick") { let x=a,y=b; if (typeof a === "string") { const p = await center(a); if (!Array.isArray(p)) { console.log("NOTFOUND", a); continue; } [x,y]=p; }
    if (k==="rclick") { await send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y,button:"none"}); await send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"right",buttons:2,clickCount:1}); await send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"right",buttons:0,clickCount:1}); }
    else await click(x,y,k==="dbl"?2:1); await sleep(500); }
  else if (k === "drag") { const p=await center(a), q=await center(b); if(!p||!q){console.log("NOTFOUND drag");continue;}
    await send("Input.dispatchMouseEvent",{type:"mouseMoved",x:p[0],y:p[1],button:"none"}); await send("Input.dispatchMouseEvent",{type:"mousePressed",x:p[0],y:p[1],button:"left",buttons:1,clickCount:1});
    for (let i=1;i<=15;i++){ await send("Input.dispatchMouseEvent",{type:"mouseMoved",x:p[0]+(q[0]-p[0])*i/15,y:p[1]+(q[1]-p[1])*i/15,button:"left",buttons:1}); await sleep(20);} 
    await send("Input.dispatchMouseEvent",{type:"mouseReleased",x:q[0],y:q[1],button:"left",buttons:0,clickCount:1}); await sleep(600); }
  else if (k === "sleep") await sleep(a);
  else if (k === "key") { const codes={Enter:13,Escape:27,Backspace:8,Tab:9}; for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent", {type, key:a, code:a, windowsVirtualKeyCode: codes[a]??0, modifiers: b??0}); await sleep(300); }
  else if (k === "type") { await send("Input.insertText", {text:a}); await sleep(200); }
}
ws.close(); process.exit(0);
