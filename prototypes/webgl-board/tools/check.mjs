// 아이패드 크기 터치 흉내로 동작을 확인한다. node tools/check.mjs <주소>   (서버: python3 -m http.server 3145 --directory dist)
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "./pw.mjs";
const url = process.argv[2] ?? "http://127.0.0.1:3145/moss-webgl-board.html", dir = new URL("../shots/", import.meta.url).pathname; mkdirSync(dir, { recursive: true });
const b = await chromium.launch({ channel: "chromium", args: ["--use-angle=metal", "--enable-gpu"] });
const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const p = await ctx.newPage(), cdp = await ctx.newCDPSession(p), errors = [];
p.on("pageerror", (e) => errors.push(String(e))); p.on("console", (m) => ["error", "warning"].includes(m.type()) && errors.push(m.text()));
const ev = (f, a) => p.evaluate(f, a), wait = (ms) => p.waitForTimeout(ms), shot = (n) => p.screenshot({ path: dir + n + ".png" });
const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
const cam = () => ev(() => __proto.cam());
const still = async () => { for (let i = 0; i < 80; i++) { await wait(100); if (!(await ev(() => __proto.running()))) return; } throw new Error("멈추지 않는다"); };
console.log("HTTP", (await p.goto(url)).status()); await p.waitForFunction(() => window.__proto); await still();
console.log("GPU", await ev(() => { const g = document.createElement("canvas").getContext("webgl2"), e = g.getExtension("WEBGL_debug_renderer_info"); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); }));
for (const mode of ["gl", "dom"]) {
  await p.tap(`[data-mode=${mode}]`); await p.tap("#fit"); await still(); assert.equal(await ev(() => __proto.mode()), mode); await shot(mode + "-far");
  const a = await cam(); await touch("touchStart", [[600, 400]]); for (let i = 1; i <= 10; i++) { await touch("touchMove", [[600 + i * 12, 400 + i * 5]]); await wait(16); } await touch("touchEnd", []);
  const c = await cam(); assert.ok(Math.abs(c.x - a.x - 120) < 1 && Math.abs(c.y - a.y - 50) < 1, "밀기"); await touch("touchStart", [[600, 400]]); await touch("touchMove", [[480, 350]]); await touch("touchEnd", []);
  await touch("touchStart", [[260, 330], [320, 330]]); for (let i = 1; i <= 24; i++) { await touch("touchMove", [[260 - i * 8, 330], [320 + i * 8, 330]]); await wait(16); } if (mode === "gl") await shot("gl-zooming"); await touch("touchEnd", []);
  const d = await cam(); assert.ok(d.s / c.s > 6, "확대 " + d.s / c.s); await still(); await shot(mode + "-near");
  const t = await ev(() => { const c = __proto.cam(), it = __proto.items().find((i) => { const x = (i.x + i.w / 2) * c.s + c.x, y = (i.y + i.h / 2) * c.s + c.y; return i.kind === "memo" && x > 200 && x < 900 && y > 130 && y < 700; }); return { i: __proto.items().indexOf(it), x: it.x, y: it.y, sx: (it.x + it.w / 2) * c.s + c.x, sy: (it.y + it.h / 2) * c.s + c.y }; });
  await touch("touchStart", [[t.sx, t.sy]]); await wait(480); for (let i = 1; i <= 8; i++) { await touch("touchMove", [[t.sx + i * 10, t.sy]]); await wait(16); } await shot(mode + "-drag"); await touch("touchEnd", []);
  const e = await ev((i) => { const t = __proto.items()[i]; return { x: t.x, y: t.y }; }, t.i), f = await cam();
  assert.ok(Math.abs((e.x - t.x) * f.s - 80) < 1 && Math.abs(e.y - t.y) < 1, "끌기"); assert.deepEqual(f, d, "끄는 동안 판은 그대로");
  await still(); console.log(mode, "밀기·확대·끌기 통과", JSON.stringify(await ev(() => __proto.stats())));
}
await p.tap("[data-mode=gl]"); await still(); const s0 = await ev(() => __proto.stats()); await wait(600); assert.equal((await ev(() => __proto.stats())).frame, s0.frame, "쉬는 동안 그리지 않는다");
await ev(() => __proto.lose()); await wait(900); await still(); const s1 = await ev(() => __proto.stats()); assert.ok(s1.losses === 1 && !s1.lost && s1.mb > 1 && !s1.error); await shot("gl-recovered"); console.log("컨텍스트 복구 통과", JSON.stringify(s1));
for (const n of [50, 1000]) { await p.tap(`[data-n="${n}"]`); await still(); await shot("gl-" + n);
  if (n === 1000) { for (let k = 0; k < 6; k++) for (const t of [1500, 1800, 2000, 2200, 2400, 2600, 2900, 3200, 3600]) { await ev((t) => __proto.path(t), t); await wait(30); } await still(); console.log("1000장", JSON.stringify(await ev(() => __proto.stats()))); } }
await p.tap('[data-n="200"]'); await still(); await p.tap("#auto"); await p.waitForFunction(() => window.__result, null, { timeout: 60000 }); await wait(300); await shot("result");
const r = await ev(() => __result); writeFileSync(dir + "chromium.json", JSON.stringify(r, null, 1)); for (const m of ["gl", "dom"]) console.log(m, JSON.stringify(r[m]));
await p.tap("#close"); for (const m of ["gl", "dom"]) { await p.tap(`[data-mode=${m}]`); await p.tap("#fit"); await still(); // 트랙패드: 쓸기는 밀기, ctrl+휠(오므리기)은 확대
  const a = await cam(); const wheel = (o) => ev((o) => document.getElementById("stage").dispatchEvent(new WheelEvent("wheel", { clientX: 600, clientY: 400, bubbles: true, cancelable: true, ...o })), o);
  await wheel({ deltaX: 30, deltaY: 50 }); const c = await cam(); assert.ok(Math.abs(a.x - c.x - 30) < 0.01 && Math.abs(a.y - c.y - 50) < 0.01); await wheel({ deltaY: -10, ctrlKey: true }); assert.ok(Math.abs((await cam()).s / c.s - Math.exp(0.1)) < 0.001); }
console.log("트랙패드 통과");
assert.deepEqual(errors, []); console.log("모두 통과"); await b.close();
