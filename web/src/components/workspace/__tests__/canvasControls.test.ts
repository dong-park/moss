import { describe, expect, it } from "vitest";
import { canvasControlInsets, compactControls } from "@/design/canvasControls";
import { useWorkspace } from "@/state/workspace";

describe("canvas control geometry", () => {
  it.each([360, 390, 430, 767])("reserves the top row and the + row at %ipx", width => {
    expect(compactControls(width, 800)).toBe(true);
    // 아래는 + 단추 한 줄(20 + 56)과 여백 12.
    expect(canvasControlInsets(width, 800).bottom).toBe(88);
    // 위는 캔버스 이름·계정 줄(top 12 + 44)과 여백 12.
    expect(canvasControlInsets(width, 800).top).toBe(68);
  });
  it("keeps desktop geometry and supports short landscape", () => {
    expect(compactControls(1280, 800)).toBe(false);
    expect(canvasControlInsets(1280, 800).bottom).toBe(96);
    expect(canvasControlInsets(1280, 800).top).toBe(64);
    expect(compactControls(844, 390)).toBe(true);
  });
  it("includes measured safe-area obstruction relative to canvas", () => {
    expect(canvasControlInsets(390, 700, { bottom: 750 }, [{ top: 565, bottom: 617 }]).bottom).toBe(197);
  });
  it("fits tall content between the mobile rows without altering automatic fit", () => {
    const before = useWorkspace.getState();
    useWorkspace.setState({ cards: [{ id: "tall", kind: "text", content: "", x: 0, y: 0, width: 240, height: 2000 }] });
    useWorkspace.getState().fitAllCards({ width: 390, height: 700 });
    const v = useWorkspace.getState().viewport;
    expect(2000 * v.scale + v.y).toBeLessThanOrEqual(612);
    expect(v.y).toBeGreaterThanOrEqual(68);
    useWorkspace.setState(before);
  });
  it("keeps a frame's label below the mobile top row when fitting", () => {
    const before = useWorkspace.getState();
    useWorkspace.setState({ simpleMode: false, cards: [{ id: "f", kind: "frame", content: "12월 3주차", x: 0, y: 0, width: 1200, height: 1600 }] });
    useWorkspace.getState().fitAllCards({ width: 402, height: 760 });
    const v = useWorkspace.getState().viewport;
    // 이름표(화면 24px)가 판 윗변 위에 붙으므로 판 윗변은 위 줄 아래 68 + 24 아래에 온다.
    expect(v.y).toBeGreaterThanOrEqual(92);
    useWorkspace.setState(before);
  });
});
