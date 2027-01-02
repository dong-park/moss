import { act, fireEvent, render } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { Canvas } from "../Canvas";
import { overviewCanvas } from "../ZoomBar";
import { useMobileCanvas } from "../mobileCanvas";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { addMemo, bootBoard, card, expectGroupClosed, note, pressUndo, readyCheck, setupNavigatorStorage, teardown, um } from "./undoTestKit";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({ default: () => <div />, ExpandedMarkdownEditor: () => <div /> }));
// jsdom has no PointerEvent constructor; retain pointer identity/type for React and native listeners.
function pointer(el: Element | Window, type: string, id: number, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: "touch" } });
  fireEvent(el, event);
}
function mount() {
  const view = render(<I18nProvider locale="ko"><Canvas /></I18nProvider>);
  const root = view.container.querySelector<HTMLElement>('[data-canvas-root]')!;
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ left: 20, top: 40, width: 390, height: 700 } as DOMRect);
  return { ...view, root };
}
beforeEach(() => {
  setupNavigatorStorage();
  useMobileCanvas.getState().close();
  useWorkspace.setState({ cards: [], connections: [], canvasHasFitted: true, currentBoardId: "touch-test", penMode: false, viewport: { x: 0, y: 0, scale: 1 } });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await teardown(); });
