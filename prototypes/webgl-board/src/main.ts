import { domBoard } from "./dom";
import { glBoard } from "./gl";
import { FONT, PAPERS, makeScene, type Board, type Cam, type Item, type Scene } from "./scene";

type Mode = "gl" | "dom";
const NAME: Record<Mode, string> = { gl: "그래픽 칩", dom: "지금 방식 흉내" };
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $("stage"), hud = $("hud"), panel = $("panel");
const MIN = 0.05, MAX = 4, clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── 넣어 둔 그림과 글꼴 꺼내기 ──
const pack = JSON.parse($("pack").textContent!) as Record<string, string>; $("pack").remove();
const blob = (name: string, type: string) => { const b = atob(pack[name]), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); delete pack[name]; return new Blob([u], { type }); };
const papers = PAPERS.map((c) => blob(`text-${c}.webp`, "image/webp"));
const photos = Array.from({ length: 30 }, (_, i) => blob(`photo-${i}.jpg`, "image/jpeg"));
const cal = blob("calendar.jpg", "image/jpeg");
const urls = { papers: papers.map((b) => URL.createObjectURL(b)), photos: photos.map((b) => URL.createObjectURL(b)), cal: URL.createObjectURL(cal) };
const font = new FontFace(FONT, await blob("pen.woff2", "font/woff2").arrayBuffer());
document.fonts.add(await font.load());

const params = new URLSearchParams(location.search);
let mode: Mode = params.get("mode") === "dom" ? "dom" : "gl", count = Number(params.get("n")) || 200;
let scene: Scene, board: Board, cam: Cam = { x: 0, y: 0, s: 1 };

// ── 튕김 기록 ── 사파리가 페이지를 죽이면 pagehide 가 오지 않는다.
const KEY = "moss-webgl-proto";
const before = JSON.parse(sessionStorage.getItem(KEY) || "null") as { mode: Mode; count: number; testing: boolean } | null;
let testing = false;
const mark = () => sessionStorage.setItem(KEY, JSON.stringify({ mode, count, testing }));
addEventListener("pagehide", () => sessionStorage.removeItem(KEY)); addEventListener("pageshow", (e) => e.persisted && mark());

// ── 프레임 고리 ── 바뀐 것이 없으면 돌지 않는다.
let running = false, last = 0, dirty = true, touched = -1e9, kind: "pan" | "zoom" = "pan", script: ((ts: number) => void) | null = null, hudAt = 0, idleTimer = 0 as unknown as ReturnType<typeof setTimeout>;
let frames: { t: number; d: number }[] = []; let sink: number[] | null = null;
function kick() { dirty = true; if (!running) { running = true; last = 0; requestAnimationFrame(loop); } }
function move(k: "pan" | "zoom") { kind = k; touched = performance.now(); clearTimeout(idleTimer); idleTimer = setTimeout(kick, 160); kick(); }
function loop(ts: number) {
  if (last) { const d = ts - last; frames.push({ t: ts, d }); sink?.push(d); }
  last = ts; script?.(ts);
  const now = performance.now(), moving = script || now - touched < 150 ? kind : "idle";
  if (dirty || board.pending()) { dirty = false; board.render(cam, moving); }
  const go = script || sink || dirty || board.pending() || now - touched < 300;
  if (ts - hudAt > 250 || !go) { hudAt = ts; showHud(ts); }
  if (go) requestAnimationFrame(loop); else running = false;
}
function showHud(ts: number) {
  frames = frames.filter((f) => ts - f.t < 5000);
  const near = frames.filter((f) => ts - f.t < 1000), sum = near.reduce((a, f) => a + f.d, 0), mb = board.textureMB();
  hud.textContent = `${NAME[mode]} · 메모 ${count}장 · ${Math.round(cam.s * 100)}%\n초당 ${sum ? Math.round((near.length * 1000) / sum) : "–"}장 · 가장 느린 장면 ${frames.length ? Math.round(Math.max(...frames.map((f) => f.d))) : "–"}ms\n텍스처 추정 ${mb == null ? "잴 수 없음" : Math.round(mb) + "MB / 150MB"}`;
}

