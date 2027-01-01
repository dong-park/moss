/** 측정 동작. 입력은 모두 CDP Input 으로 보내 실제 마우스·휠·손가락과 같은 길을 지난다. */
import { sleep } from "./chrome.mjs";

/**
 * ms 동안 fn(t: 0~1) 을 부른다. 답을 기다리지 않는다 — 실제 기기도 앱이 느리다고 멈추지 않는다.
 * hz 가 "frame" 이면 그려진 프레임마다 한 번 부른다. 크롬은 휠·마우스·터치 이동을 한 프레임에 한 번으로 묶어
 * 주는데, 디버거가 붙으면 이 묶기를 끈다(main_thread_event_queue.cc 의 needs_unbuffered_input_for_debugger_).
 * 그래서 묶인 것과 같은 횟수로 직접 맞춘다. 자리는 시각으로 정하므로 프레임이 밀리면 그만큼 크게 건너뛴다.
 */
async function pump(page, ms, hz, fn) {
  const t0 = performance.now();
  const sent = [];
  if (hz === "frame") {
    await new Promise((resolve) => {
      const off = page.onTick(() => {
        const t = Math.min(1, (performance.now() - t0) / ms);
        sent.push(fn(t));
        if (t === 1) { off(); resolve(); }
      });
    });
  } else {
    const n = Math.round((ms * hz) / 1000);
    for (let i = 1; i <= n; i++) {
      const wait = t0 + (i * 1000) / hz - performance.now();
      if (wait > 0) await sleep(wait);
      sent.push(fn(i / n));
    }
  }
  await Promise.all(sent);
}
/** 0 → 1 → 0. 가운데에서 되돌아와 판이 처음 자리로 온다. */
const there = (t) => (1 - Math.cos(2 * Math.PI * t)) / 2;

const SECONDS = 2400;

const mouse = (page, type, x, y, extra = {}) =>
  page.send("Input.dispatchMouseEvent", { type, x, y, pointerType: "mouse", ...extra });