it("pans empty canvas, pinches around the measured centroid and rebases after lifting a finger", () => {
  const { root } = mount();
  pointer(root, "pointerdown", 1, 100, 100);
  pointer(window, "pointermove", 1, 130, 120);
  expect(useWorkspace.getState().viewport).toEqual({ x: 30, y: 20, scale: 1 });
  pointer(root, "pointerdown", 2, 230, 120);
  pointer(window, "pointermove", 2, 250, 120);
  const v = useWorkspace.getState().viewport;
  expect(v.scale).toBeCloseTo(1.2); // fingers 100px -> 120px apart, no longer capped at 110%
  expect((190 - 20 - v.x) / v.scale).toBeCloseTo(130);
  pointer(window, "pointerup", 2, 250, 120);
  pointer(window, "pointermove", 1, 135, 125);
  expect(useWorkspace.getState().viewport.x).toBeCloseTo(v.x + 5);
  pointer(window, "pointercancel", 1, 135, 125);
  pointer(window, "pointermove", 1, 200, 200);
  expect(useWorkspace.getState().viewport.x).toBeCloseTo(v.x + 5);
});
it("tap selects; long press drag uses the real membership and undo boundary", async () => {
  const b = await bootBoard();
  const f = useWorkspace.getState().addFrameAt(0, 0);
  useWorkspace.getState().resizeFrame(f, { width: 800, height: 600 });
  const id = addMemo(1000, 1000);
  await readyCheck(b);
  useWorkspace.setState({ canvasHasFitted: true, viewport: { x: 0, y: 0, scale: 1 } });
  const { container } = mount();
  const el = container.querySelector(`[data-card-id="${id}"]`)!;
  pointer(el, "pointerdown", 1, 1000, 1000);
  pointer(window, "pointerup", 1, 1000, 1000);
  expect(useWorkspace.getState().selectedIds).toEqual([id]);
  // Keep IndexedDB macrotasks real while controlling gesture/debounce time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  pointer(el, "pointerdown", 1, 1000, 1000);
  act(() => vi.advanceTimersByTime(450));
  pointer(window, "pointermove", 1, 200, 200);
  pointer(window, "pointerup", 1, 200, 200);
  expect(note(id)).toMatchObject({ x: 200, y: 200, frameId: f });
  expectGroupClosed();
  expect(um().undoStack).toHaveLength(1);
  pressUndo();
  expect(card(id)).toMatchObject({ x: 1000, y: 1000 });
});
it("fit all includes frame cards and dispersed cards below the automatic fit minimum", () => {
  useWorkspace.setState({ cards: [{ id: "a", kind: "frame", x: -10000, y: -5000, width: 240, height: 160, content: "" }, { id: "b", kind: "text", x: 10000, y: 5000, width: 240, content: "" }] });
  useWorkspace.getState().fitAllCards({ width: 390, height: 700 });
  const v = useWorkspace.getState().viewport;
  expect(v.scale).toBeLessThan(0.25);
  for (const c of useWorkspace.getState().cards) {
    expect(c.x * v.scale + v.x).toBeGreaterThanOrEqual(24);
    expect((c.x + c.width) * v.scale + v.x).toBeLessThanOrEqual(366);
    expect(c.y * v.scale + v.y).toBeGreaterThanOrEqual(64);
    expect((c.y + (c.height ?? 160)) * v.scale + v.y).toBeLessThanOrEqual(604);
  }
});
it.each(["second finger", "pointercancel", "lostpointercapture", "unmount"])("%s closes an active drag without dropping in trash", async (reason) => {
  const b = await bootBoard();
  const id = addMemo(100, 100);
  await readyCheck(b);
  useWorkspace.setState({ canvasHasFitted: true, viewport: { x: 0, y: 0, scale: 1 } });
  const { container, unmount } = mount();
  const el = container.querySelector(`[data-card-id="${id}"]`)!;
  const trash = document.createElement("div");
  trash.dataset.dockId = "trash";
  document.body.appendChild(trash);
  document.elementsFromPoint = () => [trash];
  // Keep IndexedDB macrotasks real while controlling gesture/debounce time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  pointer(el, "pointerdown", 1, 100, 100);
  act(() => vi.advanceTimersByTime(450));
  pointer(window, "pointermove", 1, 150, 150);
  expect(useWorkspace.getState().draggingId).toBe(id);
  if (reason === "second finger") pointer(el, "pointerdown", 2, 250, 150);
  else if (reason === "unmount") unmount();
  else pointer(window, reason, 1, 150, 150);
  expect(note(id)).toMatchObject({ x: 150, y: 150 });
  expect(useWorkspace.getState().draggingId).toBeNull();
  expect(useWorkspace.getState().dropTargetTrash).toBe(false);
  expectGroupClosed();
  expect(um().undoStack).toHaveLength(1);
  if (reason === "second finger") {
    pointer(window, "pointermove", 2, 260, 150);
    expect(useWorkspace.getState().viewport.scale).toBeCloseTo(1.1);
    expect(note(id)).toMatchObject({ x: 150, y: 150 });
    pointer(window, "pointerup", 2, 260, 150);
    pointer(window, "pointerup", 1, 150, 150);
  }
  pressUndo();
  expect(note(id)).toMatchObject({ x: 100, y: 100 });
});
it("moving before the hold deadline pans without dragging, and suppresses synthetic mouse selection", () => {
  useWorkspace.setState({ cards: [{ id: "a", kind: "text", x: 0, y: 0, width: 240, content: "" }] });
  const { root, container } = mount();
  const el = container.querySelector('[data-card-id="a"]')!;
  // Keep IndexedDB macrotasks real while controlling gesture/debounce time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  pointer(el, "pointerdown", 1, 100, 100);
  pointer(window, "pointermove", 1, 120, 110);
  act(() => vi.advanceTimersByTime(500));
  expect(useWorkspace.getState().viewport).toEqual({ x: 20, y: 10, scale: 1 });
  expect(useWorkspace.getState().draggingId).toBeNull();
  pointer(window, "pointerup", 1, 120, 110);
  fireEvent.mouseDown(el, { button: 0 });
  expect(useWorkspace.getState().selectedIds).toEqual([]);
  // Real control taps immediately after navigation must still work.
  fireEvent.click(root.querySelector('[aria-label="전체 보기"]')!);
  expect(useWorkspace.getState().viewport.scale).toBe(1);
  expect(useWorkspace.getState().viewport.x).toBeCloseTo(75);
});
it("a second finger or unmount clears a pending long press", () => {
  useWorkspace.setState({ cards: [{ id: "a", kind: "text", x: 0, y: 0, width: 240, content: "" }] });
  const { root, container, unmount } = mount();
  const el = container.querySelector('[data-card-id="a"]')!;
  // Keep IndexedDB macrotasks real while controlling gesture/debounce time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  pointer(el, "pointerdown", 1, 100, 100);
  pointer(el, "pointerdown", 2, 200, 100);
  act(() => vi.advanceTimersByTime(500));
  expect(useWorkspace.getState().selectedIds).toEqual([]);
  pointer(window, "pointerup", 2, 200, 100);
  pointer(window, "pointerup", 1, 100, 100);
  pointer(el, "pointerdown", 3, 100, 100);
  unmount();
  act(() => vi.advanceTimersByTime(500));
  pointer(window, "pointermove", 3, 200, 200);
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });
  expect(root.isConnected).toBe(false);
});
it("editable controls and pen mode receive touch input without canvas navigation", () => {
  const { root } = mount();
  const input = document.createElement("input");
  root.appendChild(input);
  pointer(input, "pointerdown", 1, 100, 100);
  pointer(window, "pointermove", 1, 200, 200);
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });
  useWorkspace.setState({ penMode: true });
  pointer(root, "pointerdown", 2, 100, 100);
  pointer(window, "pointermove", 2, 200, 200);
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });
});
it("overview uses measured canvas bounds, includes a frame-only canvas and handles empty", () => {
  mount();
  useWorkspace.setState({ cards: [{ id: "b", kind: "frame", x: 3000, y: 4000, width: 240, height: 160, content: "" }] });
  // 폰에는 줌 바가 없다 — 계정 메뉴의 「전체 보기」가 같은 overviewCanvas 를 부른다.
  act(() => overviewCanvas());
  const v = useWorkspace.getState().viewport;
  expect(v.scale).toBe(1);
  expect(3000 + v.x).toBeCloseTo(75);
  // 아래는 + 단추 줄 88px, 위는 위 줄 68px 에 판 이름표 24px — (92 + 700 - 88) / 2 - 80.
  expect(4000 + v.y).toBeCloseTo(272);
  useWorkspace.setState({ cards: [] });
  act(() => overviewCanvas());
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });
});
it("pinch can return to a fitted scale below MIN_SCALE without jumping to 25%", () => {
  const { root } = mount();
  useWorkspace.setState({ viewport: { x: 10, y: 20, scale: 0.02 } });
  pointer(root, "pointerdown", 1, 100, 100);
  pointer(root, "pointerdown", 2, 200, 100);
  pointer(window, "pointermove", 2, 250, 100);
  expect(useWorkspace.getState().viewport.scale).toBeCloseTo(0.03);
  pointer(window, "pointermove", 2, 200, 100);
  const restored = useWorkspace.getState().viewport;
  expect(restored.x).toBeCloseTo(10, 12);
  expect(restored.y).toBeCloseTo(20, 12);
  expect(restored.scale).toBeCloseTo(0.02, 12);
  pointer(window, "pointerup", 2, 200, 100);
  pointer(window, "pointerup", 1, 100, 100);
});
it("fit all uses the square memo bounds when height is absent", () => {
  useWorkspace.setState({ cards: [{ id: "a", kind: "text", x: 0, y: 0, width: 800, content: "" }] });
  useWorkspace.getState().fitAllCards({ width: 1200, height: 700 });
  const v = useWorkspace.getState().viewport;
  expect(v.scale).toBeCloseTo(540 / 800);
  expect(800 * v.scale + v.y).toBeCloseTo(604);
});

