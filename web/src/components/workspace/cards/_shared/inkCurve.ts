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

/** 유한하지 않은 점과 바로 앞과 같은 점을 뺀다. 뺄 게 없으면 받은 배열을 그대로 돌려준다. */
function cleanPoints(points: readonly InkPoint[]): readonly InkPoint[] {
  // NaN은 어느 비교에서도 참이 아니고, 무한대는 빼면 NaN이나 무한대가 된다.
  const ok = (q: InkPoint) => q.x - q.x === 0 && q.y - q.y === 0;
  let clean = true;
  for (let i = 0; i < points.length && clean; i++) {
    const q = points[i];
    clean = ok(q) && (i === 0 || points[i - 1].x !== q.x || points[i - 1].y !== q.y);
  }
  if (clean) return points;
  const out: InkPoint[] = [];
  for (const q of points) {
    const last = out[out.length - 1];
    if (ok(q) && (!last || last.x !== q.x || last.y !== q.y)) out.push(q);
  }
  return out;
}

/**
 * 점을 지나는 곡선. 마디는 달라고 할 때 그 둘레의 점만 보고 구한다 — 지우개는 문지른 자리의
 * 마디만 필요하다. 유한하지 않은 점과 바로 앞과 같은 점은 건너뛴다.
 */
export class InkCurve {
  /** 곡선이 지나는 점. 마디 i는 점 i에서 i+1까지다. */
  readonly points: readonly InkPoint[];
  /** 마지막으로 구한 방향과 그 점 — 잇달아 구하는 마디가 같이 쓴다. */
  private tangentIndex = -1;
  private tangent: InkPoint | null = null;

  /** 이미 구한 각. 마디 하나를 구할 때도 같은 각을 여러 번 본다. */
  private turns: Float64Array | null = null;

  constructor(points: readonly InkPoint[]) {
    this.points = cleanPoints(points);
  }

