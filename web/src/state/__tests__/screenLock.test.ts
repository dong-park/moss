import { describe, expect, it } from "vitest";
import { clampCardsToScreen, fitAreaViewport } from "../screenLock";

const screen = { left: 0, top: 0, width: 1000, height: 800 };

describe("clampCardsToScreen", () => {
  it("화면 안 카드는 건드리지 않는다", () => {
    const out = clampCardsToScreen(
      [{ id: "a", kind: "text", x: 100, y: 100, width: 200, height: 200 }],
      screen,
    );
    expect(out.size).toBe(0);
  });

  it("오른쪽·아래로 나간 카드를 가장자리에 붙잡는다", () => {
    const out = clampCardsToScreen(
      [{ id: "a", kind: "text", x: 950, y: 790, width: 200, height: 200 }],
      screen,
    );
    expect(out.get("a")).toEqual({ x: 800, y: 600 });
  });

  it("왼쪽·위로 나간 카드를 0에 붙잡는다", () => {
    const out = clampCardsToScreen(
      [{ id: "a", kind: "text", x: -300, y: -40, width: 200, height: 200 }],
      screen,
    );
    expect(out.get("a")).toEqual({ x: 0, y: 0 });
  });

  it("화면보다 큰 카드는 왼쪽 위에 맞춘다", () => {
    const out = clampCardsToScreen(
      [{ id: "a", kind: "frame", x: 50, y: 50, width: 1500, height: 900 }],
      screen,
    );
    expect(out.get("a")).toEqual({ x: 0, y: 0 });
  });

  it("높이가 없는 카드는 160으로 본다", () => {
    const out = clampCardsToScreen(
      [{ id: "a", kind: "textbox", x: 10, y: 700, width: 100 }],
      screen,
    );
    expect(out.get("a")).toEqual({ x: 10, y: 640 });
  });

  it("판이 밀리면 속한 메모도 같이 민다", () => {
    const out = clampCardsToScreen(
      [
        { id: "f", kind: "frame", x: 900, y: 100, width: 400, height: 300 },
        { id: "m", kind: "text", x: 950, y: 150, width: 100, height: 100, frameId: "f" },
      ],
      screen,
    );
    expect(out.get("f")).toEqual({ x: 600, y: 100 });
    expect(out.get("m")).toEqual({ x: 650, y: 150 });
  });

  it("화면 크기를 모르면 아무것도 바꾸지 않는다", () => {
    const out = clampCardsToScreen(
      [{ id: "a", kind: "text", x: 5000, y: 5000, width: 200, height: 200 }],
      { left: 0, top: 0, width: 0, height: 0 },
    );
    expect(out.size).toBe(0);
  });
});

describe("fitAreaViewport", () => {
  it("바탕화면 영역이 창보다 크면 통째로 들어가게 줄이고 가운데에 둔다", () => {
    expect(fitAreaViewport({ width: 1120, height: 700 }, { width: 1512, height: 945 })).toEqual({
      x: 0,
      y: 0,
      scale: 1120 / 1512,
    });
    const v = fitAreaViewport({ width: 1000, height: 800 }, { width: 2000, height: 1000 });
    expect(v).toEqual({ x: 0, y: 150, scale: 0.5 });
  });

  it("창이 더 크면 확대하지 않고 가운데에 둔다", () => {
    expect(fitAreaViewport({ width: 2000, height: 1200 }, { width: 1500, height: 900 })).toEqual({
      x: 250,
      y: 150,
      scale: 1,
    });
  });
});