// ── 판 바꾸기 ──
function fit(): Cam { const [a, b, c, d] = scene.bounds, w = stage.clientWidth, h = stage.clientHeight, s = Math.min(w / (c - a), h / (d - b)); return { s, x: w / 2 - ((a + c) / 2) * s, y: h / 2 - ((b + d) / 2) * s }; }
function build(m: Mode) {
  board?.destroy(); mode = m; frames = [];
  board = m === "gl" ? glBoard(stage, scene, { papers, photos, cal }, kick) : domBoard(stage, scene, urls);
  for (const b of document.querySelectorAll<HTMLElement>("[data-mode]")) b.classList.toggle("on", b.dataset.mode === m);
  for (const b of document.querySelectorAll<HTMLElement>("[data-n]")) b.classList.toggle("on", Number(b.dataset.n) === count);
  mark(); kick();
}
function load(n: number) { count = n; scene = makeScene(n); cam = fit(); build(mode); }

// ── 손과 트랙패드 ── 실제 앱처럼 손가락은 0.4초 눌러야 메모를 든다. 마우스는 바로 든다.
const pts = new Map<number, { x: number; y: number }>();
let hold: { it: Item; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null, drag: { it: Item; dx: number; dy: number } | null = null, top: Item[] = [];
const world = (x: number, y: number) => ({ x: (x - cam.x) / cam.s, y: (y - cam.y) / cam.s });
function hit(x: number, y: number): Item | null {
  const p = world(x, y);
  for (const it of [...top].reverse().concat([...scene.items].reverse())) { const dx = p.x - it.x - it.w / 2, dy = p.y - it.y - it.h / 2, c = Math.cos(it.rot), s = Math.sin(it.rot); if (Math.abs(dx * c + dy * s) < it.w / 2 && Math.abs(dy * c - dx * s) < it.h / 2) return it; }
  return null;
}
function lift(it: Item, x: number, y: number) { const p = world(x, y); drag = { it, dx: p.x - it.x, dy: p.y - it.y }; top = [...top.filter((t) => t !== it), it]; board.moveItem(it, true); move("pan"); }
function dropAll() { if (hold) clearTimeout(hold.timer); hold = null; if (drag) { board.moveItem(drag.it, false); drag = null; move("pan"); } }
const geo = () => { const [a, b] = [...pts.values()]; return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) } : { x: a.x, y: a.y, d: 0 }; };
function zoomAt(f: number, x: number, y: number) { const s = clamp(cam.s * f, MIN, MAX); cam = { s, x: x - ((x - cam.x) * s) / cam.s, y: y - ((y - cam.y) * s) / cam.s }; move("zoom"); }
stage.addEventListener("pointerdown", (e) => {
  if (testing) return; stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size > 1) return dropAll();
  const it = hit(e.clientX, e.clientY); if (!it) return;
  if (e.pointerType === "touch") hold = { it, x: e.clientX, y: e.clientY, timer: setTimeout(() => { hold = null; lift(it, e.clientX, e.clientY); }, 400) };
  else lift(it, e.clientX, e.clientY);
});
stage.addEventListener("pointermove", (e) => {
  if (!pts.has(e.pointerId) || testing) return; const a = geo(); 
  if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) <= 8) return;
  if (hold) { clearTimeout(hold.timer); hold = null; }
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (drag) { const p = world(e.clientX, e.clientY); drag.it.x = p.x - drag.dx; drag.it.y = p.y - drag.dy; board.moveItem(drag.it, true); return move("pan"); }
  const b = geo(), s = a.d && b.d ? clamp((cam.s * b.d) / a.d, MIN, MAX) : cam.s;
  cam = { s, x: b.x - ((a.x - cam.x) * s) / cam.s, y: b.y - ((a.y - cam.y) * s) / cam.s }; move(pts.size > 1 ? "zoom" : "pan");
});
for (const t of ["pointerup", "pointercancel", "lostpointercapture"] as const) stage.addEventListener(t, (e) => { if (pts.delete(e.pointerId)) dropAll(); });
stage.addEventListener("wheel", (e) => {
  e.preventDefault(); if (testing) return; const u = e.deltaMode ? 16 : 1, dy = e.deltaY * u;
  if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-Math.sign(dy) * Math.min(Math.abs(dy), 10) / 100), e.clientX, e.clientY);
  else { cam = { ...cam, x: cam.x - e.deltaX * u, y: cam.y - dy }; move("pan"); }
}, { passive: false });
// 사파리 트랙패드 확대는 gesture 이벤트로 온다. 손가락 확대 때도 오므로 손가락이 닿아 있으면 넘긴다.
let g0 = 1; type GE = Event & { scale: number; clientX: number; clientY: number };
document.addEventListener("gesturestart", (e) => { e.preventDefault(); g0 = 1; });
document.addEventListener("gesturechange", (e) => { e.preventDefault(); const g = e as GE; if (!pts.size && !testing) zoomAt(g.scale / g0, g.clientX, g.clientY); g0 = g.scale; });
document.addEventListener("gestureend", (e) => e.preventDefault());
stage.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
addEventListener("resize", kick); document.addEventListener("visibilitychange", () => { last = 0; kick(); });

