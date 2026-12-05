import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import {
  clampPaletteCenter,
  EDGE_PADDING_PX,
  ORBIT_RADIUS,
  OUTER_RADIUS,
  preloadRadialPaletteIcons,
  RADIAL_PALETTE_ITEMS,
  radialItemOffset,
  resolvePaletteIconSrc,
  resolveRadialItemIndex,
  type RadialPaletteItemId,
} from "@/components/workspace/CanvasContextMenu";
import { EMPTY_LINK_CONTENT } from "@/components/workspace/linkMemo";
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
    <TooltipProvider>
      <I18nProvider locale="ko">
        <Canvas />
      </I18nProvider>
    </TooltipProvider>,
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
    viewportLocked: false,
    lockedViewport: { x: 0, y: 0, scale: 1 },
    heldTool: null,
    viewSettledBoardIds: ["b1"],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    currentBoardId: SYSTEM_BOARD_ID,
    simpleMode: false,
    desktopMode: false,
    viewportLocked: false,
    bootstrapComplete: false,
    heldTool: null,
  });
});

describe("CanvasContextMenu · 원형 팔레트 기하학 순수 함수", () => {
  it("clampPaletteCenter는 뷰포트 경계와 작은 뷰포트를 안전하게 처리한다", () => {
    const minCoord = OUTER_RADIUS + EDGE_PADDING_PX;
    expect(clampPaletteCenter(10, 15, 1280, 800)).toEqual({
      x: minCoord,
      y: minCoord,
    });
    expect(clampPaletteCenter(1270, 795, 1280, 800)).toEqual({
      x: 1280 - minCoord,
      y: 800 - minCoord,
    });
    expect(clampPaletteCenter(500, 400, 1280, 800)).toEqual({ x: 500, y: 400 });
    expect(clampPaletteCenter(10, 10, 200, 200)).toEqual({ x: 100, y: 100 });
  });

  it("radialItemOffset은 12시(-90도)부터 시계 방향으로 60도 간격 좌표를 반환한다", () => {
    const top = radialItemOffset(0, 6, ORBIT_RADIUS);
    expect(Math.round(top.dx)).toBe(0);
    expect(Math.round(top.dy)).toBe(-ORBIT_RADIUS);

    const bottom = radialItemOffset(3, 6, ORBIT_RADIUS);
    expect(Math.round(bottom.dx)).toBe(0);
    expect(Math.round(bottom.dy)).toBe(ORBIT_RADIUS);
  });

  it("resolveRadialItemIndex는 데드존·최대 반경·6개 섹터를 정확히 판정한다", () => {
    expect(resolveRadialItemIndex(0, 0, 6)).toBeNull();
    expect(resolveRadialItemIndex(10, -10, 6)).toBeNull();
    expect(resolveRadialItemIndex(250, 0, 6)).toBeNull();

    // 12시(0: memo), 2시(1: todo), 4시(2: link), 6시(3: photo), 8시(4: textbox), 10시(5: frame)
    expect(resolveRadialItemIndex(0, -80, 6)).toBe(0);
    expect(resolveRadialItemIndex(70, -40, 6)).toBe(1);
    expect(resolveRadialItemIndex(70, 40, 6)).toBe(2);
    expect(resolveRadialItemIndex(0, 80, 6)).toBe(3);
    expect(resolveRadialItemIndex(-70, 40, 6)).toBe(4);
    expect(resolveRadialItemIndex(-70, -40, 6)).toBe(5);
  });
});

