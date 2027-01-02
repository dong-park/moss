/* ─────────────────────────────────────────────────────────────
 * 획의 점을 부드러운 곡선으로 잇는다 (순수 함수).
 *
 * 저장된 점은 그대로 두고 그릴 때만 곡선이 된다. 쓰는 중인 선·확정 획·메모 위 획의 렌더와
 * 지우개·고르기 판정이 모두 이 곡선 하나를 쓴다 — 보이는 선과 판정이 어긋나지 않게.
 *
 *  - 곡선은 모든 점을 지난다. 이웃한 세 점이 원 위에 있으면 그 원호를 그대로 따른다.
 *  - 꺾인 모서리(ㄱ·ㄹ)에서는 곡선을 끊어 뾰족하게 둔다.
 *  - 곧은 구간은 직선이다. 점 2개짜리 획도 직선이다.
 * ───────────────────────────────────────────────────────────── */

export interface InkPoint {
  x: number;
  y: number;
}

/** 점 a에서 b까지. 제어점이 없으면 직선, 있으면 3차 베지어다. */
export interface InkSegment {
  a: InkPoint;
  b: InkPoint;
  c1?: InkPoint;
  c2?: InkPoint;
}

export interface InkBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const DEG = Math.PI / 180;
/** 이만큼 꺾이면 늘 모서리다 — 되돌아가는 획. */
const SHARP_TURN = 120 * DEG;
/** 이만큼 꺾였고 이웃 점은 같은 쪽으로 거의 안 돌면 모서리다. 빠른 원은 이웃도 같이 돈다. */
const CORNER_TURN = 50 * DEG;
/** 이웃이 "거의 안 돈다"의 기준 — 모서리 각에 대한 비율. */
const CORNER_NEIGHBOR = 0.3;
/** 한쪽은 곧고 다른 쪽은 더 작게 돌면, 이만큼 꺾인 점부터 모서리다 — 곧은 변 끝에서 시작한 ㄹ의 꺾임. */
const SIDE_CORNER_TURN = 60 * DEG;
/** 모서리가 두 점에 나뉘어 잘린 모양(성기게 찍힌 ㄴ)으로 볼 두 각의 합과 가운데 마디의 길이 비율. */
const CUT_CORNER_TURN = 60 * DEG;
const CUT_CORNER_SIDE = 15 * DEG;
const CUT_CORNER_CHORD = 0.8;
const CUT_CORNER_CHORD_SHORT = 0.5;
/** 이보다 짧은 마디 사이의 꺾임은 손 떨림·좌표 반올림이라 모서리로 보지 않는다. */
const CORNER_MIN_CHORD = 1.5;
/** 긴 마디의 휨은 이웃 마디 길이의 이 배수까지만 — 모서리 옆의 긴 직선이 부풀지 않게. */
const HANDLE_REACH = 2.5;
/** 곡선이 직선에서 이만큼도 안 벌어지면 직선으로 그린다. */
const FLAT = 0.02;

/**
 * 점을 곡선 마디로 바꾼다. 유한하지 않은 점과 바로 앞과 같은 점은 건너뛴다.
 * 점 1개는 길이 0인 마디다.
 * `plain`이 참인 마디는 곡선을 구하지 않고 직선으로 둔다 — 볼 필요 없는 먼 마디의 계산을 아낀다.
 */
