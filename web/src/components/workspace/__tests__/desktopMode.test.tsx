import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import {
  RootBoardRedirect,
  WorkspaceShell,
} from "@/components/workspace/WorkspaceShell";
import {
  DESKTOP_BOOTSTRAP_SCRIPT,
  MOSS_CREATE_NOTE_EVENT,
  buildBoardUrl,
  clientToWorld,
} from "@/components/workspace/desktopMode";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";

const BOARD = "00000000-0000-0000-0000-000000000000";

vi.mock("next/navigation", () => ({ usePathname: () => `/b/${BOARD}` }));
vi.mock("@/components/auth/WorkspaceGate", () => ({
  WorkspaceGate: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/workspace/Canvas", () => ({
  Canvas: () => <div data-testid="canvas" data-canvas-root="true" />,
}));
vi.mock("@/components/workspace/table/MemoTable", () => ({
  MemoTable: () => <div data-testid="table-content" />,
}));
vi.mock("@/components/workspace/table/ViewToggle", () => ({
  ViewToggle: () => <div data-testid="view-toggle" />,
}));
vi.mock("@/components/workspace/Breadcrumb", () => ({
  Breadcrumb: () => <div data-testid="breadcrumb" />,
}));
vi.mock("@/components/workspace/SubcanvasUndoToast", () => ({
  SubcanvasUndoToast: () => <div />,
}));
vi.mock("@/components/workspace/cards/MemoExpandDialog", () => ({
  MemoExpandDialog: () => <div />,
}));
vi.mock("@/components/workspace/MemberDeleteConfirmDialog", () => ({
  MemberDeleteConfirmDialog: () => <div />,
}));
vi.mock("@/components/workspace/Dock", () => ({
  Dock: () => <div data-testid="dock" />,
}));
vi.mock("@/components/workspace/DockDragPreview", () => ({
  DockDragPreview: () => <div />,
}));
vi.mock("@/components/workspace/ShortcutsBinder", () => ({
  ShortcutsBinder: () => <div />,
}));
vi.mock("@/components/privacy/AICallPreview", () => ({
  AICallPreview: () => <div />,
}));
vi.mock("@/components/signals/SignalsPanel", () => ({
  SignalsPanel: () => <div />,
}));
vi.mock("@/components/export/ExportModal", () => ({
  ExportModal: () => <div />,
}));
vi.mock("@/components/export/ImportDialog", () => ({
  ImportDialog: () => <div />,
}));
vi.mock("@/components/auth/AuthBootstrap", () => ({
  AuthBootstrap: () => <div />,
}));
vi.mock("@/components/auth/SessionExpiredCard", () => ({
  AuthSessionOverlay: () => <div />,
}));
vi.mock("@/components/collab/CollabSession", () => ({
  CollabSession: () => <div />,
}));
vi.mock("@/components/collab/UploadChoiceDialog", () => ({
  UploadChoiceDialog: () => <div />,
}));
vi.mock("@/components/share/ShareControlMount", () => ({
  ShareControlMount: () => <div />,
}));
vi.mock("@/components/auth/AccountMenu", () => ({
  AccountMenu: () => <div />,
}));
vi.mock("@/components/presence/OfflineBadge", () => ({
  OfflineBadge: () => <div />,
}));
vi.mock("@/components/workspace/SaveFeedback", () => ({
  SaveFeedback: () => <div />,
}));
vi.mock("@/components/workspace/StorageFailureNotice", () => ({
  StorageFailureNotice: () => <div />,
}));
vi.mock("@/components/workspace/BoardAccessCard", () => ({
  BoardAccessCard: () => <div />,
}));

const renderShell = () =>
  render(
    <I18nProvider locale="ko">
      <WorkspaceShell />
    </I18nProvider>,
  );

beforeEach(() => {
  delete document.documentElement.dataset.desktop;
  delete window.__MOSS_DESKTOP_MODE__;
  delete window.__mossDesktop;
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    viewport: { x: 0, y: 0, scale: 1 },
    simpleMode: false,
    desktopMode: false,
    view: "canvas",
    bootstrapComplete: false,
    migrationPending: false,
    currentBoardId: SYSTEM_BOARD_ID,
  });
  window.history.replaceState({}, "", `/b/${BOARD}`);
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.desktop;
  delete window.__MOSS_DESKTOP_MODE__;
  delete window.__mossDesktop;
  window.history.replaceState({}, "", "/");
});

