import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace, type Card } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

/**
 * 판 안 고르기 상자 — Figma·FigJam처럼 고르지 않은 판의 바탕을 끌면 안쪽 카드를 고르고,
 * 판은 이름표를 끌어 옮긴다. 고른 판·간편모드는 지금처럼 바탕을 끌면 판이 움직인다.
 */

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

const frame: Card = { id: "f1", kind: "frame", x: 0, y: 0, width: 400, height: 300, content: '{"name":"판"}' };
const memoA: Card = { id: "a", kind: "text", x: 40, y: 60, width: 100, height: 80, content: "a", frameId: "f1" };
const memoB: Card = { id: "b", kind: "text", x: 200, y: 60, width: 100, height: 80, content: "b", frameId: "f1" };
const memoOut: Card = { id: "c", kind: "text", x: 600, y: 60, width: 100, height: 80, content: "c" };

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

/** jsdom은 배치를 하지 않는다 — 카드 좌표(scale 1, 원점 0)를 그대로 화면 사각형으로 준다. */
function stubRects(container: HTMLElement) {
  const rootEl = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
  vi.spyOn(rootEl, "getBoundingClientRect").mockReturnValue(rect(0, 0, 1200, 800));
  for (const c of useWorkspace.getState().cards) {
    const el = container.querySelector(`[data-card-id="${c.id}"]`) as HTMLElement;
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(rect(c.x, c.y, c.width, c.height ?? 0));
  }
  return rootEl;
}

async function mount() {
  const utils = render(
    <TooltipProvider>
      <I18nProvider locale="ko">
        <Canvas />
      </I18nProvider>
    </TooltipProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  stubRects(utils.container);
  return utils;
}

const cardEl = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-card-id="${id}"]`) as HTMLElement;

function drag(target: Element, from: [number, number], to: [number, number], opts: { shiftKey?: boolean } = {}) {
  fireEvent.mouseDown(target, { button: 0, clientX: from[0], clientY: from[1], ...opts });
  fireEvent.mouseMove(window, { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2 });
  fireEvent.mouseMove(window, { clientX: to[0], clientY: to[1] });
  fireEvent.mouseUp(window, { button: 0, clientX: to[0], clientY: to[1] });
}

beforeEach(() => {
  resetCollabStore();
  (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [];
  useWorkspace.setState({
    cards: [frame, memoA, memoB, memoOut],
    selectedIds: [],
    selectedWallStrokeIds: [],
    wallStrokes: [],
    editingId: null,
    viewport: { x: 0, y: 0, scale: 1 },
    currentBoardId: "b1",
    simpleMode: false,
    desktopMode: false,
    heldTool: null,
    viewSettledBoardIds: ["b1"],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetCollabStore();
  useWorkspace.setState({ cards: [], selectedIds: [], currentBoardId: SYSTEM_BOARD_ID, simpleMode: false });
});

describe("판 안 고르기 상자", () => {
  it("고르지 않은 판의 바탕을 끌면 안쪽 카드 2장이 골라지고 판은 제자리에 있다", async () => {
    const { container } = await mount();
    drag(cardEl(container, "f1"), [20, 20], [350, 200]);

    expect([...useWorkspace.getState().selectedIds].sort()).toEqual(["a", "b"]);
    const f = useWorkspace.getState().cards.find((c) => c.id === "f1")!;
    expect([f.x, f.y]).toEqual([0, 0]);
  });

  it("⇧를 누르고 판 바탕을 끌면 이미 고른 카드에 더한다", async () => {
    useWorkspace.setState({ selectedIds: ["c"] });
    const { container } = await mount();
    drag(cardEl(container, "f1"), [20, 20], [160, 200], { shiftKey: true });

    expect([...useWorkspace.getState().selectedIds].sort()).toEqual(["a", "c"]);
  });

  it("판 바탕을 누르기만 하면 판을 고른다", async () => {
    const { container } = await mount();
    const el = cardEl(container, "f1");
    fireEvent.mouseDown(el, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.mouseUp(window, { button: 0, clientX: 20, clientY: 20 });

    expect(useWorkspace.getState().selectedIds).toEqual(["f1"]);
  });

  it("판 이름표를 끌면 판과 안의 카드가 같은 거리만큼 움직인다", async () => {
    const { container } = await mount();
    const label = container.querySelector('[data-card-id="f1"] [data-frame-label]') as HTMLElement;
    expect(label).toBeTruthy();

    fireEvent.mouseDown(label, { button: 0, clientX: 10, clientY: -10 });
    fireEvent.mouseMove(document, { clientX: 40, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 60, clientY: 30 });
    fireEvent.mouseUp(document, { button: 0, clientX: 60, clientY: 30 });

    const byId = Object.fromEntries(useWorkspace.getState().cards.map((c) => [c.id, c]));
    expect([byId.f1.x, byId.f1.y]).toEqual([50, 40]);
    expect([byId.a.x, byId.a.y]).toEqual([90, 100]);
    expect([byId.b.x, byId.b.y]).toEqual([250, 100]);
    expect([byId.c.x, byId.c.y]).toEqual([600, 60]);
  });

  it("이미 고른 판의 바탕을 끌면 판이 움직인다", async () => {
    useWorkspace.setState({ selectedIds: ["f1"] });
    const { container } = await mount();
    const el = cardEl(container, "f1");

    fireEvent.mouseDown(el, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.mouseMove(document, { clientX: 40, clientY: 40 });
    fireEvent.mouseMove(document, { clientX: 50, clientY: 60 });
    fireEvent.mouseUp(document, { button: 0, clientX: 50, clientY: 60 });

    const f = useWorkspace.getState().cards.find((c) => c.id === "f1")!;
    expect([f.x, f.y]).toEqual([30, 40]);
  });

  it("간편모드에서는 고르지 않은 판도 바탕을 끌면 움직인다", async () => {
    useWorkspace.setState({ simpleMode: true });
    const { container } = await mount();
    const el = cardEl(container, "f1");

    fireEvent.mouseDown(el, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.mouseMove(document, { clientX: 40, clientY: 40 });
    fireEvent.mouseMove(document, { clientX: 50, clientY: 60 });
    fireEvent.mouseUp(document, { button: 0, clientX: 50, clientY: 60 });

    const f = useWorkspace.getState().cards.find((c) => c.id === "f1")!;
    expect([f.x, f.y]).toEqual([30, 40]);
    expect(useWorkspace.getState().selectedIds).toEqual(["f1"]);
  });
});