it.each([0.25, 0.5, 1])("native touch on SE resize owns the gesture at scale %s, without moving card or world", async (scale) => {
  const b = await bootBoard();
  const id = addMemo(100, 100);
  await readyCheck(b);
  useWorkspace.setState({ selectedIds: [id], editingId: null, canvasHasFitted: true, viewport: { x: 0, y: 0, scale } });
  useMobileCanvas.getState().resize(id);
  const { container } = mount();
  const el = container.querySelector(`[data-card-id="${id}"] [data-resize-handle="se"]`)!;
  expect(el).not.toBeNull();
  const w = card(id).width;
  pointer(el, "pointerdown", 1, 200, 200);
  pointer(window, "pointermove", 1, 248, 224);
  pointer(window, "pointerup", 1, 248, 224);
  expect(card(id)).toMatchObject({ width: w + 48 / scale, height: w + 24 / scale, x: 100, y: 100 });
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale });
  expectGroupClosed();
  expect(um().undoStack).toHaveLength(1);
  pressUndo();
  expect(note(id)).toMatchObject({ width: w, x: 100, y: 100 });
});

it.each(["second finger", "pointercancel", "lostpointercapture", "unmount"])("%s ends resize ownership and never converts the remaining gesture to pan", async (reason) => {
  const b = await bootBoard();
  const id = addMemo(100, 100);
  await readyCheck(b);
  useWorkspace.setState({ selectedIds: [id], editingId: null, canvasHasFitted: true, viewport: { x: 0, y: 0, scale: 0.5 } });
  useMobileCanvas.getState().resize(id);
  const { container, root, unmount } = mount();
  const el = container.querySelector(`[data-card-id="${id}"] [data-resize-handle="se"]`)!;
  const captured = new Set<number>();
  el.setPointerCapture = vi.fn((id) => { captured.add(id); });
  el.hasPointerCapture = (id) => captured.has(id);
  el.releasePointerCapture = vi.fn((id) => { captured.delete(id); });
  root.setPointerCapture = vi.fn();
  pointer(el, "pointerdown", 11, 200, 200);
  expect(el.setPointerCapture).toHaveBeenCalledWith(11);
  expect(root.setPointerCapture).not.toHaveBeenCalled();
  pointer(window, "pointermove", 11, 220, 210);
  const resized = card(id).width;
  expect(resized).toBe(280);
  if (reason === "second finger") pointer(root, "pointerdown", 12, 300, 200);
  else if (reason === "unmount") unmount();
  else pointer(window, reason, 11, 220, 210);
  expect(el.releasePointerCapture).toHaveBeenCalledWith(11);
  expectGroupClosed();
  expect(um().undoStack).toHaveLength(1);
  // Capture loss from cancellation must not count as a physical lift of finger 11.
  pointer(el, "lostpointercapture", 11, 220, 210);
  pointer(window, "pointermove", 11, 260, 230);
  if (reason === "second finger") {
    pointer(window, "pointermove", 12, 340, 230);
    pointer(window, "pointerup", 12, 340, 230);
    pointer(window, "pointermove", 11, 280, 240);
  }
  expect(card(id).width).toBe(resized);
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 0.5 });
  pointer(window, "pointerup", 11, 280, 240);
  if (reason !== "unmount") {
    pointer(root, "pointerdown", 13, 100, 100);
    pointer(window, "pointermove", 13, 110, 105);
    pointer(window, "pointerup", 13, 110, 105);
    expect(useWorkspace.getState().viewport).toEqual({ x: 10, y: 5, scale: 0.5 });
  }
  pressUndo();
  expect(note(id)?.width).toBe(240);
});

