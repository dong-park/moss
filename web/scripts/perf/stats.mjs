/** 한 번 기록을 수치로 줄인다. */
const round = (n, d = 1) => +n.toFixed(d);
export const quantile = (xs, q) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const VSYNC = 1000 / 60;

/**
 * 간격 = 이어진 두 프레임의 vsync 시각 차. 60Hz 에서 제때면 16.7ms 이고, 하나 놓치면 33.3ms 다.
 */
export function summarize({ frames, marks, long, hidden }) {
  const during = [], after = [];
  let inputs = 0;
  for (let i = 1; i < frames.length; i++) {
    const [ts, at, n] = frames[i];
    const gap = ts - frames[i - 1][0];
    if (at >= marks.in && at <= marks.out) {
      during.push(gap);
      inputs += n;
    } else if (at > marks.out) after.push(gap);
  }
  const inLong = long.filter(([t, d]) => d > 50 && t + d > marks.in && t < marks.out);
  const missed = during.reduce((a, g) => a + Math.max(0, Math.round(g / VSYNC) - 1), 0);
  return {
    n: during.length,
    p50: round(quantile(during, 0.5)), p95: round(quantile(during, 0.95)), max: round(Math.max(...during)),
    missed: round((missed / (missed + during.length)) * 100),
    over50: during.filter((g) => g > 51).length, // 50.0 은 정확히 3프레임이라 세지 않는다
    long: inLong.length, longMax: round(Math.max(0, ...inLong.map(([, d]) => d)), 0),
    afterMax: round(Math.max(0, ...after)),
    afterLong: long.filter(([t, d]) => d > 50 && t >= marks.out).length,
    perFrame: round(inputs / Math.max(1, during.length), 2),
    discard: hidden,
  };
}

/** 프레임당 평균 비용(ms). 메인 스레드 이벤트는 안쪽 몫을 빼고 센다. 나머지는 다른 스레드에서 도는 일이라 겹칠 수 있다. */
export function breakdown(events) {
  const at = (n) => events.find((e) => e.name === `moss-perf-${n}`);
  const a = at("in"), b = at("out");
  if (!a || !b) return null;
  const inside = events.filter((e) => e.ph === "X" && e.ts >= a.ts && e.ts <= b.ts);
  const self = new Map();
  const stack = [];
  let frames = 0;
  for (const e of inside.filter((e) => e.pid === a.pid && e.tid === a.tid).sort((x, y) => x.ts - y.ts || y.dur - x.dur)) {
    while (stack.length && stack[stack.length - 1].end <= e.ts) stack.pop();
    self.set(e.name, (self.get(e.name) ?? 0) + e.dur);
    const parent = stack[stack.length - 1];
    if (parent) self.set(parent.name, self.get(parent.name) - e.dur);
    stack.push({ end: e.ts + e.dur, name: e.name });
    if (e.name === "Commit") frames++;
  }
  const per = (us) => round(us / 1000 / Math.max(1, frames), 2);
  const sum = (...names) => per(names.reduce((t, n) => t + (self.get(n) ?? 0), 0));
  const other = (...names) => per(inside.filter((e) => names.includes(e.name)).reduce((t, e) => t + e.dur, 0));
  const top = [...self].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([n, v]) => [n, per(v)]);
  return {
    frames,
    layerize: sum("Layerize"),
    script: sum("FunctionCall", "EventDispatch", "FireAnimationFrame", "BlinkScheduler_PerformMicrotaskCheckpoint", "RunMicrotasks", "TimerFire"),
    style: sum("UpdateLayoutTree"),
    layout: sum("Layout", "LocalFrameView::performLayout"),
    paint: sum("Paint", "PrePaint", "LocalFrameView::RunPrePaintLifecyclePhase", "LocalFrameView::RunPaintLifecyclePhase"),
    raster: other("RasterTask"), decode: other("ImageDecodeTask", "Decode Image"), gpu: other("GPUTask"),
    top: Object.fromEntries(top),
  };
}