describe("WorkspaceShell · macOS 데스크톱 투명 오버레이 모드", () => {
  it("?simple=1&desktop=1로 열면 desktopMode·simpleMode가 켜지고 html[data-desktop=1]과 크롬 숨김이 적용된다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?simple=1&desktop=1`);
    const { container } = renderShell();

    expect(useWorkspace.getState().desktopMode).toBe(true);
    expect(useWorkspace.getState().simpleMode).toBe(true);
    expect(document.documentElement.dataset.desktop).toBe("1");
    expect(screen.queryByTestId("workspace-controls")).toBeNull();
    expect(screen.queryByTestId("breadcrumb")).toBeNull();
    expect(screen.queryByTestId("dock")).toBeNull();
    expect(container.querySelector("[data-simple-toggle]")).toBeNull();
    expect(screen.queryByTestId("canvas")).toBeTruthy();
  });

  it("?desktop=1 단독으로도 desktopMode와 simpleMode가 함께 켜진다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?desktop=1`);
    renderShell();

    expect(useWorkspace.getState().desktopMode).toBe(true);
    expect(useWorkspace.getState().simpleMode).toBe(true);
    expect(document.documentElement.dataset.desktop).toBe("1");
  });

  it("?simple=1 단독에서는 desktopMode가 꺼져 있고 data-desktop·SimpleModeToggle 회귀가 없다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?simple=1`);
    const { container } = renderShell();

    expect(useWorkspace.getState().simpleMode).toBe(true);
    expect(useWorkspace.getState().desktopMode).toBe(false);
    expect(document.documentElement.dataset.desktop).toBeUndefined();
    expect(container.querySelector("[data-simple-toggle]")).toBeTruthy();
  });

  it("window.__mossDesktop.setDesktopMode(false/true)가 상태·DOM 속성·URL 쿼리를 동기화한다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?simple=1&desktop=1`);
    const { container } = renderShell();

    expect(window.__mossDesktop?.isDesktopMode()).toBe(true);

    act(() => {
      window.__mossDesktop?.setDesktopMode(false);
    });
    expect(useWorkspace.getState().desktopMode).toBe(false);
    expect(document.documentElement.dataset.desktop).toBeUndefined();
    expect(window.location.search).toBe("?simple=1");
    expect(container.querySelector("[data-simple-toggle]")).toBeTruthy();

    act(() => {
      window.__mossDesktop?.setDesktopMode(true);
    });
    expect(useWorkspace.getState().desktopMode).toBe(true);
    expect(document.documentElement.dataset.desktop).toBe("1");
    expect(new URLSearchParams(window.location.search).get("desktop")).toBe("1");
    expect(container.querySelector("[data-simple-toggle]")).toBeNull();
  });

  it("window.__mossDesktop.createNote()가 좌표 지정 및 뷰포트 중앙 생성을 모두 지원하고 편집 포커스를 켠다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?simple=1&desktop=1`);
    renderShell();

    const canvasEl = screen.getByTestId("canvas");
    vi.spyOn(canvasEl, "getBoundingClientRect").mockReturnValue({
      left: 20,
      top: 10,
      width: 1000,
      height: 700,
      right: 1020,
      bottom: 710,
      x: 20,
      y: 10,
      toJSON: () => ({}),
    });
    useWorkspace.setState({ viewport: { x: 100, y: 50, scale: 2 } });

    let createdAtPoint: string | null = null;
    act(() => {
      createdAtPoint = window.__mossDesktop?.createNote({ clientX: 320, clientY: 260 }) ?? null;
    });
    expect(createdAtPoint).toBeTruthy();
    const card1 = useWorkspace.getState().cards.find((c) => c.id === createdAtPoint);
    expect(card1?.kind).toBe("text");
    expect(card1?.x).toBe(100);
    expect(card1?.y).toBe(100);
    expect(useWorkspace.getState().editingId).toBe(createdAtPoint);

    let createdAtCenter: string | null = null;
    act(() => {
      createdAtCenter = window.__mossDesktop?.createNote() ?? null;
    });
    expect(createdAtCenter).toBeTruthy();
    expect(createdAtCenter).not.toBe(createdAtPoint);
    expect(useWorkspace.getState().editingId).toBe(createdAtCenter);
  });

  it("moss:create-note CustomEvent로도 새 메모를 생성한다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?simple=1&desktop=1`);
    renderShell();
    useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 1 } });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MOSS_CREATE_NOTE_EVENT, { detail: { clientX: 240, clientY: 180 } }),
      );
    });

    const cards = useWorkspace.getState().cards;
    expect(cards).toHaveLength(1);
    expect(cards[0].kind).toBe("text");
    expect(cards[0].x).toBe(240);
    expect(cards[0].y).toBe(180);
    expect(useWorkspace.getState().editingId).toBe(cards[0].id);
  });

  it("RootBoardRedirect는 데스크톱 진입 시 ?simple=1&desktop=1 쿼리를 보존하고 일반 모드에선 경로만 남긴다", () => {
    expect(buildBoardUrl("b-1", "", false)).toBe("/b/b-1");
    expect(buildBoardUrl("b-1", "?simple=1&desktop=1", false)).toBe("/b/b-1?simple=1&desktop=1");
    expect(buildBoardUrl("b-1", "", true)).toBe("/b/b-1?simple=1&desktop=1");

    window.history.replaceState({}, "", "/?simple=1&desktop=1");
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    useWorkspace.setState({
      bootstrapComplete: true,
      migrationPending: false,
      boards: [
        {
          id: "board-desktop",
          name: "내 벽",
          isSystem: true,
          createdAt: 1,
          updatedAt: 1,
          lastOpenedAt: 1,
        },
      ],
    });

    render(<RootBoardRedirect />);
    expect(replaceSpy).toHaveBeenCalledWith(null, "", "/b/board-desktop?simple=1&desktop=1");
    replaceSpy.mockRestore();
  });

  it("초기 부트스트랩 스크립트와 좌표 변환 헬퍼가 정확히 동작한다", () => {
    window.history.replaceState({}, "", "/?simple=1&desktop=1");
    new Function(DESKTOP_BOOTSTRAP_SCRIPT)();
    expect(document.documentElement.dataset.desktop).toBe("1");

    delete document.documentElement.dataset.desktop;
    window.history.replaceState({}, "", "/");
    new Function(DESKTOP_BOOTSTRAP_SCRIPT)();
    expect(document.documentElement.dataset.desktop).toBeUndefined();

    expect(clientToWorld(320, 260, { left: 20, top: 10 }, { x: 100, y: 50, scale: 2 })).toEqual({
      x: 100,
      y: 100,
    });
  });
});