it("a resize handle used as the second finger cannot start resize or leave a pan active", () => {
  useWorkspace.setState({ cards: [{ id: "a", kind: "text", x: 100, y: 100, width: 240, content: "" }], selectedIds: ["a"], editingId: null });
  useMobileCanvas.getState().resize("a");
  const { container, root } = mount();
  const el = container.querySelector('[data-resize-handle="se"]')!;
  pointer(root, "pointerdown", 1, 100, 100);
  pointer(el, "pointerdown", 2, 200, 200);
  pointer(window, "pointermove", 1, 130, 120);
  pointer(window, "pointermove", 2, 240, 240);
  expect(card("a").width).toBe(240);
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });
  pointer(window, "pointerup", 2, 240, 240);
  pointer(window, "pointermove", 1, 160, 150);
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });
  pointer(window, "pointerup", 1, 160, 150);
});
it.each(["mouse", "pen"])("Space + %s drag on a resize grip pans without resizing or starting an undo action", async(pointerType)=>{
 const b=await bootBoard();const id=addMemo(100,100);await readyCheck(b);
 useWorkspace.setState({selectedIds:[id],editingId:null,canvasHasFitted:true,viewport:{x:0,y:0,scale:1}});
 useMobileCanvas.getState().resize(id);
 const {container}=mount();
 fireEvent.keyDown(window,{code:"Space",key:" "});
 const el=container.querySelector('[data-resize-handle="se"]')!;
 const e=new MouseEvent("pointerdown",{bubbles:true,cancelable:true,button:0,clientX:200,clientY:200});
 Object.defineProperties(e,{pointerId:{value:44},pointerType:{value:pointerType}});expect(fireEvent(el,e)).toBe(true);
 fireEvent.mouseDown(el,{button:0,clientX:200,clientY:200});
 const move=new MouseEvent("pointermove",{bubbles:true,clientX:248,clientY:224});Object.defineProperty(move,"pointerId",{value:44});fireEvent(window,move);
 fireEvent.mouseMove(window,{clientX:248,clientY:224});fireEvent.mouseUp(window);fireEvent.keyUp(window,{code:"Space",key:" "});
 expect(card(id).width).toBe(240);expect(useWorkspace.getState().viewport).toEqual({x:48,y:24,scale:1});
 expectGroupClosed();expect(um().undoStack).toHaveLength(0);
});

