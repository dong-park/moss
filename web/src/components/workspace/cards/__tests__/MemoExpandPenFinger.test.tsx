import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { __resetPenInputForTest } from "@/state/marker/penInput";
import { useWorkspace } from "@/state/workspace";
import { drag, point, touchEvent } from "../../__tests__/penFingerKit";
import { MemoExpandDialog } from "../MemoExpandDialog";

// 크게 연 메모 — 실제 편집기와 스크롤 상자를 그대로 쓴다.
const paths = (): unknown[] => JSON.parse(useWorkspace.getState().cards[0].overlay || '{"paths":[]}').paths;
const original = { w: 0, h: 0 };
const setSize = (w: number, h: number) => {
  Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: h, configurable: true, writable: true });
};
beforeEach(() => {
  Object.assign(original, { w: window.innerWidth, h: window.innerHeight });
  setSize(1180, 820);
  __resetPenInputForTest();
  useWorkspace.setState({
    cards: [{ id: "c1", kind: "text", x: 0, y: 0, width: 300, content: "본문" }],
    heldTool: null, selectedIds: [], expandedCardId: "c1", expandedCardMode: "edit",
  });
});
afterEach(() => {
  act(() => useWorkspace.setState({ expandedCardId: null, cards: [] }));
  __resetPenInputForTest();
  setSize(original.w, original.h);
});

async function open(tool: "펜으로 그리기" | "지우개") {
  render(<I18nProvider locale="ko"><MemoExpandDialog /></I18nProvider>);
  await waitFor(() => expect(document.querySelector("[contenteditable=true]")).toBeTruthy());
  const layer = document.querySelector("[data-drawing-layer]")!;
  const scroll = document.querySelector<HTMLElement>("[data-memo-body-column]")!.parentElement!;
  act(() => screen.getByRole("button", { name: tool }).click());
  scroll.scrollTop = 200;
  return { layer, scroll };
}

it("펜이 닿은 적 없으면 손가락으로 그리고 본문은 움직이지 않는다", async () => {
  const { layer, scroll } = await open("펜으로 그리기");
  drag("touch", layer, 1, [100, 300], [150, 250]);
  expect(paths()).toHaveLength(1);
  expect(scroll.scrollTop).toBe(200);
});

it.each(["펜으로 그리기", "지우개"] as const)("펜을 쓴 기기에서 %s 단추를 켜면 손가락은 본문을 스크롤한다", async (tool) => {
  const { layer, scroll } = await open(tool);
  act(() => useWorkspace.getState().setOverlay("c1", JSON.stringify({ paths: [[{ x: 100, y: 250 }, { x: 150, y: 250 }]] })));
  point("pen", document.body, "down", 9, 1, 1);
  point("pen", document.body, "up", 9, 1, 1);
  drag("touch", layer, 1, [120, 300], [120, 200]);
  expect(scroll.scrollTop).toBe(300);
  expect(paths()).toHaveLength(1);
  // 펜 획을 브라우저 스크롤이 가져가지 않게 touch-action은 그대로 none이다.
  expect((layer as SVGElement).style.touchAction).toBe("none");
  expect(scroll.style.touchAction).toBe("none");
});

it("펜은 그대로 그리고, 쓰는 중 닿은 손바닥은 획과 스크롤을 건드리지 않는다", async () => {
  const { layer, scroll } = await open("펜으로 그리기");
  point("pen", layer, "down", 9, 100, 100);
  point("pen", layer, "move", 9, 120, 120);
  point("touch", layer, "down", 1, 300, 300);
  expect(touchEvent(layer, "start", 71).defaultPrevented).toBe(true);
  point("touch", layer, "move", 1, 300, 200);
  point("pen", layer, "move", 9, 140, 140);
  point("pen", layer, "up", 9, 140, 140);
  point("touch", layer, "move", 1, 300, 100);
  point("touch", layer, "up", 1, 300, 100);
  expect(paths()).toHaveLength(1);
  expect(scroll.scrollTop).toBe(200);
});

it("손바닥이 먼저 스크롤하던 중이면 펜이 닿는 순간 멈추고 첫 획이 남는다", async () => {
  const { layer, scroll } = await open("펜으로 그리기");
  drag("pen", layer, 9, [10, 10], [20, 20]);
  point("touch", layer, "down", 1, 300, 300);
  point("touch", layer, "move", 1, 300, 290);
  expect(scroll.scrollTop).toBe(210);
  point("pen", layer, "down", 9, 100, 100);
  point("touch", layer, "move", 1, 300, 100);
  point("pen", layer, "move", 9, 140, 140);
  point("pen", layer, "up", 9, 140, 140);
  point("touch", layer, "up", 1, 300, 100);
  expect(paths()).toHaveLength(2);
  expect(scroll.scrollTop).toBe(210);
});