describe("Canvas · 데스크톱 투명 모드 & 빈 캔버스 우클릭 원형 팔레트", () => {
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

  it("desktopMode에서 빈 캔버스 우클릭 → 팔레트 6종 모두 불투명 타일(bg-panel)로 렌더링되고 메모 선택 시 zoom·pan 보정 좌표에 생성된다", async () => {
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
    expect(menu).toBeTruthy();
    const menuItems = screen.getAllByRole("menuitem");
    expect(menuItems).toHaveLength(RADIAL_PALETTE_ITEMS.length);
    for (const item of RADIAL_PALETTE_ITEMS) {
      const tile = screen.getByTestId(`canvas-context-menu-add-${item.id}`);
      expect(tile.className).toContain("bg-panel");
      const img = tile.querySelector("img");
      expect(img).toBeTruthy();
      expect(img?.getAttribute("loading")).not.toBe("lazy");
      expect(img?.getAttribute("decoding")).toBe("sync");
    }

    preloadRadialPaletteIcons();
    preloadRadialPaletteIcons();
    for (const item of RADIAL_PALETTE_ITEMS) {
      expect(resolvePaletteIconSrc(item.icon)).toBeTruthy();
    }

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

  it("팔레트 6종(memo·todo·link·photo·textbox·frame) 각각 클릭 시 해당 카드 종류가 우클릭 위치에 생성된다", async () => {
    useWorkspace.setState({ desktopMode: true, simpleMode: true });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    const cases: {
      id: RadialPaletteItemId;
      expectedKind: Card["kind"];
      expectedContent?: string;
    }[] = [
      { id: "memo", expectedKind: "text", expectedContent: "" },
      { id: "todo", expectedKind: "text", expectedContent: "- [ ] " },
      { id: "link", expectedKind: "text", expectedContent: EMPTY_LINK_CONTENT },
      { id: "photo", expectedKind: "photo" },
      { id: "textbox", expectedKind: "textbox", expectedContent: "" },
      { id: "frame", expectedKind: "frame" },
    ];

    for (const [idx, c] of cases.entries()) {
      useWorkspace.setState({ cards: [], selectedIds: [], editingId: null });
      const x = 300 + idx * 10;
      const y = 260 + idx * 10;
      fireEvent.contextMenu(root, { clientX: x, clientY: y });
      fireEvent.click(screen.getByTestId(`canvas-context-menu-add-${c.id}`));

      expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
      const cards = useWorkspace.getState().cards;
      expect(cards).toHaveLength(1);
      expect(cards[0].kind).toBe(c.expectedKind);
      expect(cards[0].x).toBe(x);
      expect(cards[0].y).toBe(y);
      if (c.expectedContent !== undefined) {
        expect(cards[0].content).toBe(c.expectedContent);
      }
    }
  });

  it("우클릭 홀드-드래그 후 떼기: 섹터 위에서 떼면 즉시 생성, 데드존 유지, 반경 밖 취소", async () => {
    useWorkspace.setState({ desktopMode: true, simpleMode: true });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    // 1) 중심 (400, 300)에서 열고 2시 방향(470, 260)으로 우클릭 드래그 후 떼기 → 할 일 생성
    fireEvent.contextMenu(root, { clientX: 400, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 470, clientY: 260, buttons: 2 });
    expect(screen.getByTestId("canvas-context-menu-add-todo").dataset.active).toBe("true");
    fireEvent.mouseUp(window, { clientX: 470, clientY: 260, button: 2 });

    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
    expect(useWorkspace.getState().cards).toHaveLength(1);
    expect(useWorkspace.getState().cards[0].content).toBe("- [ ] ");

    // 2) 제자리(데드존 내) 우클릭 후 바로 떼기 → 생성 없이 팔레트 열린 상태 유지
    useWorkspace.setState({ cards: [] });
    fireEvent.contextMenu(root, { clientX: 400, clientY: 300 });
    fireEvent.mouseUp(window, { clientX: 400, clientY: 300, button: 2 });
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();
    expect(useWorkspace.getState().cards).toHaveLength(0);

    // 3) 우클릭 홀드 상태로 반경 밖(700, 300)에서 떼기 → 생성 없이 팔레트 닫힘
    fireEvent.mouseMove(window, { clientX: 700, clientY: 300, buttons: 2 });
    fireEvent.mouseUp(window, { clientX: 700, clientY: 300, button: 2 });
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
    expect(useWorkspace.getState().cards).toHaveLength(0);
  });

  it("키보드 ArrowRight + Enter로 팔레트 항목을 선택해 생성할 수 있다", async () => {
    useWorkspace.setState({ desktopMode: true, simpleMode: true });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    fireEvent.contextMenu(root, { clientX: 400, clientY: 300 });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("canvas-context-menu-add-memo").dataset.active).toBe("true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("canvas-context-menu-add-todo").dataset.active).toBe("true");
    fireEvent.keyDown(window, { key: "Enter" });

    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();
    expect(useWorkspace.getState().cards).toHaveLength(1);
    expect(useWorkspace.getState().cards[0].content).toBe("- [ ] ");
  });

  it("simpleMode 단독에서도 빈 캔버스 우클릭 팔레트로 새 메모를 만들 수 있다", async () => {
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

  it("desktopMode에서는 휠·핀치·Space 팬·단축키 줌과 스토어 확대/축소 액션이 모두 비활성화된다", async () => {
    const sampleCard: Card = {
      id: "card-zoom-guard",
      kind: "text",
      x: 400,
      y: 300,
      width: 240,
      height: 180,
      content: "고정 메모",
      lastVisitedAt: 1,
    };
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      cards: [sampleCard],
      viewport: { x: 0, y: 0, scale: 1 },
    });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    // 일반 휠은 메모 내부 스크롤을 위해 통과(defaultPrevented=false)하되 뷰포트는 1:1 유지
    const normalWheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -120,
      ctrlKey: false,
    });
    fireEvent(root, normalWheel);
    expect(normalWheel.defaultPrevented).toBe(false);
    expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });

    // 트랙패드 핀치 휠(ctrlKey=true)은 WKWebView 페이지 확대 방지를 위해 preventDefault되면서 뷰포트 유지
    const pinchWheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -60,
      ctrlKey: true,
    });
    fireEvent(root, pinchWheel);
    expect(pinchWheel.defaultPrevented).toBe(true);
    expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });

    // 스토어 줌·패닝 액션 무효화 + fitToCards 1:1 고정 동작
    useWorkspace.getState().zoomAt(1.5, 300, 300);
    useWorkspace.getState().setScale(1.8);
    useWorkspace.getState().panBy(80, -40);
    useWorkspace.getState().fitAllCards({ width: 1200, height: 800 });
    expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });

    // 화면 안 카드에 대한 fitToCards는 { x: 0, y: 0, scale: 1 } 유지
    useWorkspace.getState().fitToCards({ width: 1200, height: 800 });
    expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });

    // 화면 밖 카드가 있어도 fitToCards는 뷰포트를 옮기지 않는다 — 카드를 화면 안에 붙잡는다
    useWorkspace.setState({
      cards: [
        {
          ...sampleCard,
          x: -800,
          y: -500,
        },
      ],
    });
    useWorkspace.getState().fitToCards({ width: 1200, height: 800 });
    expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 0, scale: 1 });

    // Space 키 팬 비활성화
    fireEvent.keyDown(window, { code: "Space", key: " " });
    expect(root.dataset.spacePan).toBeUndefined();

    // Cmd+=, Cmd+-, Cmd+0 줌 단축키 차단
    for (const key of ["=", "-", "0"]) {
      const evt = new KeyboardEvent("keydown", {
        key,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(true);
    }
  });

  it("앱 창 화면 잠금(viewportLocked)에서는 바탕화면 영역을 창에 맞춰 줄여 고정하고 영역 밖 카드를 붙잡는다", async () => {
    vi.spyOn(window.screen, "availWidth", "get").mockReturnValue(1600);
    vi.spyOn(window.screen, "availHeight", "get").mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, x: 0, y: 0,
      toJSON: () => ({}),
    });
    useWorkspace.setState({
      desktopMode: false,
      simpleMode: false,
      viewportLocked: true,
      bootstrapComplete: true,
      boardTransitioning: false,
      draggingId: null,
      viewport: { x: 0, y: 0, scale: 1 },
      cards: [
        { id: "inside", kind: "text", x: 100, y: 100, width: 200, height: 200, content: "", lastVisitedAt: 1 },
        { id: "outside", kind: "text", x: 1500, y: -300, width: 200, height: 200, content: "", lastVisitedAt: 1 },
      ],
    });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;

    expect(container.querySelector('[data-canvas-control="zoom"]')).toBeNull();

    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -120 });
    fireEvent(root, wheel);
    useWorkspace.getState().zoomAt(1.5, 300, 300);
    useWorkspace.getState().panBy(80, -40);
    useWorkspace.getState().panToCard("inside");
    useWorkspace.getState().fitToCards({ width: 1200, height: 800 });
    // 1600x1000 바탕화면이 1200x800 창에 0.75배로 들어가고 위아래 가운데에 놓인다.
    expect(useWorkspace.getState().viewport).toEqual({ x: 0, y: 25, scale: 0.75 });

    const byId = new Map(useWorkspace.getState().cards.map((c) => [c.id, c]));
    expect(byId.get("inside")).toMatchObject({ x: 100, y: 100 });
    expect(byId.get("outside")).toMatchObject({ x: 1400, y: 0 });

    act(() => useWorkspace.getState().moveCard("inside", 1500, 900));
    const moved = useWorkspace.getState().cards.find((c) => c.id === "inside");
    expect(moved).toMatchObject({ x: 1400, y: 800 });
  });

  it("일반 모드(desktopMode=false)에서는 기존 캔버스 휠 줌이 정상 동작한다", async () => {
    useWorkspace.setState({
      desktopMode: false,
      simpleMode: false,
      viewport: { x: 0, y: 0, scale: 1 },
    });
    const { container } = await renderCanvas();
    const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
    stubCanvasRect(root, { left: 0, top: 0, width: 1200, height: 800 });

    const evt = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: 400,
      clientY: 300,
      deltaY: -120,
    });
    fireEvent(root, evt);
    expect(evt.defaultPrevented).toBe(true);
    expect(useWorkspace.getState().viewport.scale).toBeGreaterThan(1);
  });

  it("desktopMode에서는 카드 선택 시 왼쪽 상단 개인정보·AI 허용 컨트롤을 숨기고, 일반 모드에서는 유지한다", async () => {
    const sampleCard: Card = {
      id: "card-privacy-1",
      kind: "text",
      x: 200,
      y: 200,
      width: 240,
      height: 180,
      content: "메모",
      lastVisitedAt: 1,
    };
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      cards: [sampleCard],
      selectedIds: ["card-privacy-1"],
      editingId: null,
    });
    const { container, rerender } = await renderCanvas();
    expect(container.querySelector('[data-canvas-control="privacy"]')).toBeNull();

    act(() => {
      useWorkspace.setState({ desktopMode: false, simpleMode: false });
    });
    rerender(
      <TooltipProvider>
        <I18nProvider locale="ko">
          <Canvas />
        </I18nProvider>
      </TooltipProvider>,
    );
    expect(container.querySelector('[data-canvas-control="privacy"]')).toBeTruthy();
  });

  it("desktopMode에서 투두 카드는 사이드 점박이(연결점·리사이즈 점)를 숨기고 가운데 항목을 잡아 드래그 이동할 수 있다", async () => {
    const todoCard: Card = {
      id: "card-todo-drag",
      kind: "text",
      title: "12월 3일",
      x: 200,
      y: 200,
      width: 240,
      content: "- [x] 데이터시각화\n- [ ] CS-TEST초안검증",
      lastVisitedAt: 1,
    };
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      cards: [todoCard],
      selectedIds: ["card-todo-drag"],
      hoveredCardId: "card-todo-drag",
      editingId: null,
    });
    const { container } = await renderCanvas();

    // 연결점 레이어 숨김
    expect(container.querySelector("[data-connection-handles-layer]")).toBeNull();

    // 리사이즈 핸들은 존재하되 시각 점(span)과 bottom:-24px 공중 점 없음
    const handles = container.querySelectorAll<HTMLElement>("[data-resize-handle]");
    expect(handles.length).toBeGreaterThan(0);
    for (const h of handles) {
      expect(h.querySelector("span")).toBeNull();
      expect(h.style.bottom).not.toBe("-24px");
    }

    // 가운데 항목(li)을 눌러 드래그하면 카드가 이동하고 체크 상태는 바뀌지 않음
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [];
    const secondItemLi = screen
      .getByDisplayValue("CS-TEST초안검증")
      .closest("li") as HTMLElement;
    expect(secondItemLi).toBeTruthy();

    fireEvent.mouseDown(secondItemLi, { button: 0, clientX: 250, clientY: 260 });
    fireEvent.mouseMove(window, { clientX: 310, clientY: 300 });
    fireEvent.mouseUp(window, { clientX: 310, clientY: 300 });
    fireEvent.click(secondItemLi, { clientX: 310, clientY: 300 });

    const updated = useWorkspace.getState().cards.find((c) => c.id === "card-todo-drag");
    expect(updated?.x).toBe(260);
    expect(updated?.y).toBe(240);
    expect(updated?.content).toBe("- [x] 데이터시각화\n- [ ] CS-TEST초안검증");
  });
});