it("offers touch editing for an existing todo without relying on synthetic double-click", () => {
  vi.stubGlobal("innerWidth", 390);
  useWorkspace.setState({ cards: [{ id: "todo", kind: "text", x: 20, y: 20, width: 240, content: "- [ ] first item" }], editingId: null, expandedCardId: null, selectedIds: [] });
  const { container } = mount();
  const el = container.querySelector('[data-card-id="todo"]')!;
  pointer(el, "pointerdown", 1, 50, 50);
  pointer(window, "pointerup", 1, 50, 50);
  const toolbar = container.querySelector('[role="toolbar"][data-mobile-card-controls]')!;
  expect(toolbar).toBeTruthy();
  fireEvent.click(toolbar.querySelector("button")!);
  expect(useWorkspace.getState()).toMatchObject({ expandedCardId: "todo", expandedCardMode: "edit", editingId: null });
});

it("the visible move handle drags only the selected note immediately and keeps undo", async () => {
  vi.stubGlobal("innerWidth", 390);
  const b = await bootBoard();
  const id = addMemo(100, 100);
  await readyCheck(b);
  useWorkspace.setState({ selectedIds: [id], editingId: null, expandedCardId: null, canvasHasFitted: true, viewport: { x: 0, y: 0, scale: 0.5 } });
  const { container } = mount();
  const handle = container.querySelector('[aria-label="끌어서 이동"]')!;
  expect(handle).toBeTruthy();
  pointer(handle, "pointerdown", 1, 100, 100);
  pointer(handle, "pointermove", 1, 125, 110);
  pointer(handle, "pointerup", 1, 125, 110);
  expect(note(id)).toMatchObject({ x: 150, y: 120 });
  expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 0.5 });
  expectGroupClosed();
  expect(um().undoStack).toHaveLength(1);
  pressUndo();
  expect(note(id)).toMatchObject({ x: 100, y: 100 });
});
it("tapping empty canvas clears card and wall-stroke selection; a pan or connect tap keeps it", () => {
  useWorkspace.setState({ cards: [{ id: "a", kind: "text", x: 0, y: 0, width: 240, content: "" }] });
  const { root, container } = mount();
  const el = container.querySelector('[data-card-id="a"]')!;
  pointer(el, "pointerdown", 1, 50, 50);
  pointer(window, "pointerup", 1, 50, 50);
  expect(useWorkspace.getState().selectedIds).toEqual(["a"]);
  // A drag past 8px is a pan, not a tap.
  pointer(root, "pointerdown", 1, 300, 300);
  pointer(window, "pointermove", 1, 320, 300);
  pointer(window, "pointerup", 1, 320, 300);
  expect(useWorkspace.getState().selectedIds).toEqual(["a"]);
  // A pinch is not a tap either, even after the second finger lifts.
  pointer(root, "pointerdown", 1, 300, 300);
  pointer(root, "pointerdown", 2, 340, 300);
  pointer(window, "pointerup", 2, 340, 300);
  pointer(window, "pointerup", 1, 300, 300);
  expect(useWorkspace.getState().selectedIds).toEqual(["a"]);
  useWorkspace.getState().selectWallStrokes(["s1"]);
  pointer(root, "pointerdown", 1, 300, 300);
  pointer(window, "pointermove", 1, 304, 303);
  pointer(window, "pointerup", 1, 304, 303);
  expect(useWorkspace.getState().selectedIds).toEqual([]);
  expect(useWorkspace.getState().selectedWallStrokeIds ?? []).toEqual([]);
});

/** 카드 위에 두 손가락을 대고 간격을 from에서 to로 바꾼다. 가운데는 (200, 200)이다. */
function pinch(el: Element, from: number, to: number) {
  pointer(el, "pointerdown", 1, 200 - from / 2, 200);
  pointer(el, "pointerdown", 2, 200 + from / 2, 200);
  for (let i = 1; i <= 4; i++) {
    const d = from + ((to - from) * i) / 4;
    pointer(window, "pointermove", 1, 200 - d / 2, 200);
    pointer(window, "pointermove", 2, 200 + d / 2, 200);
  }
}
const lift = () => { pointer(window, "pointerup", 2, 0, 0); pointer(window, "pointerup", 1, 0, 0); };
const STILL = { x: 0, y: 0, scale: 1 };
const photo = { id: "p", kind: "photo" as const, x: 100, y: 100, width: 200, height: 150, content: "", attachmentRef: "opfs:x.jpg" };

