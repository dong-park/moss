import { afterEach, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { WorkspaceShell } from "../WorkspaceShell";
import { useWorkspace, SYSTEM_BOARD_ID } from "@/state/workspace";
vi.mock("next/navigation", () => ({ usePathname: () => "/b/00000000-0000-0000-0000-000000000000" }));
vi.mock("@/components/auth/WorkspaceGate", () => ({ WorkspaceGate: ({children}: {children: React.ReactNode}) => children }));
vi.mock("@/components/workspace/Canvas", () => ({ Canvas: () => <div /> }));
vi.mock("@/components/workspace/table/MemoTable", () => ({ MemoTable: () => <div data-testid="table-content" /> }));
vi.mock("@/components/workspace/table/ViewToggle", () => ({ ViewToggle: () => <div data-testid="view-toggle" /> }));
vi.mock("@/components/workspace/cards/MemoExpandDialog", () => ({ MemoExpandDialog: () => <div /> }));
vi.mock("@/components/workspace/MemberDeleteConfirmDialog", () => ({ MemberDeleteConfirmDialog: () => <div /> }));
vi.mock("@/components/workspace/Dock", () => ({ Dock: () => <div /> }));
// spec/simple-mode: 이 시험은 도구 줄 배치만 본다 — 단추는 문구(i18n)를 쓰므로 뺀다.
vi.mock("@/components/workspace/SimpleModeToggle", () => ({ SimpleModeToggle: () => <div /> }));
vi.mock("@/components/workspace/DockDragPreview", () => ({ DockDragPreview: () => <div /> }));
vi.mock("@/components/workspace/ShortcutsBinder", () => ({ ShortcutsBinder: () => <div /> }));
vi.mock("@/components/privacy/AICallPreview", () => ({ AICallPreview: () => <div /> }));
vi.mock("@/components/signals/SignalsPanel", () => ({ SignalsPanel: () => <div /> }));
vi.mock("@/components/export/ExportModal", () => ({ ExportModal: () => <div /> }));
vi.mock("@/components/export/ImportDialog", () => ({ ImportDialog: () => <div /> }));
vi.mock("@/components/auth/AuthBootstrap", () => ({ AuthBootstrap: () => <div /> }));
vi.mock("@/components/auth/SessionExpiredCard", () => ({ AuthSessionOverlay: () => <div /> }));
vi.mock("@/components/collab/CollabSession", () => ({ CollabSession: () => <div /> }));
vi.mock("@/components/share/ShareControlMount", () => ({ ShareControlMount: () => <div /> }));
vi.mock("@/components/auth/AccountMenu", () => ({ AccountMenu: () => <div /> }));
vi.mock("@/components/presence/OfflineBadge", () => ({ OfflineBadge: () => <div /> }));
vi.mock("@/components/workspace/FirstBoardChooser", () => ({ FirstBoardChooser: () => <div /> }));
vi.mock("@/components/workspace/BoardAccessCard", () => ({ BoardAccessCard: () => <div /> }));
afterEach(() => { cleanup(); useWorkspace.setState({ view: "canvas" }); });
it("table toolbar follows an in-flow Workspace control row, with no fixed overlay", () => {
  useWorkspace.setState({ view: "table", bootstrapComplete: false, currentBoardId: SYSTEM_BOARD_ID });
  render(<I18nProvider locale="ko"><WorkspaceShell /></I18nProvider>);
  const controls = screen.getByTestId("view-toggle").parentElement!;
  const table = screen.getByTestId("table-content");
  expect(controls.className).not.toContain("fixed");
  expect(controls.parentElement).toBe(table.parentElement);
  expect(controls.nextElementSibling).toBe(table);
  expect(controls.parentElement?.className).toContain("flex-col");
});
it("canvas retains its floating Workspace controls", () => {
  useWorkspace.setState({ view: "canvas", bootstrapComplete: false });
  render(<I18nProvider locale="ko"><WorkspaceShell /></I18nProvider>);
  expect(screen.getByTestId("view-toggle").parentElement!.className).toContain("fixed");
});

// 탭 줄과 상단 막대는 backdrop-filter가 있어 그 안의 fixed 알림이 화면 밖으로 밀린다. 폰은 탭 줄을 그리지 않는다.
it.each([{ compact: false }, { compact: true }])(
  "보드 삭제 확인창과 되돌리기 알림은 화면 막대 밖에 하나씩 뜬다 (좁은 화면: $compact)",
  ({ compact }) => {
    const width = window.innerWidth;
    window.innerWidth = compact ? 390 : 1440;
    const board = { id: "b1", name: "지울 보드", isSystem: false, createdAt: 1, updatedAt: 1, lastOpenedAt: 1 };
    useWorkspace.setState({
      view: "canvas", bootstrapComplete: false, boards: [board], deleteDialogBoardId: "b1",
      pendingBoardUndo: {
        board, affectedNoteIds: [], rows: { notes: [], connections: [], embeddings: [], deletedAt: 0 },
        expiresAt: Date.now() + 5000, ready: true,
      },
    });
    try {
      render(<I18nProvider locale="ko"><WorkspaceShell /></I18nProvider>);
      expect(Boolean(screen.queryByTestId("canvas-tabs-mobile"))).toBe(compact);
      const toasts = document.querySelectorAll("[data-board-undo-toast]");
      const confirms = document.querySelectorAll("[data-board-delete-confirm]");
      expect(toasts).toHaveLength(1);
      expect(confirms).toHaveLength(1);
      for (const el of [toasts[0], confirms[0]]) expect(el.closest("[data-workspace-editor-header]")).toBeNull();
      expect(screen.getByText("메모는 휴지통에 남아요. 보드, 영역, 펜 그림은 5초 안에만 되돌릴 수 있어요.")).toBeTruthy();
    } finally {
      cleanup();
      useWorkspace.setState({ boards: [], deleteDialogBoardId: null, pendingBoardUndo: null });
      window.innerWidth = width;
    }
  },
);
