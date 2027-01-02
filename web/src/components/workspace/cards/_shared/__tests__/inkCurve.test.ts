import { describe, expect, it } from "vitest";
import { inkBounds, inkPath, inkPointAt, inkSegments, savedInkPath, type InkPoint } from "../inkCurve";

const P = (...xy: Array<[number, number]>): InkPoint[] => xy.map(([x, y]) => ({ x, y }));
const r1 = (v: number) => +v.toFixed(1);
const along = (points: InkPoint[], per = 24) =>
  inkSegments(points).flatMap((s) => Array.from({ length: per + 1 }, (_, k) => inkPointAt(s, k / per)));
const distTo = (q: InkPoint, line: InkPoint[]) =>
  Math.min(
    ...line.slice(1).map((b, i) => {
      const a = line[i];
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / l2)) : 0;
      return Math.hypot(q.x - a.x - (b.x - a.x) * t, q.y - a.y - (b.y - a.y) * t);
    }),
  );

describe("inkPath · 점 몇 개 없는 획", () => {
  it("점이 없으면 빈 경로, 점 1개와 겹친 2개는 같은 자리의 점이다", () => {
    expect(inkPath([])).toBe("");
    expect(inkPath(P([7, 9]))).toBe("M7 9L7 9");
    expect(inkPath(P([7, 9], [7, 9]))).toBe("M7 9L7 9");
  });

  it("점 2개와 한 줄로 늘어선 점은 직선이다", () => {
    expect(inkPath(P([0, 0], [10, 5]))).toBe("M0 0L10 5");
    expect(inkPath(P([0, 0], [3, 0], [20, 0], [21, 0]))).toBe("M0 0L3 0L20 0L21 0");
  });

  it("잇달아 겹친 점과 유한하지 않은 점은 모양을 바꾸지 않는다", () => {
    const clean = P([0, 0], [10, 2], [20, 8]);
    const dirty = [clean[0], clean[0], clean[1], { x: NaN, y: 1 }, clean[1], clean[2], { x: Infinity, y: 0 }, clean[2]];
    expect(inkPath(dirty)).toBe(inkPath(clean));
  });
});

describe("inkPath · 둥근 획", () => {
  it.each([6, 8, 20])("반지름 20 원을 점 %i개로 그어도 원에서 0.1 안쪽이다", (n) => {
    const pts = Array.from({ length: n + 1 }, (_, i) => {
      const t = (i / n) * 2 * Math.PI;
      return { x: r1(20 * Math.cos(t)), y: r1(20 * Math.sin(t)) };
    });
    const off = Math.max(...along(pts).map((q) => Math.abs(Math.hypot(q.x, q.y) - 20)));
    expect(off).toBeLessThan(0.1);
  });

  it("마디가 만나는 자리에서 방향이 꺾이지 않고 모든 점을 지난다", () => {
    const pts = P([0, 0], [10, 2], [18, 9], [21, 20], [17, 30]);
    const segs = inkSegments(pts);
    expect([segs[0].a, ...segs.map((s) => s.b)]).toEqual(pts);
    for (let i = 1; i < segs.length; i++) {
      const a = segs[i - 1];
      const b = segs[i];
      const before = Math.atan2(a.b.y - a.c2!.y, a.b.x - a.c2!.x);
      const after = Math.atan2(b.c1!.y - b.a.y, b.c1!.x - b.a.x);
      expect(after).toBeCloseTo(before, 6);
    }
  });
});

describe("inkPath · 꺾인 모서리", () => {
  it("ㄱ·ㄹ·지그재그의 모서리는 뾰족하게 남고 변은 곧다", () => {
    const giyeok = P([0, 0], [10, 0], [20, 0], [30, 0], [30, 10], [30, 20], [30, 30]);
    expect(inkPath(giyeok)).not.toContain("C");
    const rieul = P([0, 0], [10, 0], [20, 0], [20, 10], [20, 20], [10, 20], [0, 20], [0, 30], [0, 40], [10, 40], [20, 40]);
    expect(inkPath(rieul)).not.toContain("C");
    expect(inkPath(P([0, 0], [10, 30], [20, 0], [30, 30], [40, 0]))).not.toContain("C");
  });

  it("손으로 쓴 ㄱ처럼 변이 조금 휘어도 모서리에서는 방향이 한 번에 꺾인다", () => {
    const segs = inkSegments(P([0, 1], [10, 0.4], [20, 0.1], [30, 0.5], [29.4, 10], [28, 20], [25.5, 30]));
    const into = segs[2];
    const out = segs[3];
    const a = Math.atan2(into.b.y - (into.c2 ?? into.a).y, into.b.x - (into.c2 ?? into.a).x);
    const b = Math.atan2((out.c1 ?? out.b).y - out.a.y, (out.c1 ?? out.b).x - out.a.x);
    expect(((b - a) * 180) / Math.PI).toBeGreaterThan(75);
  });

  it("성기게 찍혀 모서리가 잘린 옛 ㄴ·ㄹ도 둥글게 부풀지 않는다", () => {
    const nieun = P([2, 2], [2.4, 9], [2, 21], [4, 22.2], [13, 20.6], [20, 20]);
    const rieul = P([2, 2], [10, 1.6], [18, 2], [18, 9], [13.6, 11.9], [2, 11.6], [2.4, 20], [3, 24], [12, 23.2], [20, 23]);
    for (const pts of [nieun, rieul]) {
      expect(Math.max(...along(pts).map((q) => distTo(q, pts)))).toBeLessThan(0.4);
    }
  });

  it("긴 직선 끝이 짧게 둥글어도 직선이 부풀지 않는다", () => {
    const pts = P([0, 0], [100, 0], [100.7, 0.3], [101, 1], [101, 100]);
    expect(Math.max(...along(pts).map((q) => distTo(q, pts)))).toBeLessThan(0.5);
  });

  it("아무렇게나 흔든 획도 이은 선에서 마디 길이의 절반 넘게 벗어나지 않는다", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 200; k++) {
      const pts = Array.from({ length: 10 }, () => ({ x: r1(rand() * 60), y: r1(rand() * 60) }));
      for (const s of inkSegments(pts)) {
        const chord = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
        for (let i = 0; i <= 12; i++) expect(distTo(inkPointAt(s, i / 12), [s.a, s.b])).toBeLessThanOrEqual(chord / 2 + 1e-9);
      }
    }
  });
});

describe("저장된 점은 읽기만 한다", () => {
  it("얼린 점 배열도 그려지고, 같은 배열의 경로는 한 번만 만든다", () => {
    const pts = Object.freeze(P([0, 0], [10, 10], [20, 0]).map((p) => Object.freeze(p)));
    const before = JSON.stringify(pts);
    const d = savedInkPath(pts);
    expect(d).toBe(inkPath(pts));
    expect(JSON.stringify(pts)).toBe(before);
    expect(savedInkPath(pts)).toBe(d);
  });

  it("경계는 점 밖으로 나간 곡선까지 감싼다", () => {
    const pts = P([0, 0], [10, 8], [20, 8], [30, 0]);
    const b = inkBounds(pts)!;
    expect(b.bottom).toBeGreaterThan(8.5);
    expect(b.left).toBeLessThanOrEqual(0);
    expect(inkBounds([])).toBeNull();
  });
});
