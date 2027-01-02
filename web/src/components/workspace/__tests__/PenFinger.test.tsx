import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { AFTER_PEN_MS, __resetPenInputForTest, isPenDevice, PEN_DEVICE_KEY } from "@/state/marker/penInput";
import { useWorkspace } from "@/state/workspace";
import { Canvas } from "../Canvas";
import { useMobileCanvas } from "../mobileCanvas";
import { drag, point, touchEvent } from "./penFingerKit";
import { addMemo, bootBoard, readyCheck, setupNavigatorStorage, teardown, um } from "./undoTestKit";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({ default: () => <div />, ExpandedMarkdownEditor: () => <div /> }));

const ws = () => useWorkspace.getState();
const START = { x: 0, y: 0, scale: 1 };
const original = { w: 0, h: 0 };
let memo = "";

const setSize = (w: number, h: number) => {
  Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: h, configurable: true, writable: true });
};
const memoCard = () => ws().cards.find((c) => c.id === memo)!;
const inkOf = (): number => JSON.parse(memoCard().overlay || '{"paths":[]}').paths.length;

beforeEach(async () => {
  Object.assign(original, { w: window.innerWidth, h: window.innerHeight });
  setSize(1180, 820);
  setupNavigatorStorage();
  __resetPenInputForTest();
  useMobileCanvas.getState().close();
  document.elementsFromPoint = () => [];
  // jsdom에는 배치가 없다. 메모 상자의 화면 크기를 흉내 낸다 — 메모 획은 상자 밖을 잘라 낸다.
  const size = 240;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(size);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(size);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return (this.dataset.cardId ? { left: 100, top: 100, width: size, height: size } : { left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
  });
  const board = await bootBoard();
  memo = addMemo(100, 100);
  await readyCheck(board);
  useWorkspace.setState({
    canvasHasFitted: true, viewport: START, heldTool: null, wallStrokes: [], markerUndoStack: [], markerRedoStack: [],
    selectedIds: [], selectedWallStrokeIds: [], editingId: null,
  });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useWorkspace.setState({ heldTool: null });
  await teardown();
  __resetPenInputForTest();
  setSize(original.w, original.h);
});

function mount() {
  const view = render(<I18nProvider locale="ko"><Canvas /></I18nProvider>);
  const root = view.container.querySelector<HTMLElement>("[data-canvas-root]")!;
  const card = view.container.querySelector<HTMLElement>(`[data-card-id="${memo}"]`)!;
  return { ...view, root, card, ink: () => card.querySelector<Element>("[data-drawing-layer]") ?? card };
}
/** 펜을 한 번 찍어 펜을 쓰는 기기로 만들고, 찍힌 점은 지운다. */
function usedPen(root: Element) {
  drag("pen", root, 90, [900, 700], [905, 705]);
  useWorkspace.setState({ wallStrokes: [], markerUndoStack: [] });
}
const hold = (tool: "marker" | "cloth") => act(() => (tool === "marker" ? ws().holdMarker("black") : ws().holdCloth()));

describe("1. 펜을 쓴 기기를 기억한다", () => {
  it("펜이 닿으면 이 기기에만 적고, 새로고침해도 남는다", () => {
    const { root } = mount();
    point("pen", root, "hover", 9, 500, 500);
    drag("touch", root, 1, [500, 500], [540, 500]);
    expect(isPenDevice()).toBe(false);
    drag("pen", root, 9, [500, 500], [540, 500]);
    expect(isPenDevice()).toBe(true);
    expect(localStorage.getItem(PEN_DEVICE_KEY)).toBe("1");
  });

  it("저장된 기록이 있으면 첫 손가락부터 그리지 않는다", () => {
    localStorage.setItem(PEN_DEVICE_KEY, "1");
    const { root } = mount();
    hold("marker");
    drag("touch", root, 1, [500, 500], [540, 530]);
    expect(ws().wallStrokes).toHaveLength(0);
    expect(ws().viewport).toEqual({ x: 40, y: 30, scale: 1 });
  });

  it("펜이 닿은 적 없으면 손가락과 마우스로 벽과 메모에 그린다", () => {
    const { root, ink } = mount();
    hold("marker");
    drag("touch", root, 1, [500, 500], [540, 530]);
    drag("mouse", root, 2, [500, 600], [540, 630]);
    expect(ws().wallStrokes).toHaveLength(2);
    drag("touch", ink(), 3, [120, 120], [160, 160]);
    expect(inkOf()).toBe(1);
    expect(ws().viewport).toEqual(START);
  });
});

