import { beforeEach, describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { canvasControlInsets } from "@/design/canvasControls";
import { useWorkspace } from "../workspace";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const ws = () => useWorkspace.getState();

function expectInView(id: string, size: { width: number; height: number }) {
  const c = ws().cards.find((x) => x.id === id)!;
  const v = ws().viewport;
  const inset = canvasControlInsets(size.width, size.height);
  const left = v.x + c.x * v.scale;
  const top = v.y + c.y * v.scale;
  const height = (c.height ?? c.minHeight ?? c.width) * v.scale;
  expect(left).toBeGreaterThanOrEqual(inset.left);
  expect(top).toBeGreaterThanOrEqual(inset.top);
  expect(left + c.width * v.scale).toBeLessThanOrEqual(size.width - inset.right);
  expect(top + height).toBeLessThanOrEqual(size.height - inset.bottom);
}

describe("가운데에 만든 카드는 화면에 다 보인다", () => {
  beforeEach(() => {
    useWorkspace.setState({ cards: [], selectedIds: [], viewport: { x: 0, y: 0, scale: 1 }, desktopMode: false });
  });

  it.each(["text", "textbox"] as const)("폰에서 %s 여섯 장을 잇달아 만들어도 새 카드가 늘 보인다", (tool) => {
    for (let i = 0; i < 6; i++) expectInView(ws().addCardAtViewportCenter(tool, PHONE), PHONE);
    expect(ws().viewport.scale).toBe(1);
  });

  it("인덱스 메모지도 같다", () => {
    for (let i = 0; i < 6; i++) ws().addCardAtViewportCenter("text", PHONE);
    useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 1 } });
    expectInView(ws().addIndexAtViewportCenter(PHONE), PHONE);
  });

  it("이미 다 보이면 화면을 움직이지 않는다", () => {
    const before = ws().viewport;
    ws().addCardAtViewportCenter("text", PHONE);
    ws().addCardAtViewportCenter("text", DESKTOP);
    expect(ws().viewport).toBe(before);
  });

  it("카드로 가득 찬 데스크톱 화면에서도, 배율을 둔 채 따라간다", () => {
    useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 0.5 } });
    for (let i = 0; i < 60; i++) expectInView(ws().addCardAtViewportCenter("text", DESKTOP), DESKTOP);
    expect(ws().viewport.scale).toBe(0.5);
  });

  it("화면보다 넓은 메모판은 왼쪽 위가 보인다", () => {
    useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 2 } });
    const id = ws().addFrameAtViewportCenter(PHONE);
    const c = ws().cards.find((x) => x.id === id)!;
    const v = ws().viewport;
    expect(v.x + c.x * v.scale).toBe(canvasControlInsets(390, 844).left);
  });

  it("좌표를 정해 만든 카드(두 번 누르기)는 화면을 옮기지 않는다", () => {
    const before = ws().viewport;
    ws().addCardAt("text", 2000, 2000);
    expect(ws().viewport).toBe(before);
  });
});