export function inkSegments(
  points: readonly InkPoint[],
  plain?: (a: InkPoint, b: InkPoint) => boolean,
): InkSegment[] {
  const p: InkPoint[] = [];
  for (const q of points) {
    if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) continue;
    const last = p[p.length - 1];
    if (!last || last.x !== q.x || last.y !== q.y) p.push(q);
  }
  if (p.length === 0) return [];
  if (p.length === 1) return [{ a: p[0], b: p[0] }];

  const n = p.length - 1; // 마디 수
  const len = new Float64Array(n);
  const ux = new Float64Array(n);
  const uy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dx = p[i + 1].x - p[i].x;
    const dy = p[i + 1].y - p[i].y;
    const l = Math.sqrt(dx * dx + dy * dy);
    len[i] = l;
    ux[i] = dx / l;
    uy[i] = dy / l;
  }
  // 점 i에서 도는 각(부호 있음). 양 끝은 0이다.
  const turns = new Float64Array(n + 1).fill(NaN);
  const turnAt = (i: number): number => {
    if (i <= 0 || i >= n) return 0;
    let v = turns[i];
    if (v !== v) {
      v = Math.atan2(ux[i - 1] * uy[i] - uy[i - 1] * ux[i], ux[i - 1] * ux[i] + uy[i - 1] * uy[i]);
      turns[i] = v;
    }
    return v;
  };
  /** i와 같은 쪽으로 j가 도는 각이 i에 비해 아주 작은가. */
  const calm = (j: number, turn: number) => turnAt(j) * Math.sign(turn) <= Math.abs(turn) * CORNER_NEIGHBOR;
  /** 이웃과 견주어 홀로 꺾인 점인가. */
  const lone = (i: number): boolean => {
    if (i === 0 || i === n) return false;
    const turn = turnAt(i);
    const size = Math.abs(turn);
    if (size >= SHARP_TURN) return true;
    if (size < CORNER_TURN || Math.min(len[i - 1], len[i]) < CORNER_MIN_CHORD) return false;
    const before = calm(i - 1, turn);
    const after = calm(i + 1, turn);
    if (before && after) return true;
    return (
      size >= SIDE_CORNER_TURN &&
      i > 1 &&
      i < n - 1 &&
      (before || after) &&
      Math.abs(turnAt(before ? i + 1 : i - 1)) <= size
    );
  };
  /** 점 i와 i+1이 잘린 모서리 하나의 양 끝인가. */
  const cut = (i: number): boolean => {
    if (i < 1 || i + 1 >= n) return false;
    const a = turnAt(i);
    const b = turnAt(i + 1);
    const sum = a + b;
    // 양옆 변이 마디 하나뿐이면 짧은 원호일 수 있다 — 가운데가 뚜렷이 짧을 때만 모서리로 본다.
    const ratio = i > 1 && i + 2 < n ? CUT_CORNER_CHORD : CUT_CORNER_CHORD_SHORT;
    return (
      a * b > 0 &&
      Math.min(Math.abs(a), Math.abs(b)) >= CUT_CORNER_SIDE &&
      Math.abs(sum) >= CUT_CORNER_TURN &&
      len[i] < ratio * Math.min(len[i - 1], len[i + 1]) &&
      (calm(i - 1, sum) || lone(i - 1)) &&
      (calm(i + 2, sum) || lone(i + 2))
    );
  };
  const corner = (i: number): boolean => {
    const turn = turnAt(i);
    if (Math.abs(turn) < CUT_CORNER_SIDE) return false;
    if (lone(i) || cut(i) || cut(i - 1)) return true;
    if (Math.abs(turn) < CORNER_TURN || Math.min(len[i - 1], len[i]) < CORNER_MIN_CHORD) return false;
    // 모서리에서는 곡선이 끊긴다 — 그 너머로는 같은 곡선이 이어지지 않는다.
    return (calm(i - 1, turn) || lone(i - 1)) && (calm(i + 1, turn) || lone(i + 1));
  };
  /** 점 i의 진행 방향. 끝과 모서리는 null — 그 옆 마디가 스스로 정한다. */
  const tangentAt = (i: number): InkPoint | null => {
    if (i === 0 || i === n || corner(i)) return null;
    // 짧은 마디의 방향을 더 따른다 — 세 점이 원 위에 있으면 그 원의 접선이다.
    const tx = ux[i - 1] * len[i] + ux[i] * len[i - 1];
    const ty = uy[i - 1] * len[i] + uy[i] * len[i - 1];
    const l = Math.sqrt(tx * tx + ty * ty);
    return { x: tx / l, y: ty / l };
  };

  const out: InkSegment[] = [];
  /** 바로 앞 마디에서 구해 둔 시작 방향. 앞 마디를 건너뛰었으면 undefined다. */
  let carried: InkPoint | null | undefined;
  for (let i = 0; i < n; i++) {
    const a = p[i];
    const b = p[i + 1];
    if (plain?.(a, b)) {
      out.push({ a, b });
      carried = undefined;
      continue;
    }
    const ta = carried === undefined ? tangentAt(i) : carried;
    const tb = tangentAt(i + 1);
    const L = len[i];
    const reachA = ta ? len[i - 1] * HANDLE_REACH : Infinity;
    const reachB = tb ? len[i + 1] * HANDLE_REACH : Infinity;
    // 한쪽만 방향이 있으면 다른 쪽은 거울처럼 맞춰 원호가 되게 한다.
    const da = ta ?? (tb && mirror(tb, ux[i], uy[i]));
    const db = tb ?? (ta && mirror(ta, ux[i], uy[i]));
    carried = tb;
    if (!da || !db) {
      out.push({ a, b });
      continue;
    }
    const ha = handle(Math.min(L, reachA, tb && reachA === Infinity ? reachB : Infinity), da, ux[i], uy[i]);
    const hb = handle(Math.min(L, reachB, reachB === Infinity ? reachA : Infinity), db, ux[i], uy[i]);
    const c1 = { x: a.x + da.x * ha, y: a.y + da.y * ha };
    const c2 = { x: b.x - db.x * hb, y: b.y - db.y * hb };
    const off1 = Math.abs(da.x * uy[i] - da.y * ux[i]) * ha;
    const off2 = Math.abs(db.x * uy[i] - db.y * ux[i]) * hb;
    out.push(Math.max(off1, off2) < FLAT ? { a, b } : { a, b, c1, c2 });
  }
  return out;
}

