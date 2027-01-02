/** 아이패드 되돌리기 단추 — 뜨는 때와 손바닥·펜 입력. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { usePalmGuard, AFTER_PEN_MS, __resetPenInputForTest } from "@/state/marker/penInput";
import { useWorkspace } from "@/state/workspace";
import { MobileUndoButton } from "@/components/workspace/MobileUndoButton";
import { TabletUndoButton } from "@/components/workspace/TabletUndoButton";
import { addMemo, bootBoard, card, readyCheck, setupNavigatorStorage, sleep, teardown, ws } from "./undoTestKit";

const size = { w: window.innerWidth, h: window.innerHeight };
const realMatchMedia = window.matchMedia;
function screenOf(w: number, h: number, coarse: boolean) {
  Object.assign(window, { innerWidth: w, innerHeight: h });
  window.matchMedia = ((q: string) => ({ matches: coarse && q.includes("coarse"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
}
beforeEach(setupNavigatorStorage);
afterEach(async () => {
  await teardown();
  useWorkspace.setState({ heldTool: null, markerUndoStack: [], markerRedoStack: [] });
  __resetPenInputForTest();
  Object.assign(window, { innerWidth: size.w, innerHeight: size.h });
  window.matchMedia = realMatchMedia;
});

function Both() {
  usePalmGuard();
  return <I18nProvider locale="ko"><TabletUndoButton /><MobileUndoButton /></I18nProvider>;
}
const buttons = () => screen.queryAllByRole("button", { name: "되돌리기" });
async function boot() {
  const board = await bootBoard();
  const id = addMemo(100, 100);
  await readyCheck(board);
  useWorkspace.setState({ markerUndoStack: [], markerRedoStack: [] });
  return id;
}
const write = (id: string) => act(() => ws().setOverlay(id, JSON.stringify({ paths: [[{ x: 1, y: 1 }, { x: 9, y: 9 }]] })));
function pointer(el: Element, type: string, pointerType: string, pointerId: number) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, buttons: type === "pointerdown" ? 1 : 0 });
  Object.defineProperties(e, { pointerId: { value: pointerId }, pointerType: { value: pointerType } });
  act(() => { el.dispatchEvent(e); });
}
const tap = (el: Element, type: string, id: number) => {
  pointer(el, "pointerdown", type, id);
  pointer(el, "pointerup", type, id);
  act(() => { fireEvent.click(el, { detail: 1 }); });
};

describe("TabletUndoButton", () => {
  for (const [name, w, h] of [["iPad 가로", 1194, 834], ["iPad 세로", 834, 1194], ["iPad Mini 세로", 744, 1133]] as const) {
    it(`${name}: 글씨를 쓰면 하나만 뜨고, 누르면 그 글씨가 사라지며 단추도 사라진다`, async () => {
      screenOf(w, h, true);
      const id = await boot();
      render(<Both />);
      expect(buttons()).toHaveLength(0);
      write(id);
      expect(buttons()).toHaveLength(1);
      act(() => ws().holdCloth());
      expect(buttons()).toHaveLength(1);
      tap(buttons()[0], "touch", 3);
      expect(card(id).overlay ?? "").toBe("");
      expect(buttons()).toHaveLength(0);
    });
  }

  it("글을 고치는 중과 펼친 메모 창에서는 숨는다", async () => {
    screenOf(1194, 834, true);
    const id = await boot();
    render(<Both />);
    write(id);
    act(() => useWorkspace.setState({ editingId: id }));
    expect(buttons()).toHaveLength(0);
    act(() => useWorkspace.setState({ editingId: null, expandedCardId: id }));
    expect(buttons()).toHaveLength(0);
    act(() => useWorkspace.setState({ expandedCardId: null }));
    expect(buttons()).toHaveLength(1);
  });

  it("마우스를 쓰는 데스크톱에는 없고, 폰은 지금 단추만 쓴다", async () => {
    screenOf(1440, 900, false);
    const id = await boot();
    const view = render(<Both />);
    write(id);
    expect(buttons()).toHaveLength(0);
    view.unmount();
    screenOf(393, 852, true);
    render(<Both />);
    act(() => { addMemo(300, 300); });
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0].dataset.canvasControl).toBe("undo");
  });

  it("펜을 뗀 직후의 손바닥은 누르지 못하고, 펜과 잠시 뒤의 손가락은 누른다", async () => {
    screenOf(1194, 834, true);
    const id = await boot();
    render(<Both />);
    write(id);
    pointer(document.body, "pointerdown", "pen", 9);
    pointer(document.body, "pointerup", "pen", 9);
    // 뗀 직후의 손바닥
    tap(buttons()[0], "touch", 5);
    expect(card(id).overlay).not.toBe("");
    tap(buttons()[0], "pen", 9);
    expect(card(id).overlay ?? "").toBe("");
    write(id);
    await sleep(AFTER_PEN_MS + 50);
    tap(buttons()[0], "touch", 6);
    expect(card(id).overlay ?? "").toBe("");
  });
});
