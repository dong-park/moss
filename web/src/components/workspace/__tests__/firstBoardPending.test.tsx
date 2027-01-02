import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { RouteBoardSync } from "@/components/workspace/WorkspaceShell";
import { createNoteFromDesktop } from "@/components/workspace/desktopMode";
import { createToolAtCenter } from "@/components/workspace/dockTools";
import { useShortcuts } from "@/components/workspace/useShortcuts";
import { bootWorkspace, FIRST_BOARD_MAX_WAIT_MS } from "@/components/notifications/StorageBootstrap";
import { resetDB } from "@/state/db/schema";
import { useStorage } from "@/state/storage";
import { SYSTEM_BOARD_ID, __resetBoardDocsForTest, __resetBoardNavigatorForTest, useWorkspace } from "@/state/workspace";

// 앱이 열릴 때 첫 보드가 준비되기 전에는 만들기를 받지 않고, 준비되거나 못 열면 바로 받는다.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));

const ws = () => useWorkspace.getState();
const init = useStorage.getState().init;
const load = ws().loadFromStorage;
const switchBoard = ws().setCurrentBoard;

function Keys() {
  useShortcuts();
  return null;
}
const mount = () =>
  render(
    <I18nProvider locale="ko">
      <Keys />
      <Canvas />
    </I18nProvider>,
  );

function tryEverything(root: HTMLElement) {
  fireEvent.doubleClick(root, { clientX: 300, clientY: 200 });
  fireEvent.keyDown(window, { code: "KeyM", key: "m" });
  fireEvent.keyDown(window, { code: "KeyN", key: "N", metaKey: true, shiftKey: true });
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.assign(paste, { clipboardData: { files: [], items: [], getData: () => "https://example.com/" } });
  fireEvent(window, paste);
  act(() => {
    createToolAtCenter("frame");
    createToolAtCenter("todo");
    createNoteFromDesktop();
  });
}

beforeEach(() => {
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null, expandedCardId: null, currentBoardId: SYSTEM_BOARD_ID });
});

afterEach(async () => {
  vi.useRealTimers();
  const { flushAll } = await import("@/state/cardPersist");
  await flushAll();
  await __resetBoardDocsForTest();
  __resetBoardNavigatorForTest();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null, init });
  useWorkspace.setState({
    cards: [], boards: [], selectedIds: [], editingId: null, expandedCardId: null,
    currentBoardId: SYSTEM_BOARD_ID, bootstrapComplete: false, bootstrapFailed: false, firstBoardPending: false,
    migrationPending: false, boardTransitioning: false, loadFromStorage: load, setCurrentBoard: switchBoard,
  });
});

describe("첫 보드가 준비되기 전의 만들기", () => {
  it("더블클릭, 글자 키, ⇧⌘N, 붙여넣기, 도크, 데스크톱 메뉴를 받지 않고 준비되면 받는다", () => {
    useWorkspace.setState({ firstBoardPending: true });
    const { container } = mount();
    const root = container.querySelector<HTMLElement>("[data-canvas-root]")!;
    tryEverything(root);
    expect(ws().cards).toEqual([]);

    act(() => useWorkspace.setState({ firstBoardPending: false }));
    fireEvent.doubleClick(root, { clientX: 300, clientY: 200 });
    expect(ws().cards).toHaveLength(1);
  });

  it("부팅이 막고, 주소의 보드가 열리는 순간 푼다", async () => {
    await useStorage.getState().init();
    const id = await ws().createBoard("A", { navigate: false });
    const booting = bootWorkspace();
    expect(ws().firstBoardPending).toBe(true);
    await booting;
    expect(ws().firstBoardPending).toBe(true);
    const states: [string, boolean][] = [];
    const off = useWorkspace.subscribe((s) => states.push([s.currentBoardId, s.firstBoardPending]));
    render(<RouteBoardSync boardId={id} />);
    await waitFor(() => expect(ws().firstBoardPending).toBe(false));
    off();
    expect(states.every(([board, pending]) => pending === (board !== id))).toBe(true);
    await waitFor(() => expect(ws().boardTransitioning).toBe(false));
  });

  it("주소가 이미 열린 보드면 부팅 직후 푼다", async () => {
    await bootWorkspace();
    render(<RouteBoardSync boardId={SYSTEM_BOARD_ID} />);
    expect(ws().firstBoardPending).toBe(false);
  });

  it("없는 보드 주소여도 푼다", async () => {
    await bootWorkspace();
    render(<I18nProvider locale="ko"><RouteBoardSync boardId="unknown" /></I18nProvider>);
    await waitFor(() => expect(ws().firstBoardPending).toBe(false));
  });

  it("저장소를 못 열면 푼다", async () => {
    useStorage.setState({ init: async () => { throw new Error("no idb"); } });
    await bootWorkspace();
    expect(ws()).toMatchObject({ bootstrapFailed: true, firstBoardPending: false });
  });

  it("주소의 보드가 끝내 안 열려도 상한이 지나면 푼다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    useStorage.setState({ init: async () => {} });
    useWorkspace.setState({ loadFromStorage: async () => {} });
    await bootWorkspace();
    expect(ws().firstBoardPending).toBe(true);
    vi.advanceTimersByTime(FIRST_BOARD_MAX_WAIT_MS);
    expect(ws().firstBoardPending).toBe(false);
  });
});

describe("되돌아온 주소", () => {
  it("B로 가던 중 주소가 A로 돌아오면 A에 머문다", async () => {
    await useStorage.getState().init();
    await ws().loadFromStorage();
    const b = await ws().createBoard("B", { navigate: false });
    const read = useStorage.getState().loadLastVisitedAt;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let reached = false;
    useStorage.setState({ loadLastVisitedAt: async (x) => { if (x === b) { reached = true; await gate; } return read(x); } });
    useWorkspace.setState({ bootstrapComplete: true });
    const view = render(<RouteBoardSync boardId={b} />);
    await waitFor(() => expect(reached).toBe(true));
    view.rerender(<RouteBoardSync boardId={SYSTEM_BOARD_ID} />);
    open();
    await new Promise((r) => setTimeout(r, 50));
    useStorage.setState({ loadLastVisitedAt: read });
    expect(ws().currentBoardId).toBe(SYSTEM_BOARD_ID);
    expect(ws().boardTransitioning).toBe(false);
  });
});
