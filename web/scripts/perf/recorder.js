/* 페이지 안에서 도는 기록기. measure.mjs 가 문서가 만들어질 때마다 넣는다. 앱 코드에는 없다. */
(() => {
  const css = localStorage.getItem("moss:perfCss");
  if (css) {
    document.addEventListener("DOMContentLoaded", () => {
      document.head.append(Object.assign(document.createElement("style"), { textContent: css }));
    });
  }
  let rec = null;
  let inputs = 0;
  const mark = () => { inputs++; };
  for (const t of ["wheel", "mousemove", "pointermove", "touchmove"]) {
    window.addEventListener(t, mark, { capture: true, passive: true });
  }
  const long = [];
  const loaf = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push([e.startTime, e.duration]); }).observe({ type: "longtask" });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      loaf.push({
        start: e.startTime, dur: e.duration, render: e.renderStart, style: e.styleAndLayoutStart,
        script: e.scripts.reduce((a, s) => a + s.duration, 0),
        forced: e.scripts.reduce((a, s) => a + s.forcedStyleAndLayoutDuration, 0),
      });
    }
  }).observe({ type: "long-animation-frame" });
  const tick = (ts) => {
    if (!rec) return;
    // [vsync 시각, 지금, 이 프레임에 온 입력 이벤트 수, (--track 이면) 배율]
    rec.frames.push(rec.track ? [ts, performance.now(), inputs, view().scale] : [ts, performance.now(), inputs]);
    inputs = 0;
    window.__perfTick?.(""); // measure.mjs 가 이 신호마다 다음 입력을 보낸다.
    requestAnimationFrame(tick);
  };
  const world = () => document.querySelector("[data-canvas-world]");
  const root = () => document.querySelector("[data-canvas-root]");
  const view = () => {
    const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([-\d.e]+)\)/.exec(world().style.transform);
    return { x: +m[1], y: +m[2], scale: +m[3] };
  };
  const wheel = (init) => root().dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }));
  window.__perf = {
    start(track) {
      long.length = 0;
      loaf.length = 0;
      rec = { track, frames: [], marks: {}, hidden: document.visibilityState !== "visible" };
      document.addEventListener("visibilitychange", () => { if (rec) rec.hidden = true; }, { once: true });
      requestAnimationFrame(tick);
    },
    mark(name) { rec.marks[name] = performance.now(); performance.mark(`moss-perf-${name}`); },
    async stop() {
      await new Promise((r) => setTimeout(r, 60)); // 늦게 오는 longtask 항목을 기다린다.
      const r = rec;
      rec = null;
      return { frames: r.frames, marks: r.marks, hidden: r.hidden, long: [...long], loaf: [...loaf] };
    },
    view,
    /** --verify: 카드와 판이 움직인 범위를 모은다. */
    watch() {
      const box = new Map();
      const see = (el) => {
        const id = el.dataset.cardId ?? "판";
        const v = el.dataset.cardId
          ? { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: parseFloat(el.style.width) }
          : { ...view(),획: document.querySelectorAll("[data-wall-stroke]").length };
        const b = box.get(id) ?? {};
        for (const [k, n] of Object.entries(v)) b[k] = [Math.min(b[k]?.[0] ?? n, n), Math.max(b[k]?.[1] ?? n, n)];
        box.set(id, b);
      };
      world().querySelectorAll('[data-card-id^="t-"]').forEach(see);
      see(world());
      const mo = new MutationObserver((l) => l.forEach((m) => { if (m.target === world() || m.target.dataset?.cardId?.startsWith("t-")) see(m.target); }));
      mo.observe(world(), { attributes: true, attributeFilter: ["style"], subtree: true });
      window.__perf.travel = () => {
        mo.disconnect();
        see(world());
        const out = {};
        for (const [id, b] of box) for (const [k, [lo, hi]] of Object.entries(b)) {
          if (hi - lo > 0.01) (out[id] ??= {})[k] = +(hi - lo).toFixed(2);
        }
        return out;
      };
    },
    /** 월드 좌표 (cx, cy) 를 캔버스 가운데에 두고 배율을 맞춘다. 앱의 휠 처리로만 움직인다. */
    async setView({ scale, cx, cy }) {
      const rect = root().getBoundingClientRect();
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      for (let i = 0; i < 400; i++) {
        const d = -100 * Math.log(scale / view().scale);
        if (Math.abs(d) < 0.01) break;
        wheel({ ctrlKey: true, deltaY: Math.max(-10, Math.min(10, d)), clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
        await frame();
      }
      const v = view();
      wheel({ deltaX: v.x + cx * v.scale - rect.width / 2, deltaY: v.y + cy * v.scale - rect.height / 2 });
      await frame();
      await frame();
      return view();
    },
    rect(sel) {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    },
  };
})();
