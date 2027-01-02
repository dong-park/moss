import { describe, expect, it, vi } from "vitest";
import { createEvent, fireEvent, render } from "@testing-library/react";
import { parseStrokes, type HandwritingPoint } from "@/state/cardContent";
import { DrawingLayer } from "../DrawingLayer";
import { eraseArea, thinStroke, type DrawingStroke } from "../useDrawing";
import { inkPointAt, inkSegments } from "../inkCurve";

/** 부드러운 손글씨 — 합쳐진 중간 점, 떼기 전후의 모양, 저장하는 점 수, 지우개. */

type XY = [number, number];

function pointer(target: Element, type: "pointerDown" | "pointerMove" | "pointerUp", [x, y]: XY, merged?: XY[] | "none") {
  const ev = createEvent[type](target, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(ev, "pointerId", { value: 1 });
  Object.defineProperty(ev, "pointerType", { value: "pen" });
  Object.defineProperty(ev, "getCoalescedEvents", {
    value: merged === "none" ? undefined : () => (merged ?? []).map(([clientX, clientY]) => ({ clientX, clientY })),
  });
  fireEvent(target, ev);
}

function mount(props: Partial<React.ComponentProps<typeof DrawingLayer>> = {}) {
  const onChange = vi.fn();
  const { container } = render(<DrawingLayer value="" active tool="pen" onChange={onChange} {...props} />);
  const svg = container.querySelector("svg[data-drawing-layer]")!;
  const saved = () => parseStrokes(onChange.mock.calls[0][0] as string);
  return { container, svg, onChange, saved };
}

const circle = (n: number, r = 20, c = 50): XY[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    return [+(c + r * Math.cos(t)).toFixed(1), +(c + r * Math.sin(t)).toFixed(1)];
  });
const toPoints = (xy: XY[]) => xy.map(([x, y]) => ({ x, y }));
const curve = (points: HandwritingPoint[]) =>
  inkSegments(points).flatMap((s) => Array.from({ length: 21 }, (_, k) => inkPointAt(s, k / 20)));
const gapTo = (q: HandwritingPoint, line: HandwritingPoint[]) => Math.min(...line.map((p) => Math.hypot(p.x - q.x, p.y - q.y)));