describe("2. 펜을 쓴 기기의 손가락은 도구를 들고도 이동만 한다", () => {
  it.each(["marker", "cloth"] as const)("%s: 빈 곳과 메모 위에서 한 손가락은 화면을 옮긴다", (tool) => {
    const { root, ink } = mount();
    usedPen(root);
    act(() => {
      ws().addWallStroke({ points: [{ x: 500, y: 500 }, { x: 560, y: 560 }], color: "black", width: "thin" });
    });
    hold(tool);
    drag("touch", root, 1, [500, 500], [560, 560]);
    expect(ws().viewport).toEqual({ x: 60, y: 60, scale: 1 });
    drag("touch", ink(), 2, [150, 150], [170, 160]);
    expect(ws().viewport).toEqual({ x: 80, y: 70, scale: 1 });
    expect(ws().wallStrokes).toHaveLength(1);
    expect(inkOf()).toBe(0);
    expect(ws().selectedIds).toEqual([]);
  });

  it("메모를 톡 치거나 오래 눌러 밀어도 고르거나 끌지 않는다", () => {
    const { root, ink } = mount();
    usedPen(root);
    hold("marker");
    point("touch", ink(), "down", 1, 150, 150);
    point("touch", ink(), "up", 1, 150, 150);
    expect(ws().selectedIds).toEqual([]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    point("touch", ink(), "down", 2, 150, 150);
    act(() => vi.advanceTimersByTime(600));
    point("touch", window, "move", 2, 200, 150);
    point("touch", window, "up", 2, 200, 150);
    expect(memoCard()).toMatchObject({ x: 100, y: 100 });
    expect(ws().viewport).toEqual({ x: 50, y: 0, scale: 1 });
    expect(ws().selectedIds).toEqual([]);
  });

  it("두 손가락은 메모 위에서도 확대한다", () => {
    const { root, ink } = mount();
    usedPen(root);
    hold("marker");
    point("touch", ink(), "down", 1, 150, 150);
    point("touch", root, "down", 2, 250, 150);
    point("touch", window, "move", 2, 300, 150);
    expect(ws().viewport.scale).toBeCloseTo(1.5);
    point("touch", window, "up", 2, 300, 150);
    point("touch", window, "up", 1, 150, 150);
    expect(ws().wallStrokes).toHaveLength(0);
    expect(inkOf()).toBe(0);
  });

  it("도구를 안 들면 톡 쳐서 고르고 길게 눌러 옮긴다", () => {
    const { root, card } = mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    usedPen(root);
    act(() => vi.advanceTimersByTime(AFTER_PEN_MS)); // 펜을 뗀 직후의 터치는 고르지 않는다(7번).
    point("touch", card, "down", 1, 150, 150);
    point("touch", card, "up", 1, 150, 150);
    expect(ws().selectedIds).toEqual([memo]);
    point("touch", card, "down", 2, 150, 150);
    act(() => vi.advanceTimersByTime(450));
    point("touch", window, "move", 2, 200, 150);
    point("touch", window, "up", 2, 200, 150);
    expect(memoCard()).toMatchObject({ x: 150, y: 100 });
  });

  it("독처럼 캔버스 위에 뜬 화면의 손가락은 가로채지 않는다", () => {
    const { root } = mount();
    usedPen(root);
    hold("marker");
    const button = document.createElement("button");
    root.appendChild(button);
    expect(point("touch", button, "down", 1, 10, 10).defaultPrevented).toBe(false);
    point("touch", button, "move", 1, 60, 10);
    expect(ws().viewport).toEqual(START);
  });
});

describe("4. 쓰는 중 닿은 손바닥", () => {
  it.each([["빈 곳", "marker"], ["빈 곳", null], ["메모 위", "marker"], ["메모 위", null]] as const)(
    "%s, 든 도구 %s: 획이 온전하고 화면과 메모가 그대로다",
    (place, tool) => {
      const { root, card, ink } = mount();
      if (tool) hold(tool);
      const onMemo = place === "메모 위";
      const target = onMemo ? ink() : root;
      const at = onMemo ? 120 : 500;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      point("pen", target, "down", 9, at, at);
      point("pen", target, "move", 9, at + 20, at + 20);
      // 손바닥 둘이 메모와 빈 곳에 닿아 밀린다.
      point("touch", card, "down", 1, 180, 180);
      point("touch", root, "down", 2, 600, 300);
      act(() => vi.advanceTimersByTime(600));
      point("touch", card, "move", 1, 230, 200);
      point("touch", root, "move", 2, 700, 300);
      const penTarget = onMemo ? ink() : root;
      point("pen", penTarget, "move", 9, at + 40, at + 40);
      point("pen", penTarget, "up", 9, at + 40, at + 40);
      // 펜을 뗀 뒤에도 그 손을 뗄 때까지 무시한다.
      point("touch", card, "move", 1, 300, 300);
      point("touch", root, "move", 2, 800, 400);
      point("touch", card, "up", 1, 300, 300);
      point("touch", root, "up", 2, 800, 400);

      if (onMemo) {
        expect(inkOf()).toBe(1);
        expect(ws().wallStrokes).toHaveLength(0);
      } else {
        expect(ws().wallStrokes).toHaveLength(1);
        expect(ws().wallStrokes[0].points).toEqual([{ x: 500, y: 500 }, { x: 520, y: 520 }, { x: 540, y: 540 }]);
      }
      expect(ws().viewport).toEqual(START);
      expect(memoCard()).toMatchObject({ x: 100, y: 100 });
      expect(ws().selectedIds).toEqual([]);

      // 손을 뗀 뒤 새로 댄 손가락은 다시 화면을 옮긴다.
      point("touch", root, "down", 3, 600, 300);
      point("touch", root, "move", 3, 630, 300);
      expect(ws().viewport.x).toBe(30);
      point("touch", root, "up", 3, 630, 300);
    },
  );

  it("손바닥의 브라우저 스크롤과 click은 막고 펜은 쓰는 동안의 touchmove만 막는다", () => {
    const { root } = mount();
    point("pen", root, "down", 9, 500, 500);
    expect(touchEvent(root, "start", 70, "stylus").defaultPrevented).toBe(false);
    expect(touchEvent(root, "start", 71).defaultPrevented).toBe(true);
    expect(touchEvent(root, "move", 70, "stylus").defaultPrevented).toBe(true);
    expect(touchEvent(root, "move", 71).defaultPrevented).toBe(true);
    point("pen", root, "up", 9, 500, 500);
    expect(touchEvent(root, "end", 71).defaultPrevented).toBe(true);
    expect(touchEvent(root, "start", 72).defaultPrevented).toBe(false);
  });

  it("펜을 뗀 신호를 놓쳐도 펜이 떠서 움직이면 손가락이 풀린다", () => {
    const { root } = mount();
    point("pen", root, "down", 9, 500, 500);
    point("pen", root, "hover", 9, 510, 500);
    point("touch", root, "down", 1, 600, 300);
    point("touch", root, "move", 1, 640, 300);
    expect(ws().viewport.x).toBe(40);
  });
});

describe("5. 펜보다 먼저 닿은 손바닥", () => {
  it.each(["marker", null] as const)("든 도구 %s: 화면을 밀던 손바닥은 멈추고 첫 획이 남는다", (tool) => {
    const { root } = mount();
    if (tool) hold(tool);
    point("touch", root, "down", 1, 600, 600);
    point("touch", root, "move", 1, 604, 602);
    const held = ws().viewport;
    point("pen", root, "down", 9, 500, 500);
    point("touch", root, "move", 1, 700, 700);
    point("pen", root, "move", 9, 540, 540);
    point("pen", root, "up", 9, 540, 540);
    point("touch", root, "move", 1, 750, 750);
    point("touch", root, "up", 1, 750, 750);
    expect(ws().wallStrokes).toHaveLength(1);
    expect(ws().wallStrokes[0].points).toHaveLength(2);
    expect(ws().viewport).toEqual(held);
  });

  it("손바닥 둘이 먼저 닿아 있어도 첫 획이 남는다", () => {
    const { root } = mount();
    hold("marker");
    point("touch", root, "down", 1, 600, 600);
    point("touch", root, "down", 2, 700, 600);
    drag("pen", root, 9, [500, 500], [540, 540]);
    point("touch", root, "move", 2, 800, 600);
    expect(ws().wallStrokes).toHaveLength(1);
    expect(ws().viewport).toEqual(START);
  });

  it("메모에 얹힌 손바닥의 길게 누르기가 취소되고 메모 위 첫 획이 남는다", () => {
    const { card, ink } = mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    point("touch", card, "down", 1, 180, 180);
    act(() => vi.advanceTimersByTime(300));
    point("pen", card, "down", 9, 120, 120);
    act(() => vi.advanceTimersByTime(300));
    point("touch", window, "move", 1, 250, 250);
    point("pen", ink(), "move", 9, 150, 150);
    point("pen", ink(), "up", 9, 150, 150);
    point("touch", window, "up", 1, 250, 250);
    expect(inkOf()).toBe(1);
    expect(ws().selectedIds).toEqual([]);
    expect(ws().draggingId).toBeNull();
    expect(memoCard()).toMatchObject({ x: 100, y: 100 });
  });

  it("손바닥이 이미 끌던 메모는 제자리로 돌아가고 고르기와 되돌리기 기록도 남지 않는다", () => {
    const { root, card } = mount();
    const steps = um().undoStack.length;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    point("touch", card, "down", 1, 150, 150);
    act(() => vi.advanceTimersByTime(450));
    point("touch", window, "move", 1, 220, 180);
    expect(memoCard()).toMatchObject({ x: 170, y: 130 });
    drag("pen", root, 9, [500, 500], [540, 540]);
    point("touch", window, "move", 1, 300, 300);
    point("touch", window, "up", 1, 300, 300);
    expect(memoCard()).toMatchObject({ x: 100, y: 100 });
    expect(ws().selectedIds).toEqual([]);
    expect(ws().draggingId).toBeNull();
    // 펜으로 쓴 획 하나만 쌓인다(D9 변경: 벽 획도 보드 기록에 든다). 끌기는 안 남는다.
    expect(um().undoStack).toHaveLength(steps + 1);
    expect(ws().wallStrokes).toHaveLength(1);
  });

  it("펜을 처음 쓰는 기기에서 손바닥이 그리던 선은 버리고 펜 획만 남긴다", () => {
    const { root, ink } = mount();
    hold("marker");
    point("touch", root, "down", 1, 600, 600);
    point("touch", root, "move", 1, 620, 620);
    drag("pen", root, 9, [500, 500], [540, 540]);
    point("touch", root, "up", 1, 620, 620);
    expect(ws().wallStrokes).toHaveLength(1);
    expect(ws().wallStrokes[0].points[0]).toEqual({ x: 500, y: 500 });

    __resetPenInputForTest();
    point("touch", ink(), "down", 2, 180, 180);
    point("touch", ink(), "move", 2, 190, 190);
    drag("pen", ink(), 9, [120, 120], [150, 150]);
    point("touch", ink(), "up", 2, 190, 190);
    expect(inkOf()).toBe(1);
  });

  it("먼저 닿은 손바닥을 떼도 click이 나지 않는다", () => {
    const { root } = mount();
    point("touch", root, "down", 1, 600, 600);
    expect(touchEvent(root, "start", 71).defaultPrevented).toBe(false);
    point("pen", root, "down", 9, 500, 500);
    expect(touchEvent(root, "end", 71).defaultPrevented).toBe(true);
  });
});

it("6. 펜을 쓴 기기에서 도구를 안 들어도 펜은 벽과 메모에 쓴다", () => {
  const { root, card, ink } = mount();
  usedPen(root);
  drag("pen", root, 9, [500, 500], [540, 540]);
  expect(ws().wallStrokes).toHaveLength(1);
  point("pen", card, "down", 9, 120, 120);
  point("pen", ink(), "move", 9, 150, 150);
  point("pen", ink(), "up", 9, 150, 150);
  expect(inkOf()).toBe(1);
  fireEvent.mouseDown(root);
  expect(ws().heldTool).toBeNull();
});

describe("7. 펜으로 쓰는 동안 크기 조절과 메모 막대가 뜨지 않는다", () => {
  /** 탭 뒤에 브라우저가 이어 보내는 마우스 이벤트. */
  const mouseEcho = (target: Element, x: number, y: number) => {
    for (const type of ["mouseDown", "mouseUp", "click"] as const) fireEvent[type](target, { button: 0, detail: 1, clientX: x, clientY: y });
  };
  const penOnMemo = (card: Element, ink: () => Element) => {
    point("pen", card, "down", 9, 120, 120);
    point("pen", ink(), "move", 9, 150, 150);
    point("pen", ink(), "up", 9, 150, 150);
  };
  const wallHandles = (root: Element) => root.querySelectorAll("[data-wall-resize-handle]").length;

  it("벽에 쓴 펜 뒤에 마우스 이벤트가 따라와도 방금 쓴 획을 고르지 않는다", () => {
    const { root } = mount();
    drag("pen", root, 9, [500, 500], [505, 505]);
    mouseEcho(root, 505, 505);
    expect(ws().wallStrokes).toHaveLength(1);
    expect(ws().selectedWallStrokeIds).toEqual([]);
    expect(wallHandles(root)).toBe(0);
  });

  it("메모에 쓴 펜 뒤에 마우스 이벤트가 따라와도 메모를 고르지 않는다", () => {
    const { card, ink } = mount();
    penOnMemo(card, ink);
    mouseEcho(card, 150, 150);
    expect(inkOf()).toBe(1);
    expect(ws().selectedIds).toEqual([]);
  });

  it("펜을 뗀 직후 메모에 닿은 손바닥은 톡 쳐도 오래 얹혀도 메모를 고르지 않는다", () => {
    const { card, ink } = mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    penOnMemo(card, ink);
    act(() => vi.advanceTimersByTime(200));
    point("touch", card, "down", 1, 180, 180);
    point("touch", card, "up", 1, 180, 180);
    mouseEcho(card, 180, 180);
    expect(ws().selectedIds).toEqual([]);
    point("touch", card, "down", 2, 180, 180);
    act(() => vi.advanceTimersByTime(600));
    expect(ws().draggingId).toBeNull();
    point("touch", card, "up", 2, 180, 180);
    expect(ws().selectedIds).toEqual([]);
  });

  it("펜을 뗀 직후에도 손가락으로 메모 위에서 화면을 옮긴다", () => {
    const { card, ink } = mount();
    penOnMemo(card, ink);
    drag("touch", card, 1, [150, 150], [190, 180]);
    expect(ws().viewport).toEqual({ x: 40, y: 30, scale: 1 });
  });

  it("펜을 떼고 잠시 지나면 손가락으로 메모를 고른다", () => {
    const { card, ink } = mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    penOnMemo(card, ink);
    act(() => vi.advanceTimersByTime(1000));
    point("touch", card, "down", 1, 180, 180);
    point("touch", card, "up", 1, 180, 180);
    expect(ws().selectedIds).toEqual([memo]);
  });

  it("남아 있던 선택은 펜으로 벽이나 메모에 쓰면 풀린다", () => {
    const { root, card } = mount();
    drag("pen", root, 9, [500, 500], [540, 540]);
    const id = ws().wallStrokes[0].id;
    act(() => ws().selectWallStrokes([id]));
    expect(wallHandles(root)).toBe(8);
    drag("pen", root.querySelector("[data-wall-selection]")!, 9, [520, 520], [530, 530]);
    expect(wallHandles(root)).toBe(0);
    expect(ws().wallStrokes).toHaveLength(2);
    act(() => ws().selectOne(memo));
    point("pen", card, "down", 9, 120, 120);
    expect(ws().selectedIds).toEqual([]);
  });

  it("펜을 쓴 뒤에도 마우스로 획을 고르고, 손가락으로 누른 버튼은 눌린다", () => {
    const { root } = mount();
    drag("pen", root, 9, [500, 500], [505, 505]);
    const button = document.createElement("button");
    const clicked = vi.fn();
    button.addEventListener("click", clicked);
    document.body.append(button);
    point("touch", button, "down", 1, 10, 10);
    point("touch", button, "up", 1, 10, 10);
    mouseEcho(button, 10, 10);
    button.remove();
    expect(clicked).toHaveBeenCalledOnce();
    point("mouse", root, "down", 2, 505, 505);
    mouseEcho(root, 505, 505);
    expect(ws().selectedWallStrokeIds).toHaveLength(1);
  });
});

describe("8. 아이패드 손글씨 입력이 펜 획을 가로채지 않게 한다", () => {
  const penMovePrevented = (target: Element) => {
    expect(touchEvent(target, "start", 55, "stylus").defaultPrevented).toBe(false);
    return touchEvent(target, "move", 55, "stylus").defaultPrevented;
  };

  it.each([false, true])("벽과 메모에 쓰는 동안 펜의 touchmove를 막는다(마카 듦: %s)", (held) => {
    const { root, card, ink } = mount();
    if (held) hold("marker");
    point("pen", root, "down", 9, 500, 500);
    expect(penMovePrevented(root)).toBe(true);
    point("pen", root, "up", 9, 510, 510);
    expect(touchEvent(root, "move", 55, "stylus").defaultPrevented).toBe(false);
    point("pen", held ? ink() : card, "down", 10, 120, 120);
    expect(penMovePrevented(card)).toBe(true);
    point("pen", ink(), "up", 10, 130, 130);
  });

  it("글 입력칸에 닿은 펜은 막지 않는다", () => {
    const { root } = mount();
    drag("pen", root, 9, [500, 500], [540, 540]);
    const input = document.createElement("textarea");
    document.body.append(input);
    point("pen", input, "down", 10, 10, 10);
    expect(penMovePrevented(input)).toBe(false);
    point("pen", input, "up", 10, 10, 10);
    input.remove();
  });

  it("쓰는 중에 손바닥이 닿아도 계속 막고, 따라온 마우스 이벤트로 획을 고르지 않는다", () => {
    const { root } = mount();
    point("pen", root, "down", 9, 500, 500);
    point("touch", root, "down", 1, 600, 600);
    expect(penMovePrevented(root)).toBe(true);
    point("pen", root, "up", 9, 505, 505);
    for (const type of ["mouseDown", "mouseUp", "click"] as const) fireEvent[type](root, { button: 0, detail: 1, clientX: 500, clientY: 500 });
    expect(ws().wallStrokes).toHaveLength(1);
    expect(ws().selectedWallStrokeIds).toEqual([]);
  });
});