it("두 손가락을 메모 위에서 벌리면 메모만 커지고, 되돌리기 한 번에 돌아간다", async () => {
  const b = await bootBoard();
  const id = addMemo(100, 100);
  await readyCheck(b);
  useWorkspace.setState({ canvasHasFitted: true, selectedIds: [], viewport: STILL });
  const { container } = mount();
  const before = card(id)!;
  const el = container.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!;
  vi.spyOn(el, "offsetHeight", "get").mockReturnValue(before.width);
  pinch(el, 100, 150);
  lift();
  const after = card(id)!;
  expect(after.width).toBeCloseTo(before.width * 1.5);
  expect(after.height).toBeCloseTo(before.width * 1.5);
  expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2); // 가운데는 제자리
  expect(useWorkspace.getState().viewport).toEqual(STILL);
  expectGroupClosed();
  expect(um().undoStack).toHaveLength(1);
  pressUndo();
  expect(card(id)).toMatchObject({ x: before.x, y: before.y, width: before.width });
});

it("사진은 비율을 지키고, 한 손가락을 먼저 떼도 화면이 밀리지 않는다", () => {
  useWorkspace.setState({ cards: [photo], selectedIds: [] });
  const { container } = mount();
  pinch(container.querySelector('[data-card-id="p"]')!, 100, 200);
  pointer(window, "pointerup", 2, 300, 200);
  pointer(window, "pointermove", 1, 50, 300);
  pointer(window, "pointerup", 1, 50, 300);
  expect(card("p")).toMatchObject({ width: 400, height: 300, x: 0, y: 25 });
  expect(useWorkspace.getState().viewport).toEqual(STILL);
});

it("두 손가락을 나란히 밀면 카드는 그대로고 화면이 움직인다", () => {
  useWorkspace.setState({ cards: [photo], selectedIds: [] });
  const { container } = mount();
  const el = container.querySelector('[data-card-id="p"]')!;
  pointer(el, "pointerdown", 1, 150, 150);
  pointer(el, "pointerdown", 2, 250, 150);
  for (let y = 154; y <= 200; y += 4) { pointer(window, "pointermove", 1, 150, y); pointer(window, "pointermove", 2, 250, y); }
  lift();
  expect(card("p")).toMatchObject({ width: 200, height: 150, x: 100, y: 100 });
  expect(useWorkspace.getState().viewport.y).toBeGreaterThan(30);
});

it("한 손가락이 카드 밖이면 화면이 확대된다", () => {
  useWorkspace.setState({ cards: [photo], selectedIds: [] });
  const { root, container } = mount();
  pointer(container.querySelector('[data-card-id="p"]')!, "pointerdown", 1, 150, 200);
  pointer(root, "pointerdown", 2, 250, 200);
  pointer(window, "pointermove", 2, 350, 200);
  lift();
  expect(card("p")).toMatchObject({ width: 200 });
  expect(useWorkspace.getState().viewport.scale).toBeCloseTo(2);
});

it.each(["판", "폰의 카드"])("%s는 골랐을 때만 두 손가락으로 크기가 바뀐다", (what) => {
  if (what === "폰의 카드") vi.stubGlobal("innerWidth", 390);
  const target = what === "판" ? { ...photo, kind: "frame" as const, attachmentRef: undefined, width: 400, height: 300 } : photo;
  useWorkspace.setState({ cards: [target], selectedIds: [] });
  const { container } = mount();
  const el = container.querySelector('[data-card-id="p"]')!;
  pinch(el, 100, 150);
  lift();
  expect(card("p")!.width).toBe(target.width);
  expect(useWorkspace.getState().viewport.scale).toBeCloseTo(1.5);
  act(() => useWorkspace.setState({ selectedIds: ["p"], viewport: STILL }));
  pinch(el, 100, 150);
  lift();
  expect(card("p")!.width).toBeCloseTo(target.width * 1.5);
  expect(useWorkspace.getState().viewport).toEqual(STILL);
});