// ── 10초 자동 시험 ── 방식마다 5초. 같은 시각에 같은 자리를 본다.
const PHASES = [["멀리서 밀기", 1400], ["확대", 1100], ["가까이 밀기", 1400], ["축소", 1100]] as const, TOTAL = 5000, NEAR = 1;
function pathCam(t: number): { cam: Cam; phase: number } {
  const f = fit(), w = stage.clientWidth, h = stage.clientHeight, S = (x: number) => Math.sin(x * Math.PI * 2), ez = (x: number) => x * x * (3 - 2 * x);
  const mid = { x: (scene.bounds[0] + scene.bounds[2]) / 2 - 500, y: (scene.bounds[1] + scene.bounds[3]) / 2 - 300 };
  const zoom = (k: number): Cam => { const s = f.s * (NEAR / f.s) ** k, q = 1 - k, cx = mid.x * k + ((w / 2 - f.x) / f.s) * q, cy = mid.y * k + ((h / 2 - f.y) / f.s) * q; return { s, x: w / 2 - cx * s, y: h / 2 - cy * s }; };
  if (t < 1400) { const u = t / 1400; return { phase: 0, cam: { s: f.s, x: f.x + 260 * S(u * 2), y: f.y + 120 * S(u) } }; }
  if (t < 2500) return { phase: 1, cam: zoom(ez((t - 1400) / 1100)) };
  if (t < 3900) { const u = (t - 2500) / 1400, c = zoom(1); return { phase: 2, cam: { s: c.s, x: c.x + 1100 * S(u), y: c.y + 500 * S(u * 2) } }; }
  return { phase: 3, cam: zoom(1 - ez(Math.min(1, (t - 3900) / 1100))) };
}
type Stat = { fps: number; p95: number; worst: number; slow: number; n: number };
const stat = (d: number[]): Stat => { const s = [...d].sort((a, b) => a - b), sum = s.reduce((a, b) => a + b, 0); return { n: s.length, fps: (s.length * 1000) / (sum || 1), p95: s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] ?? 0, worst: s[s.length - 1] ?? 0, slow: s.filter((v) => v > 34).reduce((a, b) => a + b, 0) / 1000 }; };
async function runOne(m: Mode) {
  cam = fit(); build(m); await board.ready();
  for (let i = 0, calm = 0; i < 300 && calm < 6; i++) { await sleep(50); calm = running ? 0 : calm + 1; }
  await sleep(300);
  const byPhase: number[][] = PHASES.map(() => []); let t0 = 0, phase = 0;
  await new Promise<void>((end) => {
    script = (ts) => { if (!t0) t0 = ts; else byPhase[phase].push(frames[frames.length - 1].d); const t = ts - t0; if (t >= TOTAL) { script = null; end(); return; } const p = pathCam(t); phase = p.phase; cam = p.cam; kind = phase % 2 ? "zoom" : "pan"; dirty = true; };
    kick();
  });
  const stop = performance.now(); move("zoom"); await sleep(170); while (board.pending() && performance.now() - stop < 5000) await sleep(20);
  return { all: stat(byPhase.flat()), phases: byPhase.map(stat), settle: performance.now() - stop, mb: board.textureMB() };
}
async function autoTest(modes: Mode[] = ["gl", "dom"]) {
  if (testing) return; testing = true; dropAll(); pts.clear(); const back = mode; panel.hidden = true; document.body.classList.add("testing");
  const out: Partial<Record<Mode, Awaited<ReturnType<typeof runOne>>>> = {};
  try { for (const m of modes) { mode = m; mark(); out[m] = await runOne(m); } } finally { testing = false; script = null; document.body.classList.remove("testing"); }
  cam = fit(); build(modes.length > 1 ? back : mode);
  const result = { count, size: `${stage.clientWidth}x${stage.clientHeight}@${devicePixelRatio}`, ua: navigator.userAgent, ...out };
  (window as any).__result = result; (window as any).webkit?.messageHandlers?.proto?.postMessage(JSON.stringify(result));
  showResult(result);
}
function showResult(r: any) {
  const ms = (["gl", "dom"] as Mode[]).filter((m) => r[m]), cell = (f: (s: Stat, x: any) => string) => ms.map((m) => `<td>${f(r[m].all, r[m])}</td>`).join("");
  panel.innerHTML = `<h1>자동 시험 결과 · 메모 ${r.count}장</h1><table><tr><th></th>${ms.map((m) => `<th>${NAME[m]}</th>`).join("")}</tr>
  <tr class="big"><th>1초에 그린 장면<small>많을수록 부드럽다</small></th>${cell((s) => `${Math.round(s.fps)}`)}</tr>
  <tr class="big"><th>느린 편 장면<small>p95, 작을수록 좋다</small></th>${cell((s) => `${Math.round(s.p95)}ms`)}</tr>
  <tr class="big"><th>가장 느린 장면</th>${cell((s) => `${Math.round(s.worst)}ms`)}</tr>
  <tr class="big"><th>끊긴 시간<small>5초 가운데</small></th>${cell((s) => `${s.slow.toFixed(1)}초`)}</tr>
  ${PHASES.map(([n], i) => `<tr><th>${n} · 느린 편</th>${cell((_, x) => `${Math.round(x.phases[i].p95)}ms`)}</tr>`).join("")}
  </table><p>화면 ${r.size} · 「지금 방식 흉내」는 실제 앱 코드가 아닙니다.<br>이 화면을 찍어 보내 주세요.</p><button id="close">닫기</button>`;
  panel.hidden = false; $("close").onclick = () => (panel.hidden = true);
}

// ── 버튼 ──
for (const b of document.querySelectorAll<HTMLElement>("[data-mode]")) b.onclick = () => { if (!testing) build(b.dataset.mode as Mode); };
for (const b of document.querySelectorAll<HTMLElement>("[data-n]")) b.onclick = () => { if (!testing) load(Number(b.dataset.n)); };
$("auto").onclick = () => void autoTest(); $("fit").onclick = () => { if (!testing) { cam = fit(); move("pan"); } };
load(count);
if (before) { const n = $("crash"); n.hidden = false; n.textContent = `지난번에 「${NAME[before.mode]}」 · 메모 ${before.count}장${before.testing ? " 자동 시험" : ""} 도중 페이지가 튕겼습니다. 이 화면도 찍어 보내 주세요. (누르면 닫힘)`; n.onclick = () => (n.hidden = true); }
(window as any).__proto = { auto: autoTest, cam: () => cam, mode: () => mode, items: () => scene.items, running: () => running, stats: () => (board as any).stats?.() ?? null, lose: () => (board as any).lose(), path: (t: number) => { cam = pathCam(t).cam; kick(); } };
if (params.has("auto")) { await sleep(1000); void autoTest(params.get("auto") === "both" ? undefined : [params.get("auto") as Mode]); }