  private len(i: number): number {
    const a = this.points[i];
    const b = this.points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /** 점 i에서 도는 각(부호 있음). 양 끝은 0이다. */
  private turn(i: number): number {
    const p = this.points;
    if (i <= 0 || i >= p.length - 1) return 0;
    const turns = (this.turns ??= new Float64Array(p.length).fill(NaN));
    const known = turns[i];
    if (known === known) return known;
    const ax = p[i].x - p[i - 1].x;
    const ay = p[i].y - p[i - 1].y;
    const bx = p[i + 1].x - p[i].x;
    const by = p[i + 1].y - p[i].y;
    return (turns[i] = Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
  }

  /** i와 같은 쪽으로 j가 도는 각이 i에 비해 아주 작은가. */
  private calm(j: number, turn: number): boolean {
    return this.turn(j) * Math.sign(turn) <= Math.abs(turn) * CORNER_NEIGHBOR;
  }

  /** 이웃과 견주어 홀로 꺾인 점인가. */
  private lone(i: number): boolean {
    const n = this.points.length - 1;
    if (i === 0 || i === n) return false;
    const turn = this.turn(i);
    const size = Math.abs(turn);
    if (size >= SHARP_TURN) return true;
    if (size < CORNER_TURN || Math.min(this.len(i - 1), this.len(i)) < CORNER_MIN_CHORD) return false;
    const before = this.calm(i - 1, turn);
    const after = this.calm(i + 1, turn);
    if (before && after) return true;
    return (
      size >= SIDE_CORNER_TURN &&
      i > 1 &&
      i < n - 1 &&
      (before || after) &&
      Math.abs(this.turn(before ? i + 1 : i - 1)) <= size
    );
  }

  /** 점 i와 i+1이 잘린 모서리 하나의 양 끝인가. */
  private cut(i: number): boolean {
    const n = this.points.length - 1;
    if (i < 1 || i + 1 >= n) return false;
    const a = this.turn(i);
    const b = this.turn(i + 1);
    const sum = a + b;
    if (
      a * b <= 0 ||
      Math.min(Math.abs(a), Math.abs(b)) < CUT_CORNER_SIDE ||
      Math.abs(sum) < CUT_CORNER_TURN
    ) {
      return false;
    }
    // 양옆 변이 마디 하나뿐이면 짧은 원호일 수 있다 — 가운데가 뚜렷이 짧을 때만 모서리로 본다.
    const ratio = i > 1 && i + 2 < n ? CUT_CORNER_CHORD : CUT_CORNER_CHORD_SHORT;
    return (
      this.len(i) < ratio * Math.min(this.len(i - 1), this.len(i + 1)) &&
      (this.calm(i - 1, sum) || this.lone(i - 1)) &&
      (this.calm(i + 2, sum) || this.lone(i + 2))
    );
  }

  private corner(i: number): boolean {
    const turn = this.turn(i);
    const size = Math.abs(turn);
    if (size < CUT_CORNER_SIDE) return false;
    if (this.lone(i) || this.cut(i) || this.cut(i - 1)) return true;
    if (size < CORNER_TURN || Math.min(this.len(i - 1), this.len(i)) < CORNER_MIN_CHORD) return false;
    // 모서리에서는 곡선이 끊긴다 — 그 너머로는 같은 곡선이 이어지지 않는다.
    return (
      (this.calm(i - 1, turn) || this.lone(i - 1)) && (this.calm(i + 1, turn) || this.lone(i + 1))
    );
  }

  /** 점 i의 진행 방향. 끝과 모서리는 null — 그 옆 마디가 스스로 정한다. */
  private tangentAt(i: number): InkPoint | null {
    if (i === this.tangentIndex) return this.tangent;
    this.tangentIndex = i;
    this.tangent = null;
    const p = this.points;
    if (i === 0 || i === p.length - 1 || this.corner(i)) return null;
    // 짧은 마디의 방향을 더 따른다 — 세 점이 원 위에 있으면 그 원의 접선이다.
    const l0 = this.len(i - 1);
    const l1 = this.len(i);
    const tx = ((p[i].x - p[i - 1].x) / l0) * l1 + ((p[i + 1].x - p[i].x) / l1) * l0;
    const ty = ((p[i].y - p[i - 1].y) / l0) * l1 + ((p[i + 1].y - p[i].y) / l1) * l0;
    const l = Math.sqrt(tx * tx + ty * ty);
    this.tangent = { x: tx / l, y: ty / l };
    return this.tangent;
  }

  segment(i: number): InkSegment {
    const a = this.points[i];
    const b = this.points[i + 1];
    const ta = this.tangentAt(i);
    const tb = this.tangentAt(i + 1);
    if (!ta && !tb) return { a, b };
    const L = this.len(i);
    const ux = (b.x - a.x) / L;
    const uy = (b.y - a.y) / L;
    const reachA = ta ? this.len(i - 1) * HANDLE_REACH : Infinity;
    const reachB = tb ? this.len(i + 1) * HANDLE_REACH : Infinity;
    // 한쪽만 방향이 있으면 다른 쪽은 거울처럼 맞춰 원호가 되게 한다.
    const da = ta ?? mirror(tb!, ux, uy);
    const db = tb ?? mirror(ta!, ux, uy);
    const ha = handle(Math.min(L, ta ? reachA : reachB), da, ux, uy);
    const hb = handle(Math.min(L, tb ? reachB : reachA), db, ux, uy);
    const off1 = Math.abs(da.x * uy - da.y * ux) * ha;
    const off2 = Math.abs(db.x * uy - db.y * ux) * hb;
    if (Math.max(off1, off2) < FLAT) return { a, b };
    return {
      a,
      b,
      c1: { x: a.x + da.x * ha, y: a.y + da.y * ha },
      c2: { x: b.x - db.x * hb, y: b.y - db.y * hb },
    };
  }
}

/** 곡선의 모든 마디. 점 1개는 길이 0인 마디다. */
export function inkSegments(points: readonly InkPoint[]): InkSegment[] {
  const curve = new InkCurve(points);
  const p = curve.points;
  if (p.length === 1) return [{ a: p[0], b: p[0] }];
  const out: InkSegment[] = [];
  for (let i = 0; i + 1 < p.length; i++) out.push(curve.segment(i));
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
