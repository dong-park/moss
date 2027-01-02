// 그래픽 칩 방식. WebGL2 를 바로 쓴다. 텍스처를 언제 올리고 버리는지가 이 시험의 핵심이라 라이브러리에 맡기지 않았다.
import { CAL, FONT, PHOTO_NAT, TEXT_COLOR, type Board, type Cam, type Item, type Scene } from "./scene";

const BUDGET = 150 * 1048576;
const LODS = [64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048];
const UNITS = 8, FLOATS = 12;

type Page = { tex: WebGLTexture; w: number; h: number; cell: number; cols: number; free: number[]; tiles: Set<Tile>; used: number; pinned: boolean; bytes: number };
type Tile = { page: Page; slot: number; lod: number; u0: number; v0: number; u1: number; v1: number; src: Src };
type Src = {
  w: number; h: number; nat: number; base: number; tiles: Tile[]; fly: Set<number>; no: Set<number>; bad?: boolean; // no: 예산이 모자라 포기한 크기. 화면이 움직이면 다시 본다
  text?: { it: Item; x: number; y: number };
  img?: { blob: Blob; key: string; sx?: number; sy?: number; sw?: number; sh?: number };
};
type Want = { src: Src; lod: number; pri: number };

const WORKER = `let key="",full=null;
self.onmessage=async(e)=>{const{id,img,w,h}=e.data;try{
 let out;const o={resizeWidth:w,resizeHeight:h,resizeQuality:"high"};
 if(img.sw){ if(key!==img.key){full&&full.close();full=await createImageBitmap(img.blob);key=img.key} out=await createImageBitmap(full,img.sx,img.sy,img.sw,img.sh,o) }
 else if(img.drop){full&&full.close();full=null;key="";return}
 else out=await createImageBitmap(img.blob,o);
 self.postMessage({id,out},[out]);
}catch(err){self.postMessage({id,err:String(err)})}}`;

const QVS = `#version 300 es
precision highp float;
layout(location=0) in vec4 a; layout(location=1) in vec4 b; layout(location=2) in vec4 c;
uniform vec3 cam; uniform vec2 res; uniform float dpr;
out vec2 uv; out vec2 lp; flat out vec2 hs; flat out int ti; flat out float fe;
void main(){ vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1); vec2 l=(q*2.-1.)*a.zw;
 vec2 w=a.xy+vec2(l.x*b.x-l.y*b.y,l.x*b.y+l.y*b.x); vec2 p=(w*cam.z+cam.xy)*dpr;
 uv=mix(vec2(b.z,b.w),vec2(c.x,c.y),q); float k=cam.z*dpr; lp=l*k; hs=a.zw*k; ti=int(c.z); fe=c.w;
 gl_Position=vec4(p/res*2.-1.,0,1)*vec4(1,-1,1,1); }`;
const QFS = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D t[${UNITS}]; in vec2 uv; in vec2 lp; flat in vec2 hs; flat in int ti; flat in float fe; out vec4 o;
void main(){ vec4 c; ${Array.from({ length: UNITS }, (_, i) => `${i ? "else " : ""}if(ti==${i}) c=texture(t[${i}],uv);`).join(" ")}
 if(fe>.5){ vec2 d=hs-abs(lp); c*=clamp(min(d.x,d.y)+.5,0.,1.); } o=c; }`;
const SVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 p; layout(location=1) in vec2 n; layout(location=2) in vec3 e; layout(location=3) in vec3 col;
uniform vec3 cam; uniform vec2 res; uniform float dpr; out vec2 d; flat out float hw; out vec3 vc; flat out float al;
void main(){ float k=cam.z*dpr; float w=e.z*k; float cw=max(w,.5); al=w/cw; float r=cw+1.; 
 vec2 q=(p*cam.z+cam.xy)*dpr+n*r; d=e.xy*r; hw=cw; vc=col; gl_Position=vec4(q/res*2.-1.,0,1)*vec4(1,-1,1,1); }`;