const down = (page, x, y, extra) => mouse(page, "mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1, ...extra });
const up = (page, x, y, extra) => mouse(page, "mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1, ...extra });
const drag = (page, x, y) => mouse(page, "mouseMoved", x, y, { button: "left", buttons: 1 });
const wheel = (page, x, y, deltaX, deltaY, modifiers = 0) => mouse(page, "mouseWheel", x, y, { deltaX, deltaY, modifiers });
const CTRL = 2;
const SHIFT = 8;
const META = 4;
const touch = (page, type, pts) =>
  page.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
const key = async (page, k, code, vk, modifiers = 0) => {
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const rect = async (page, sel) => {
  const r = await page.evaluate((s) => window.__perf.rect(s), sel);
  if (!r) throw new Error(`화면에 없다: ${sel}`);
  return r;
};
const mid = (r) => [r.x + r.w / 2, r.y + r.h / 2];
const mark = (page, n) => page.evaluate((x) => window.__perf.mark(x), n);
/** 시작점에서 출발해 타원을 돌고 시작점으로 돌아온다 — 되풀이해도 판이 그대로다. */
const loop = (t, ax, ay) => [ax * Math.sin(2 * Math.PI * t), ay * (1 - Math.cos(2 * Math.PI * t)) / 2];
const click = async (page, x, y, modifiers = 0) => { await down(page, x, y, { modifiers }); await up(page, x, y, { modifiers }); };
const clearSelection = async (page, c) => { await click(page, c.w / 2, c.h * 0.72); await sleep(60); };

async function mouseDrag(page, c, [x, y], ax, ay) {
  await mouse(page, "mouseMoved", x, y);
  await down(page, x, y);
  await mark(page, "in");
  await pump(page, SECONDS, c.hz, (t) => { const [dx, dy] = loop(t, ax, ay); return drag(page, x + dx, y + dy); });
  await mark(page, "out");
  await up(page, x, y);
}

/** c = { w, h, view: "work"|"fit" }. before 는 기록 밖에서, run 은 기록 안에서 돈다. run 이 in/out 을 찍는다. */
export const ACTIONS = {
  idle: {
    label: "가만히 두기(기준)",
    async run(page) { await mark(page, "in"); await sleep(1500); await mark(page, "out"); },
  },
  pan: {
    label: "트랙패드식 밀기",
    async before(page, c) { await mouse(page, "mouseMoved", c.w / 2, c.h * 0.72); },
    async run(page, c) {
      await mark(page, "in");
      // 앞 절반은 오른쪽 아래로, 뒤 절반은 되돌아온다. 가장 빠를 때 1초에 약 2900px 이다.
      let at = 0;
      await pump(page, SECONDS, c.hz, (t) => {
        const d = 2200 * there(t) - at;
        at += d;
        return wheel(page, c.w / 2, c.h * 0.72, d, d * 0.6);
      });
      await mark(page, "out");
    },
  },
  pinch: {
    label: "핀치식 확대",
    async before(page, c) { await mouse(page, "mouseMoved", c.w / 2, c.h / 2); },
    async run(page, c) {
      const dir = c.view === "fit" ? -1 : 1; // 100% 에서는 줄였다 키우고, 전체 보기에서는 키웠다 줄인다.
      await mark(page, "in");
      let at = 0;
      await pump(page, SECONDS, c.hz, (t) => {
        const d = 124 * dir * there(t) - at; // 배율이 약 3.5배까지 바뀐다.
        at += d;
        return wheel(page, c.w / 2, c.h / 2, 0, d, CTRL);
      });
      await mark(page, "out");
    },
  },
  wheelzoom: {
    label: "마우스 휠 확대",
    async before(page, c) { await mouse(page, "mouseMoved", c.w / 2, c.h / 2); },
    async run(page, c) {
      const dir = c.view === "fit" ? -1 : 1;
      await mark(page, "in");
      await pump(page, SECONDS, 10, (t) => wheel(page, c.w / 2, c.h / 2, 0, 120 * (t <= 0.5 ? dir : -dir), CTRL));
      await sleep(100);
      await mark(page, "out");
    },
  },
  dragone: {
    label: "메모 한 장 끌기",
    before: clearSelection,
    async run(page, c) { await mouseDrag(page, c, mid(await rect(page, '[data-card-id="t-memo"]')), 300, 260); },
  },
  dragmany: {
    label: "여러 장(10장) 끌기",
    async before(page, c) {
      await clearSelection(page, c);
      for (let i = 0; i < 10; i++) {
        const [x, y] = mid(await rect(page, `[data-card-id="t-group-${i}"]`));
        await click(page, x, y, SHIFT);
      }
      await sleep(200);
      const n = await page.evaluate(() => [...document.querySelectorAll("[data-card-id]")].filter((e) => e.style.outlineStyle === "solid").length);
      if (n !== 10) throw new Error(`10장을 골라야 하는데 ${n}장이다`);
    },
    async run(page, c) { await mouseDrag(page, c, mid(await rect(page, '[data-card-id="t-group-5"]')), 260, 220); },
  },
  dragframe: {
    label: "메모판(안에 6장) 끌기",
    before: clearSelection,
    async run(page, c) {
      const r = await rect(page, '[data-card-id="t-frame"] [data-frame-label]');
      await mouseDrag(page, c, [r.x + Math.min(r.w / 2, 20), r.y + r.h / 2], 260, 220);
    },
  },
  resize: {
    label: "크기 조절",
    async before(page, c) {
      await clearSelection(page, c);
      await click(page, ...mid(await rect(page, '[data-card-id="t-memo"]')));
      await page.waitFor(() => !!document.querySelector('[data-resize-handle="se"]'), null, 3000);
      await sleep(100);
    },
    async run(page, c) { await mouseDrag(page, c, mid(await rect(page, '[data-resize-handle="se"]')), 70, 90); },
  },
  draw: {
    label: "마카 그리기",
    async before(page, c) {
      await clearSelection(page, c);
      await click(page, ...mid(await rect(page, '[data-dock-id="marker"]')));
      await mouse(page, "mouseMoved", c.w / 2, c.h * 0.72);
      await sleep(400);
    },
    async run(page, c) {
      // 누른 자리가 메모면 벽 획이 아니라 메모 획이 된다. 전체 보기에서는 가운데 빈 띠가 좁아 거기서 시작한다.
      const fit = c.view === "fit";
      const x0 = c.w * (fit ? 0.47 : 0.12), y0 = c.h * (fit ? 0.58 : 0.74), len = c.w * (fit ? 0.4 : 0.75);
      await mark(page, "in");
      for (let k = 0; k < 3; k++) {
        const y = (t) => y0 - 60 * (Math.sin(t * 20 + k) - Math.sin(k));
        await down(page, x0, y0);
        await pump(page, SECONDS / 3, c.hz, (t) => drag(page, x0 + len * t, y(t)));
        await up(page, x0 + len, y(1));
      }
      await mark(page, "out");
    },
    async after(page) {
      const strokes = () => page.evaluate(() => document.querySelectorAll("[data-wall-stroke]").length);
      const n = await strokes();
      for (let k = 0; k < 3; k++) { await key(page, "z", "KeyZ", 90, META); await sleep(50); }
      if ((await strokes()) !== n - 3) throw new Error(`획 3개를 그리고 되돌려야 한다: ${n} → ${await strokes()}`);
      await key(page, "Escape", "Escape", 27);
      await sleep(50);
    },
  },
  dock: {
    label: "독 위로 마우스 지나가기",
    async before(page, c) { await mouse(page, "mouseMoved", c.w / 2, c.h * 0.72); },
    async run(page, c) {
      const r = await rect(page, '[data-canvas-control="dock"]');
      const y = r.y + r.h / 2;
      await mark(page, "in");
      await pump(page, SECONDS, c.hz, (t) => mouse(page, "mouseMoved", r.x - 30 + (r.w + 60) * (0.5 - 0.5 * Math.cos(4 * Math.PI * t)), y));
      await mark(page, "out");
    },
  },
};

const hold = async (page, c, [x, y], ax, ay) => {
  await touch(page, "touchStart", [[x, y]]);
  await sleep(480); // 길게 누르면(400ms) 끌기가 시작된다.
  await mark(page, "in");
  await pump(page, SECONDS, c.hz, (t) => { const [dx, dy] = loop(t, ax, ay); return touch(page, "touchMove", [[x + dx, y + dy]]); });
  await mark(page, "out");
  await touch(page, "touchEnd", []);
};

export const PHONE_ACTIONS = {
  idle: ACTIONS.idle,
  pan: {
    label: "한 손가락 밀기",
    async run(page, c) {
      const x = c.w / 2, y = c.h * 0.8;
      await touch(page, "touchStart", [[x, y]]);
      await mark(page, "in");
      await pump(page, SECONDS, c.hz, (t) => { const [dx, dy] = loop(t, -150, -480); return touch(page, "touchMove", [[x + dx, y + dy]]); });
      await mark(page, "out");
      await touch(page, "touchEnd", []);
    },
  },
  pinch: {
    label: "두 손가락 확대",
    async run(page, c) {
      const x = c.w / 2, y = c.h * 0.5;
      const pts = (d) => [[x - d, y], [x + d, y]];
      const far = c.view === "fit" ? 40 : 170, near = c.view === "fit" ? 170 : 40;
      await touch(page, "touchStart", pts(far));
      await mark(page, "in");
      await pump(page, SECONDS, c.hz, (t) => touch(page, "touchMove", pts(far + (near - far) * Math.sin(Math.PI * t))));
      await mark(page, "out");
      await touch(page, "touchEnd", []);
    },
  },
  dragone: {
    label: "메모 한 장 길게 눌러 끌기",
    async run(page, c) { await hold(page, c, mid(await rect(page, '[data-card-id="t-memo"]')), 90, 200); },
  },
  dragframe: {
    label: "메모판(안에 6장) 길게 눌러 끌기",
    async run(page, c) {
      const r = await rect(page, '[data-card-id="t-frame"]');
      await hold(page, c, [r.x + r.w - 8, r.y + r.h / 2], -60, 160);
    },
  },
};