describe("한 프레임에 합쳐진 점", () => {
  it("중간 점을 순서대로 모두 넣는다", () => {
    const { svg, saved } = mount();
    pointer(svg, "pointerDown", [0, 0]);
    pointer(svg, "pointerMove", [30, 0], [[10, 5], [20, 5], [30, 0]]);
    pointer(svg, "pointerUp", [30, 0]);
    expect(saved()[0].points).toEqual(toPoints([[0, 0], [10, 5], [20, 5], [30, 0]]));
  });

  it.each([["빈 목록", undefined], ["함수 없음", "none" as const]])("%s이면 이벤트 자신의 점을 쓴다", (_, merged) => {
    const { svg, saved } = mount();
    pointer(svg, "pointerDown", [0, 0]);
    pointer(svg, "pointerMove", [15, 4], merged);
    pointer(svg, "pointerMove", [30, 0], merged);
    pointer(svg, "pointerUp", [30, 0]);
    expect(saved()[0].points).toEqual(toPoints([[0, 0], [15, 4], [30, 0]]));
  });

  it("바로 앞과 같은 점은 넣지 않는다 — 제자리에서 떼면 점 하나로 남는다", () => {
    const { svg, saved } = mount();
    pointer(svg, "pointerDown", [5, 5]);
    pointer(svg, "pointerMove", [5, 5], [[5, 5], [5, 5]]);
    pointer(svg, "pointerMove", [5, 5]);
    pointer(svg, "pointerUp", [5, 5]);
    expect(saved()[0].points).toEqual(toPoints([[5, 5], [5, 5]]));
  });

  it("지우개도 중간 점을 지나간 자리로 센다", () => {
    const value = JSON.stringify({ paths: [toPoints([[50, 40], [50, 60]])] });
    const { svg, onChange } = mount({ value, tool: "eraser", eraserRadius: 4 });
    pointer(svg, "pointerDown", [0, 0]);
    pointer(svg, "pointerMove", [100, 0], [[50, 50], [100, 0]]);
    pointer(svg, "pointerUp", [100, 0]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("펜을 떼는 순간 모양이 그대로다", () => {
  const shapes: Record<string, XY[]> = {
    "빠른 원": circle(24),
    "느린 원": circle(160),
    지그재그: [[0, 0], [5, 15], [10, 30], [15, 15], [20, 0], [25, 15], [30, 30]],
    점: [[9, 9]],
  };
  it.each(Object.entries(shapes))("%s", (_, xy) => {
    const { container, svg, saved } = mount();
    pointer(svg, "pointerDown", xy[0]);
    for (let i = 1; i < xy.length; i += 4) pointer(svg, "pointerMove", xy[Math.min(i + 3, xy.length - 1)], xy.slice(i, i + 4));
    const drawing = container.querySelector("[data-drawing-draft]")!.getAttribute("d");
    pointer(svg, "pointerUp", xy[xy.length - 1]);

    const after = render(<DrawingLayer value={JSON.stringify({ paths: saved() })} active={false} tool="pen" onChange={() => {}} />);
    expect(after.container.querySelector("path")!.getAttribute("d")).toBe(drawing);
  });
});

describe("thinStroke · 저장할 점 고르기", () => {
  it("촘촘한 원의 점을 반 넘게 빼도 그려지는 모양은 0.3 안쪽으로 같다", () => {
    const raw = toPoints(circle(120));
    const kept = thinStroke(raw);
    expect(kept.length).toBeLessThan(raw.length / 2);
    const shown = curve(kept);
    for (const p of raw) expect(gapTo(p, shown)).toBeLessThan(0.5);
    for (const q of shown) expect(Math.abs(Math.hypot(q.x - 50, q.y - 50) - 20)).toBeLessThan(0.3);
  });

  it("꺾인 모서리의 점은 남는다", () => {
    const raw = toPoints([
      ...Array.from({ length: 31 }, (_, i): XY => [i, 0]),
      ...Array.from({ length: 30 }, (_, i): XY => [30, i + 1]),
    ]);
    const kept = thinStroke(raw);
    expect(kept).toContainEqual({ x: 30, y: 0 });
    expect(kept.length).toBeLessThan(12);
  });

  it("축소해서 쓰면 화면에 안 보이는 만큼 더 뺀다", () => {
    const raw = toPoints(circle(200, 60, 100));
    expect(thinStroke(raw, 3).length).toBeLessThan(thinStroke(raw, 1).length);
    for (const q of curve(thinStroke(raw, 3))) expect(Math.abs(Math.hypot(q.x - 100, q.y - 100) - 60)).toBeLessThan(0.9);
  });

  it("좌표를 정수로만 주는 기기에서도 완만한 직선에 계단이 남지 않는다", () => {
    const { svg, saved } = mount();
    const at = (x: number): XY => [x, Math.round(40 - x / 16)];
    pointer(svg, "pointerDown", at(0));
    for (let x = 3; x <= 129; x += 12) pointer(svg, "pointerMove", at(x + 9), [at(x), at(x + 3), at(x + 6), at(x + 9)]);
    pointer(svg, "pointerUp", at(132));
    const shown = curve(saved()[0].points);
    const slope = shown.slice(1).flatMap((q, i) => {
      const p = shown[i];
      return q.x - p.x > 0.01 ? [(q.y - p.y) / (q.x - p.x)] : [];
    });
    expect(Math.max(...slope.map((v) => Math.abs(v + 1 / 16)))).toBeLessThan(0.15);
  });

  it("첫 점과 끝 점은 남고 원본 배열은 바뀌지 않는다", () => {
    const raw = Object.freeze(toPoints(circle(50)));
    const kept = thinStroke(raw);
    expect([kept[0], kept[kept.length - 1]]).toEqual([raw[0], raw[raw.length - 1]]);
    expect(raw).toHaveLength(51);
  });
});

describe("옛 획", () => {
  const old = JSON.stringify({ paths: [toPoints([[50, 30], [67, 40], [67, 60], [50, 70], [33, 60]])] });

  it("곡선으로 보이지만 저장된 데이터는 바뀌지 않는다", () => {
    const { container, onChange } = mount({ value: old, active: false });
    expect(container.querySelector("path")!.getAttribute("d")).toContain("C");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("다른 획을 더해도 옛 획의 점은 그대로 다시 쓰인다", () => {
    const { svg, onChange } = mount({ value: old });
    pointer(svg, "pointerDown", [0, 0]);
    pointer(svg, "pointerMove", [10, 0]);
    pointer(svg, "pointerUp", [10, 0]);
    const next = JSON.parse(onChange.mock.calls[0][0] as string);
    expect(next.paths[0]).toEqual(JSON.parse(old).paths[0]);
  });
});

describe("지우개는 보이는 곡선을 지운다", () => {
  // 반지름 100 원을 점 6개로 — 점을 이은 직선은 원호 가운데에서 13 안쪽을 지난다.
  const big: DrawingStroke = { id: "o", points: toPoints(circle(6, 100, 0)), color: "black", width: "thin" };
  const mid = (r: number) => ({ x: r * Math.cos(Math.PI / 6), y: r * Math.sin(Math.PI / 6) });

  it("곡선이 지나는 자리를 문지르면 지워지고, 선이 안 보이는 자리는 그대로다", () => {
    expect(eraseArea([big], [mid(100)], 5).removedIds).toEqual(["o"]);
    expect(eraseArea([big], [mid(87)], 5).removedIds).toEqual([]);
  });

  it("점 상자 밖으로 부푼 곡선도 지워진다", () => {
    const top = Math.max(...big.points.map((p) => p.y));
    expect(top).toBeLessThan(90);
    expect(eraseArea([big], [{ x: 0, y: 101 }], 4).removedIds).toEqual(["o"]);
  });

  it("남은 조각은 지우기 전과 같은 자리에 보인다", () => {
    // 60Hz로 빠르게 그은 옛 원 — 점 사이가 20이다.
    const fast: DrawingStroke = { ...big, points: toPoints(circle(6, 20, 0)) };
    const { added } = eraseArea([fast], [mid(20)], 3);
    expect(added).toHaveLength(2);
    for (const piece of added) {
      for (const q of curve(piece.points)) expect(Math.abs(Math.hypot(q.x, q.y) - 20)).toBeLessThan(0.5);
    }
  });
});