const SFS = `#version 300 es
precision highp float; in vec2 d; flat in float hw; in vec3 vc; flat in float al; out vec4 o;
void main(){ float a=al*clamp(hw-length(d)+.5,0.,1.); o=vec4(vc*a,a); }`;

export function glBoard(stage: HTMLElement, scene: Scene, blobs: { papers: Blob[]; photos: Blob[]; cal: Blob }, kick: () => void): Board & { lose(): void; stats(): unknown } {
  let canvas!: HTMLCanvasElement, gl!: WebGL2RenderingContext;
  let qp: WebGLProgram, sp: WebGLProgram, qvao: WebGLVertexArrayObject, svao: WebGLVertexArrayObject, qbuf: WebGLBuffer;
  let U: Record<string, WebGLUniformLocation | null> = {};
  let pages: Page[] = [], bytes = 0, peak = 0, frame = 0, lost = false, dead = false, losses = 0, evicted = 0, uploads = 0, busy = false;
  const ranges: { first: number; count: number; box: number[] }[] = [];
  let inst = new Float32Array(4096 * FLOATS);

  // ── 그릴 것 ──
  const src = (w: number, h: number, nat: number, base: number, more: Partial<Src>): Src => ({ w, h, nat, base, tiles: [], fly: new Set(), no: new Set(), ...more });
  const papers = blobs.papers.map((blob, i) => src(957, 1021, 1021, 256, { img: { blob, key: "p" + i } }));
  const photos = blobs.photos.map((blob, i) => src(PHOTO_NAT.w, PHOTO_NAT.h, PHOTO_NAT.w, 128, { img: { blob, key: "f" + i } }));
  const calLevels = [1, 2, 4].map((n) => Array.from({ length: n * n }, (_, k) => {
    const sw = CAL.natW / n, sh = CAL.natH / n;
    return src(CAL.w / n, CAL.h / n, 1024, 1024, { img: { blob: blobs.cal, key: "cal", sx: (k % n) * sw, sy: Math.floor(k / n) * sh, sw, sh } });
  }));
  const texts = new Map<Item, Src>();
  for (const it of scene.items) if (it.kind === "memo") {
    const w = it.w - it.pad * 2 + 8, h = Math.min(it.h - it.pad * 2, it.lines.length * it.px * 1.15) + 8;
    texts.set(it, src(w, h, 2048, 64, { text: { it, x: it.pad - 4, y: it.pad - 4 } }));
  }
  const all = [...papers, ...photos, ...calLevels.flat(), ...texts.values()];
  const order = [...scene.items];
  let lifted: Item | null = null;

  // ── 그림 풀기(일꾼) ──
  let worker: Worker | null = null, seq = 0, dropTimer = 0 as unknown as ReturnType<typeof setTimeout>;
  const jobs = new Map<number, { src: Src; lod: number }>();
  const arrived: { src: Src; lod: number; bmp: ImageBitmap }[] = [];
  try {
    worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })));
    worker.onmessage = (e) => done(e.data.id, e.data.out, e.data.err);
  } catch { worker = null; }
  function done(id: number, bmp?: ImageBitmap, err?: string) {
    const j = jobs.get(id); jobs.delete(id);
    if (!j || dead || !bmp) { bmp?.close(); if (err) { console.warn("그림 풀기 실패", err); j && (j.src.bad = true); } return; }
    arrived.push({ ...j, bmp });
    clearTimeout(dropTimer); dropTimer = setTimeout(() => { if (!jobs.size) worker?.postMessage({ img: { drop: true } }); }, 1000); // 풀어 둔 4096px 원본(50MB)을 놓는다
    kick();
  }
  function decode(s: Src, lod: number) {
    const id = ++seq, [w, h] = dims(s, lod); jobs.set(id, { src: s, lod }); s.fly.add(lod);
    if (worker) worker.postMessage({ id, img: s.img, w, h });
    else { const i = s.img!, o: ImageBitmapOptions = { resizeWidth: w, resizeHeight: h, resizeQuality: "high" }; (i.sw ? createImageBitmap(i.blob, i.sx!, i.sy!, i.sw, i.sh!, o) : createImageBitmap(i.blob, o)).then((b) => done(id, b), (e) => done(id, undefined, String(e))); }
  }

  // ── 텍스처 ──
  const dims = (s: Src, lod: number): [number, number] => { const m = Math.min(lod, s.nat), k = m / Math.max(s.w, s.h); return [Math.max(1, Math.round(s.w * k)), Math.max(1, Math.round(s.h * k))]; };
  function dropPage(p: Page) { for (const t of p.tiles) t.src.tiles.splice(t.src.tiles.indexOf(t), 1); gl.deleteTexture(p.tex); bytes -= p.bytes; pages.splice(pages.indexOf(p), 1); evicted++; }
  function alloc(s: Src, lod: number, pinned: boolean): Tile | null {
    const [w, h] = dims(s, lod), own = lod >= 768;
    let p = own ? undefined : pages.find((p) => p.cell === lod && p.pinned === pinned && p.free.length);
    if (!p) {
      const cols = own ? 1 : lod <= 128 ? Math.floor(1024 / lod) : lod <= 256 ? Math.floor(1152 / lod) : 3;
      const pw = own ? w : cols * lod, ph = own ? h : cols * lod, need = pw * ph * 4;
      while (bytes + need > BUDGET) { let old: Page | null = null; for (const q of pages) if (!q.pinned && q.used < frame && (!old || q.used < old.used)) old = q; if (!old) return null; dropPage(old); }
      const tex = gl.createTexture()!; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, pw, ph);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      p = { tex, w: pw, h: ph, cell: own ? 0 : lod, cols, free: Array.from({ length: cols * cols }, (_, i) => cols * cols - 1 - i), tiles: new Set(), used: frame, pinned, bytes: need };
      pages.push(p); bytes += need; peak = Math.max(peak, bytes);
    }
    const slot = p.free.pop()!, x = own ? 0 : (slot % p.cols) * lod, y = own ? 0 : Math.floor(slot / p.cols) * lod;
    const t: Tile = { page: p, slot, lod, u0: (x + 0.5) / p.w, v0: (y + 0.5) / p.h, u1: (x + w - 0.5) / p.w, v1: (y + h - 0.5) / p.h, src: s };
    p.tiles.add(t); p.used = frame; s.tiles.push(t);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, p.tex);
    return t;
  }
  const put = (t: Tile, from: TexImageSource) => { const p = t.page; gl.texSubImage2D(gl.TEXTURE_2D, 0, p.cell ? (t.slot % p.cols) * p.cell : 0, p.cell ? Math.floor(t.slot / p.cols) * p.cell : 0, gl.RGBA, gl.UNSIGNED_BYTE, from); uploads++; };
  const pen = document.createElement("canvas"), pc = pen.getContext("2d", { willReadFrequently: true })!;
  function drawText(s: Src, lod: number): boolean {
    const t = alloc(s, lod, lod === s.base); if (!t) return false;
    const [w, h] = dims(s, lod), k = w / s.w, { it } = s.text!;
    pen.width = w; pen.height = h; pc.setTransform(k, 0, 0, k, 0, 0); pc.font = `${it.px}px ${FONT}`; pc.fillStyle = TEXT_COLOR; pc.textBaseline = "alphabetic";
    const m = pc.measureText("가"), a = m.fontBoundingBoxAscent, d = m.fontBoundingBoxDescent, lh = it.px * 1.15;
    it.lines.forEach((l, i) => pc.fillText(l, 4, 4 + i * lh + (lh - a - d) / 2 + a));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); put(t, pen); return true;
  }

  // ── 시작과 복구 ──
  function prog(v: string, f: string) {
    const p = gl.createProgram()!;
    for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]] as const) { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(p, sh); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) || "셰이더 오류"); return p;
  }
  function setup() {
    pages = []; bytes = 0; lost = false; for (const s of all) s.tiles = [], s.fly.clear(); jobs.clear(); while (arrived.length) arrived.pop()!.bmp.close();
    qp = prog(QVS, QFS); sp = prog(SVS, SFS); U = {};
    for (const [n, p] of [["q", qp], ["s", sp]] as const) for (const u of ["cam", "res", "dpr"]) U[n + u] = gl.getUniformLocation(p, u);
    gl.useProgram(qp); gl.uniform1iv(gl.getUniformLocation(qp, "t"), Int32Array.from({ length: UNITS }, (_, i) => i));
    qvao = gl.createVertexArray()!; qbuf = gl.createBuffer()!; gl.bindVertexArray(qvao);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); }
    // 펜 획은 텍스처가 아니라 선 모양 삼각형이다. 어느 배율에서도 선명하다.
    const v: number[] = [], ix: number[] = []; ranges.length = 0;
    for (const s of scene.strokes) {
      const P = s.pts, n = P.length / 2, c = [1, 3, 5].map((i) => parseInt(s.color.slice(i, i + 2), 16) / 255), first = ix.length, start = v.length / 10; let rows = 0;
      const row = (x: number, y: number, nx: number, ny: number, ox: number, oy: number, cap: number) => { for (const q of [-1, 1]) v.push(x, y, nx * q + ox, ny * q + oy, cap, q, s.width / 2, c[0], c[1], c[2]); rows++; };
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = P[b * 2] - P[a * 2], dy = P[b * 2 + 1] - P[a * 2 + 1], L = Math.hypot(dx, dy) || 1, tx = dx / L, ty = dy / L, x = P[i * 2], y = P[i * 2 + 1];
        if (i === 0) row(x, y, -ty, tx, -tx, -ty, -1);
        row(x, y, -ty, tx, 0, 0, 0);
        if (i === n - 1) row(x, y, -ty, tx, tx, ty, 1);
      }
      for (let i = 0; i < rows - 1; i++) { const k = start + i * 2; ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      ranges.push({ first, count: ix.length - first, box: s.box });
    }
    svao = gl.createVertexArray()!; gl.bindVertexArray(svao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(ix), gl.STATIC_DRAW);
    [[2, 0], [2, 8], [3, 16], [3, 28]].forEach(([n, o], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, o); });
    gl.bindVertexArray(null); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0.9373, 0.9412, 0.949, 1);
  }
  function mount() {
    canvas = document.createElement("canvas"); canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%"; stage.append(canvas);
    const g = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" });
    if (!g) throw new Error("이 브라우저는 WebGL2를 쓸 수 없습니다."); gl = g;
    const mine = canvas;
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (dead || mine !== canvas) return; lost = true; losses++;
      // 사파리가 되살려 주지 않으면 캔버스를 새로 만든다.
      const retry = () => { if (!lost || dead || mine !== canvas) return; if (document.hidden) { setTimeout(retry, 1000); return; } mine.remove(); mount(); kick(); }; setTimeout(retry, 1500); });
    canvas.addEventListener("webglcontextrestored", () => { if (dead || mine !== canvas) return; setup(); kick(); });
    setup();
  }
  mount();

  function pick(s: Src, need: number): Tile | null {
    let best: Tile | null = null, cost = 1e9;
    for (const t of s.tiles) { const k = Math.log2(Math.min(t.lod, s.nat) / need), c = k >= 0 ? k * 0.6 : -k; if (c < cost) cost = c, best = t; }
    return best;
  }

  let wants: Want[] = [];
  return {
    render(cam: Cam, moving) {
      if (lost || dead) return;
      frame++;
      const dpr = devicePixelRatio, W = Math.round(stage.clientWidth * dpr), H = Math.round(stage.clientHeight * dpr);
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      const l = -cam.x / cam.s, t = -cam.y / cam.s, r = l + stage.clientWidth / cam.s, b = t + stage.clientHeight / cam.s, mx = (l + r) / 2, my = (t + b) / 2, k = cam.s * dpr;
      wants = [];
      if (moving !== "idle") for (const s of all) s.no.clear();
      let n = 0; const batches: { start: number; texs: WebGLTexture[] }[] = [];
      const quad = (tile: Tile, cx: number, cy: number, hw: number, hh: number, c: number, s: number, feather: number) => {
        tile.page.used = frame;
        let cur = batches[batches.length - 1], u = cur ? cur.texs.indexOf(tile.page.tex) : -1;
        if (u < 0) { if (!cur || cur.texs.length === UNITS) batches.push((cur = { start: n, texs: [] })); u = cur.texs.push(tile.page.tex) - 1; }
        if ((n + 1) * FLOATS > inst.length) { const g = new Float32Array(inst.length * 2); g.set(inst); inst = g; }
        inst.set([cx, cy, hw, hh, c, s, tile.u0, tile.v0, tile.u1, tile.v1, u, feather], n++ * FLOATS);
      };
      const ask = (s: Src, worldMax: number, cx: number, cy: number): Tile | null => {
        const need = worldMax * k, have = pick(s, need);
        if (s.bad || (moving === "idle" && s.no.has(LODS.find((v) => v >= Math.min(need * 0.98, s.nat)) ?? 2048))) return have;
        const want = LODS.find((v) => v >= Math.min(need * 0.98, s.nat)) ?? 2048, lod = Math.max(want, s.base), pri = Math.hypot(cx - mx, cy - my);
        if (!have) wants.push({ src: s, lod: s.base, pri: pri - 1e7 });
        else if (!s.tiles.some((t) => t.lod === lod)) { const blur = need / have.lod; if (moving !== "zoom" || blur > 2.5) wants.push({ src: s, lod, pri }); }
        return have;
      };
      // 달력 배경
      const C = scene.cal; let calEnd = 0;
      if (C.x < r && C.x + C.w > l && C.y < b && C.y + C.h > t) {
        const lv = C.w * k <= 1100 ? 0 : C.w * k <= 2200 ? 1 : 2;
        for (const L of lv ? [0, lv] : [0]) { const g = 1 << L, tw = C.w / g, th = C.h / g;
          calLevels[L].forEach((s, i) => { const x = C.x + (i % g) * tw, y = C.y + Math.floor(i / g) * th; if (x > r || x + tw < l || y > b || y + th < t) return;
            const tile = s.tiles[0]; if (tile) quad(tile, x + tw / 2, y + th / 2, tw / 2, th / 2, 1, 0, L ? 0 : 1);
            else if (!s.bad && !s.fly.size && !(moving === "idle" && s.no.size) && (moving !== "zoom" || !L)) wants.push({ src: s, lod: 1024, pri: L ? 1e6 + Math.hypot(x + tw / 2 - mx, y + th / 2 - my) : -2e7 }); }); }
      }
      calEnd = n; const calBatches = batches.length;
      // 종이, 사진, 글자
      if (calEnd) batches.push({ start: n, texs: [] });
      for (const it of order) {
        if (it.x > r + 40 || it.x + it.w < l - 40 || it.y > b + 40 || it.y + it.h < t - 40) continue;
        const cx = it.x + it.w / 2, cy = it.y + it.h / 2, z = it === lifted ? 1.04 : 1, c = Math.cos(it.rot), s = Math.sin(it.rot);
        if (it.kind === "photo") { const q = ask(photos[it.photo], it.w, cx, cy); if (q) quad(q, cx, cy, (it.w / 2) * z, (it.h / 2) * z, c, s, 1); continue; }
        const q = ask(papers[it.paper], it.w, cx, cy); if (q) quad(q, cx, cy, (it.w / 2) * z, (it.h / 2) * z, c, s, 0);
        const ts = texts.get(it)!, tq = ask(ts, Math.max(ts.w, ts.h), cx, cy);
        if (tq) { const ox = (ts.text!.x + ts.w / 2 - it.w / 2) * z, oy = (ts.text!.y + ts.h / 2 - it.h / 2) * z; quad(tq, cx + ox * c - oy * s, cy + ox * s + oy * c, (ts.w / 2) * z, (ts.h / 2) * z, c, s, 0); }
      }
      // 그리기
      gl.viewport(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindBuffer(gl.ARRAY_BUFFER, qbuf); gl.bufferData(gl.ARRAY_BUFFER, inst.subarray(0, n * FLOATS), gl.DYNAMIC_DRAW);
      const run = (from: number, to: number) => {
        gl.useProgram(qp); gl.uniform3f(U.qcam, cam.x, cam.y, cam.s); gl.uniform2f(U.qres, W, H); gl.uniform1f(U.qdpr, dpr); gl.bindVertexArray(qvao); gl.bindBuffer(gl.ARRAY_BUFFER, qbuf);
        for (let i = from; i < to; i++) { const B = batches[i], end = batches[i + 1]?.start ?? n; if (end <= B.start) continue;
          B.texs.forEach((x, u) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, x); });
          for (let a = 0; a < 3; a++) gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS * 4, (B.start * FLOATS + a * 4) * 4);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, end - B.start); }
      };
      run(0, calBatches);
      gl.useProgram(sp); gl.uniform3f(U.scam, cam.x, cam.y, cam.s); gl.uniform2f(U.sres, W, H); gl.uniform1f(U.sdpr, dpr); gl.bindVertexArray(svao);
      for (let i = 0; i < ranges.length; i++) { const v = (j: number) => { const x = ranges[j].box; return x[0] < r && x[2] > l && x[1] < b && x[3] > t; }; if (!v(i)) continue; const a = ranges[i].first; while (i + 1 < ranges.length && v(i + 1)) i++; gl.drawElements(gl.TRIANGLES, ranges[i].first + ranges[i].count - a, gl.UNSIGNED_INT, a * 4); }
      run(calBatches, batches.length);
      gl.bindVertexArray(null);

      // 올리기: 움직이는 동안은 조금만, 멈추면 더 많이 한다.
      const until = performance.now() + (moving === "idle" ? 9 : moving === "pan" ? 3 : 1.5); let did = 0;
      while (arrived.length && (did === 0 || performance.now() < until)) {
        const a = arrived.shift()!; a.src.fly.delete(a.lod);
        if (!a.src.tiles.some((x) => x.lod === a.lod)) { const sw = a.src.img!.sw, tile = alloc(a.src, a.lod, a.lod === a.src.base && (!sw || sw === CAL.natW)); if (tile) { gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); put(tile, a.bmp); did++; } else a.src.no.add(a.lod); }
        a.bmp.close();
      }
      wants.sort((a, b) => a.pri - b.pri);
      const asked = new Set<string>();
      for (const w of wants) {
        if (w.src.img) { if (w.src.fly.has(w.lod) || jobs.size >= 4) continue; const key = w.src.img.key + w.lod + (w.src.img.sx ?? "") + (w.src.img.sy ?? "") + (w.src.img.sw ?? ""); if (asked.has(key)) continue; asked.add(key); decode(w.src, w.lod); continue; }
        if (did && performance.now() > until) continue;
        if (drawText(w.src, w.lod)) did++; else w.src.no.add(w.lod);
      }
      busy = did > 0 || jobs.size > 0 || arrived.length > 0 || (moving === "idle" && wants.length > 0);
    },
    pending: () => !lost && (busy || arrived.length > 0),
    moveItem(it, up) { if (up && lifted !== it) { order.splice(order.indexOf(it), 1); order.push(it); } lifted = up ? it : null; },
    textureMB: () => bytes / 1048576,
    async ready() {},
    destroy() { dead = true; worker?.terminate(); while (arrived.length) arrived.pop()!.bmp.close(); for (const p of pages) gl.deleteTexture(p.tex); gl.getExtension("WEBGL_lose_context")?.loseContext(); canvas.width = canvas.height = 1; canvas.remove(); },
    lose() { const x = gl.getExtension("WEBGL_lose_context")!; x.loseContext(); setTimeout(() => x.restoreContext(), 300); },
    stats: () => ({ mb: bytes / 1048576, peakMB: peak / 1048576, pages: pages.length, evicted, uploads, losses, lost, frame, error: lost ? 0 : gl.getError() }),
  };
}
