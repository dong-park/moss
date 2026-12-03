import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace, type Card } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

function stubCanvasRect(el: HTMLElement, rect = { left: 20, top: 10, width: 1200, height: 800 }) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  });
}

async function renderCanvas() {
  const utils = render(
    <I18nProvider locale="ko">
      <Canvas />
    </I18nProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return utils;
}

beforeEach(() => {
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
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
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    currentBoardId: SYSTEM_BOARD_ID,
    simpleMode: false,
    desktopMode: false,
    heldTool: null,
  });
});

describe("Canvas · 데스크톱 투명 모드 & 빈 캔버스 우클릭 메모 생성", () => {
  it("desktopMode에서는 캔버스 바탕이 투명하고 빈 벽 안내·줌바가 숨겨진다", async () => {
    useWorkspace.setState({ desktopMode: true, simpleMode: true });
    const { container } = await renderCanvas();

    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.dataset.desktopMode).toBe("true");
    expect(root.className).toContain("bg-transparent");
    expect(root.className).not.toContain("bg-bg");
    expect(container.querySelector('[data-canvas-control="zoom"]')).toBeNull();
    expect(screen.queryByTestId("system-board-empty")).toBeNull();
  });

  it("simpleMode 단독(desktopMode=false)에서는 기존 불투명 배경과 빈 벽 안내를 유지한다", async () => {
    useWorkspace.setState({ desktopMode: false, simpleMode: true });
    const { container } = await renderCanvas();

    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    expect(root.dataset.desktopMode).toBeUndefined();
    expect(root.className).toContain("bg-bg");
    expect(container.querySelector('[data-canvas-control="zoom"]')).toBeNull();
    expect(screen.queryByTestId("system-board-empty")).toBeTruthy();
  });

  it("desktopMode에서 빈 캔버스 우클릭 → 새 메모 추가 클릭 시 zoom·pan 보정된 월드 좌표에 메모를 만들고 편집 포커스를 준다", async () => {
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      viewport: { x: 100, y: 50, scale: 2 },
    });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 20, top: 10, width: 1200, height: 800 });

    const evt = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 320,
      clientY: 260,
    });
    fireEvent(root, evt);
    expect(evt.defaultPrevented).toBe(true);

    const menu = screen.getByTestId("canvas-context-menu");
    expect(menu.className).toContain("bg-panel");

    fireEvent.click(screen.getByTestId("canvas-context-menu-add-memo"));

    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
    const state = useWorkspace.getState();
    expect(state.cards).toHaveLength(1);
    expect(state.cards[0].kind).toBe("text");
    expect(state.cards[0].x).toBe(100);
    expect(state.cards[0].y).toBe(100);
    expect(state.selectedIds).toEqual([state.cards[0].id]);
    expect(state.editingId).toBe(state.cards[0].id);
  });

  it("simpleMode 단독에서도 빈 캔버스 우클릭 메뉴로 새 메모를 만들 수 있다", async () => {
    useWorkspace.setState({ desktopMode: false, simpleMode: true });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    fireEvent.contextMenu(root, { clientX: 250, clientY: 180 });
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();

    fireEvent.click(screen.getByTestId("canvas-context-menu-add-memo"));
    const cards = useWorkspace.getState().cards;
    expect(cards).toHaveLength(1);
    expect(cards[0].x).toBe(250);
    expect(cards[0].y).toBe(180);
  });

  it("일반 웹 모드(simpleMode=false, desktopMode=false)에서는 빈 캔버스 우클릭을 가로채지 않는다", async () => {
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root);

    const evt = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 200,
      clientY: 200,
    });
    fireEvent(root, evt);

    expect(evt.defaultPrevented).toBe(false);
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
  });

  it("기존 카드([data-card-id]) 위 우클릭에서는 빈 캔버스 메뉴를 열지 않고 카드 기본 동작을 보존한다", async () => {
    const existingCard: Card = {
      id: "card-existing",
      kind: "text",
      x: 100,
      y: 100,
      width: 240,
      height: 180,
      content: "기존 메모",
      lastVisitedAt: 1,
    };
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      cards: [existingCard],
      editingId: "card-existing",
    });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    const cardEl = container.querySelector('[data-card-id="card-existing"]') as HTMLElement;
    expect(cardEl).toBeTruthy();

    const evt = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 150,
      clientY: 150,
    });
    fireEvent(cardEl, evt);

    expect(evt.defaultPrevented).toBe(false);
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
  });

  it("Escape·외부 클릭·휠·재우클릭으로 메뉴가 깔끔하게 닫히거나 이동하고, 한글 IME 조합 중 Escape는 무시한다", async () => {
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      selectedIds: ["sel-keep"],
    });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    // 열기
    fireEvent.contextMenu(root, { clientX: 200, clientY: 150 });
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();

    // IME 조합 중 Escape는 닫지 않는다
    const imeEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeEsc, "isComposing", { value: true });
    window.dispatchEvent(imeEsc);
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();

    // 일반 Escape는 메뉴만 닫고 기존 선택은 유지(이벤트 전파 차단)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
    expect(useWorkspace.getState().selectedIds).toEqual(["sel-keep"]);

    // 외부 클릭으로 닫기
    fireEvent.contextMenu(root, { clientX: 220, clientY: 160 });
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();
    fireEvent.mouseDown(root);
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();

    // 휠로 닫기
    fireEvent.contextMenu(root, { clientX: 220, clientY: 160 });
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();
    fireEvent.wheel(root, { deltaY: 10 });
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();

    // 다른 빈 곳 우클릭 시 새 좌표로 이동
    fireEvent.contextMenu(root, { clientX: 120, clientY: 120 });
    const firstStyleLeft = screen.getByTestId("canvas-context-menu").style.left;
    fireEvent.contextMenu(root, { clientX: 400, clientY: 300 });
    const nextStyleLeft = screen.getByTestId("canvas-context-menu").style.left;
    expect(nextStyleLeft).not.toBe(firstStyleLeft);
  });
});