/** 방향 t를 마디 방향 u에 대해 뒤집는다. */
function mirror(t: InkPoint, ux: number, uy: number): InkPoint {
  const d = 2 * (t.x * ux + t.y * uy);
  return { x: d * ux - t.x, y: d * uy - t.y };
}

/** 제어점까지의 거리 — 마디가 원호일 때 정확한 길이다(곧으면 1/3). */
function handle(length: number, t: InkPoint, ux: number, uy: number): number {
  return (length * 2) / (3 * (1 + Math.max(0, t.x * ux + t.y * uy)));
}

export function inkPointAt(s: InkSegment, t: number): InkPoint {
  const { a, b, c1, c2 } = s;
  if (!c1 || !c2) return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  const m = 1 - t;
  const k0 = m * m * m;
  const k1 = 3 * m * m * t;
  const k2 = 3 * m * t * t;
  const k3 = t * t * t;
  return {
    x: k0 * a.x + k1 * c1.x + k2 * c2.x + k3 * b.x,
    y: k0 * a.y + k1 * c1.y + k2 * c2.y + k3 * b.y,
  };
}

const num = (v: number) => +v.toFixed(2);

/** svg path의 `d`. 점 하나는 길이 0인 선이라 둥근 끝으로 찍힌다. 점이 없으면 빈 문자열. */
export function inkPath(points: readonly InkPoint[]): string {
  const segs = inkSegments(points);
  if (segs.length === 0) return "";
  let d = `M${num(segs[0].a.x)} ${num(segs[0].a.y)}`;
  for (const { b, c1, c2 } of segs) {
    d +=
      c1 && c2
        ? `C${num(c1.x)} ${num(c1.y)} ${num(c2.x)} ${num(c2.y)} ${num(b.x)} ${num(b.y)}`
        : `L${num(b.x)} ${num(b.y)}`;
  }
  return d;
}

const pathCache = new WeakMap<readonly InkPoint[], string>();
/** 확정 획의 경로 — 같은 점 배열은 한 번만 만든다. 점이 쌓이는 중인 배열에는 쓰지 않는다. */
export function savedInkPath(points: readonly InkPoint[]): string {
  let d = pathCache.get(points);
  if (d === undefined) {
    d = inkPath(points);
    pathCache.set(points, d);
  }
  return d;
}

/** 곡선 마디를 판정용 직선으로 나눌 때의 조각 수. 원호 90도에서도 오차가 마디 길이의 0.5% 아래다. */
export const INK_FLATTEN = 8;

/** 곡선이 지나는 자리의 경계(굵기 제외). 점이 없으면 null. */
export function inkBounds(points: readonly InkPoint[]): InkBounds | null {
  let out: InkBounds | null = null;
  const add = (q: InkPoint) => {
    if (!out) {
      out = { left: q.x, top: q.y, right: q.x, bottom: q.y };
      return;
    }
    if (q.x < out.left) out.left = q.x;
    if (q.x > out.right) out.right = q.x;
    if (q.y < out.top) out.top = q.y;
    if (q.y > out.bottom) out.bottom = q.y;
  };
  for (const s of inkSegments(points)) {
    add(s.a);
    add(s.b);
    if (s.c1) for (let k = 1; k < INK_FLATTEN; k++) add(inkPointAt(s, k / INK_FLATTEN));
  }
  return out;
}
