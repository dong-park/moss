import { describe, expect, it } from "vitest";
import { MIN_RESIZE_SPAN, resizeScale, scalePoint } from "../wallStrokeResize";

const box = { left: 0, top: 0, right: 100, bottom: 20 };

describe("resizeScale", () => {
  it("오른쪽 변은 가로만 늘이고 왼쪽 변이 제자리다", () => {
    const k = resizeScale(box, "e", 100, 50);
    expect(k).toEqual({ sx: 2, sy: 1, ox: 0, oy: 0 });
    expect(scalePoint({ x: 100, y: 20 }, k)).toEqual({ x: 200, y: 20 });
  });

  it("위 변은 세로만 늘이고 아래 변이 제자리다", () => {
    const k = resizeScale(box, "n", 30, -20);
    expect(k.sx).toBe(1);
    expect(k.sy).toBe(2);
    expect(scalePoint({ x: 0, y: 20 }, k).y).toBe(20);
    expect(scalePoint({ x: 0, y: 0 }, k).y).toBe(-20);
  });

  it("모서리는 가로·세로를 따로 늘이고, Shift면 비율을 지킨다", () => {
    expect(resizeScale(box, "se", 100, 10)).toMatchObject({ sx: 2, sy: 1.5 });
    const k = resizeScale(box, "se", 100, 10, true);
    expect(k.sx).toBe(2);
    expect(k.sy).toBe(2);
  });

  it("반대편을 넘어 끌어도 뒤집히지 않고 최소 폭에서 멈춘다", () => {
    const k = resizeScale(box, "w", 500, 0);
    expect((box.right - box.left) * k.sx).toBe(MIN_RESIZE_SPAN);
    expect(k.ox).toBe(100);
  });

  it("곧은 가로선은 세로로 늘일 수 없다", () => {
    const flat = { left: 0, top: 5, right: 100, bottom: 5 };
    expect(resizeScale(flat, "s", 0, 40).sy).toBe(1);
  });
});
