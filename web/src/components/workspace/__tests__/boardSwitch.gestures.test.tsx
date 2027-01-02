import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { useStorage } from "@/state/storage";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readNote, readNotes, readStrokes } from "@/state/ydoc/model";
import { addMemo, bootBoard, setupNavigatorStorage, teardown, ws } from "./undoTestKit";

// 손을 떼기 전에 보드가 바뀐다 — 끌던 카드와 그리던 획은 떠나는 보드에 남고 새 보드에 쓰지 않는다.

const storePhoto = vi.hoisted(() => vi.fn());
vi.mock("@/components/workspace/canvasCapture", async (original) => ({
  ...(await original<typeof import("@/components/workspace/canvasCapture")>()),
  storePhoto,
}));

let a = "";
let b = "";

beforeEach(async () => {
  setupNavigatorStorage();
  Object.assign(window, { innerWidth: 1024, innerHeight: 768 });
  await bootBoard();
  a = ws().currentBoardId;
  b = await ws().createBoard("B", { navigate: false });
  await useStorage.getState().init();
  // 준비하며 바꾼 보드의 페이드가 끝난 뒤 시작한다 — 페이드 중에는 새 획을 받지 않는다.
  await vi.waitFor(() => expect(ws().boardTransitioning).toBe(false));
});
afterEach(async () => {
  ws().releaseTool();
  await teardown();
});

async function mount() {
  const { container } = render(<I18nProvider locale="ko"><Canvas /></I18nProvider>);
  await act(async () => {});
  return container.querySelector<HTMLElement>("[data-canvas-root]")!;
}
const docOf = async (id: string) => {
  const handle = getOrOpenBoardDoc(id);
  await handle.whenLoaded;
  return handle.doc;
};
const switchToB = () => act(async () => { await ws().setCurrentBoard(b); });

function pointer(target: Element, type: "pointerDown" | "pointerMove" | "pointerUp", x: number, y: number) {
  const ev = createEvent[type](target, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(ev, "pointerId", { value: 1 });
  Object.defineProperty(ev, "pointerType", { value: "mouse" });
  fireEvent(target, ev);
}

describe("손짓이 보드 전환을 넘긴다", () => {
  it("끌던 카드는 바뀌던 순간의 자리로 떠난 보드에 남는다", async () => {
    const id = addMemo(100, 100);
    ws().clearSelection();
    const root = await mount();
    fireEvent.mouseDown(root.querySelector(`[data-card-id="${id}"]`)!, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientX: 60, clientY: 40 });
    expect(ws().draggingId).toBe(id);
    await switchToB();
    expect(ws().draggingId).toBeNull();
    fireEvent.mouseMove(window, { clientX: 300, clientY: 300 });
    fireEvent.mouseUp(window, { clientX: 300, clientY: 300 });
    expect(readNote(await docOf(a), id)).toMatchObject({ x: 160, y: 140 });
    expect(readNotes(await docOf(b))).toEqual([]);
  });

  it("그리던 획은 거기까지 떠난 보드에 남고 새 보드에는 없다", async () => {
    const root = await mount();
    act(() => ws().holdMarker("black"));
    pointer(root, "pointerDown", 500, 500);
    pointer(root, "pointerMove", 540, 540);
    await switchToB();
    pointer(root, "pointerMove", 700, 700);
    pointer(root, "pointerUp", 700, 700);
    const [stroke, ...rest] = readStrokes(await docOf(a));
    expect(rest).toEqual([]);
    expect(stroke.points.at(-1)).toMatchObject({ x: 540, y: 540 });
    expect(readStrokes(await docOf(b))).toEqual([]);
  });

  it("붙여넣은 사진은 저장이 늦어도 붙여넣은 보드에 놓인다", async () => {
    await mount();
    let saved!: (v: unknown) => void;
    storePhoto.mockReturnValue(new Promise((r) => (saved = r)));
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    const file = new File(["x"], "p.png", { type: "image/png" });
    Object.assign(paste, { clipboardData: { files: [file], items: [], getData: () => "" } });
    fireEvent(window, paste);
    await switchToB();
    await act(async () => {
      saved({ ref: "opfs://p.png", mediaType: "image/png", naturalW: 10, naturalH: 10 });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(readNotes(await docOf(a)).map((n) => n.attachmentRef)).toEqual(["opfs://p.png"]);
    expect(readNotes(await docOf(b))).toEqual([]);
    expect(ws().cards).toEqual([]);
  });
});
