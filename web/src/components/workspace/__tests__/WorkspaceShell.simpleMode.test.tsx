import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { WorkspaceShell } from "../WorkspaceShell";
import { useWorkspace, SYSTEM_BOARD_ID } from "@/state/workspace";

const BOARD = "00000000-0000-0000-0000-000000000000";

vi.mock("next/navigation", () => ({ usePathname: () => `/b/${BOARD}` }));
vi.mock("@/components/auth/WorkspaceGate", () => ({
  WorkspaceGate: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/workspace/Canvas", () => ({ Canvas: () => <div data-testid="canvas" /> }));
vi.mock("@/components/workspace/table/MemoTable", () => ({
  MemoTable: () => <div data-testid="table-content" />,
}));
vi.mock("@/components/workspace/table/ViewToggle", () => ({
  ViewToggle: () => <div data-testid="view-toggle" />,
}));
vi.mock("@/components/workspace/Breadcrumb", () => ({
  Breadcrumb: () => <div data-testid="breadcrumb" />,
}));
vi.mock("@/components/workspace/SubcanvasUndoToast", () => ({ SubcanvasUndoToast: () => <div /> }));
vi.mock("@/components/workspace/cards/MemoExpandDialog", () => ({ MemoExpandDialog: () => <div /> }));
vi.mock("@/components/workspace/MemberDeleteConfirmDialog", () => ({
  MemberDeleteConfirmDialog: () => <div />,
}));
vi.mock("@/components/workspace/Dock", () => ({ Dock: () => <div data-testid="dock" /> }));
vi.mock("@/components/workspace/DockDragPreview", () => ({ DockDragPreview: () => <div /> }));
vi.mock("@/components/workspace/ShortcutsBinder", () => ({ ShortcutsBinder: () => <div /> }));
vi.mock("@/components/privacy/AICallPreview", () => ({ AICallPreview: () => <div /> }));
vi.mock("@/components/signals/SignalsPanel", () => ({ SignalsPanel: () => <div /> }));
vi.mock("@/components/export/ExportModal", () => ({ ExportModal: () => <div /> }));
vi.mock("@/components/export/ImportDialog", () => ({ ImportDialog: () => <div /> }));
vi.mock("@/components/auth/AuthBootstrap", () => ({ AuthBootstrap: () => <div /> }));
vi.mock("@/components/auth/SessionExpiredCard", () => ({ AuthSessionOverlay: () => <div /> }));
vi.mock("@/components/collab/CollabSession", () => ({ CollabSession: () => <div /> }));
vi.mock("@/components/collab/UploadChoiceDialog", () => ({ UploadChoiceDialog: () => <div /> }));
vi.mock("@/components/share/ShareControlMount", () => ({ ShareControlMount: () => <div /> }));
vi.mock("@/components/auth/AccountMenu", () => ({ AccountMenu: () => <div /> }));
vi.mock("@/components/presence/OfflineBadge", () => ({ OfflineBadge: () => <div /> }));
vi.mock("@/components/workspace/SaveFeedback", () => ({ SaveFeedback: () => <div /> }));
vi.mock("@/components/workspace/StorageFailureNotice", () => ({ StorageFailureNotice: () => <div /> }));
vi.mock("@/components/workspace/BoardAccessCard", () => ({ BoardAccessCard: () => <div /> }));

const shell = () =>
  render(
    <I18nProvider locale="ko">
      <WorkspaceShell />
    </I18nProvider>,
  );

beforeEach(() => {
  useWorkspace.setState({
    simpleMode: false,
    view: "canvas",
    bootstrapComplete: false,
    currentBoardId: SYSTEM_BOARD_ID,
  });
  window.history.replaceState({}, "", `/b/${BOARD}`);
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

describe("WorkspaceShell · 간편모드 (spec/simple-mode AC-1)", () => {
  it("평소에는 도구 줄·경로·독이 있다", () => {
    shell();
    expect(screen.queryByTestId("workspace-controls")).toBeTruthy();
    expect(screen.queryByTestId("breadcrumb")).toBeTruthy();
    expect(screen.queryByTestId("dock")).toBeTruthy();
  });

  it("간편모드에서는 도구 줄·경로·독이 DOM에 없다", () => {
    useWorkspace.setState({ simpleMode: true });
    shell();
    expect(screen.queryByTestId("workspace-controls")).toBeNull();
    expect(screen.queryByTestId("breadcrumb")).toBeNull();
    expect(screen.queryByTestId("dock")).toBeNull();
    expect(screen.queryByTestId("canvas")).toBeTruthy();
  });

  it("보드 화면에 간편모드 단추가 있다", () => {
    const { container } = shell();
    expect(container.querySelector("[data-simple-toggle]")).toBeTruthy();
  });

  it("표 보기에서는 단추를 두지 않는다", () => {
    useWorkspace.setState({ view: "table" });
    const { container } = shell();
    expect(container.querySelector("[data-simple-toggle]")).toBeNull();
  });

  it("?simple=1 주소로 열면 간편모드로 시작한다", () => {
    window.history.replaceState({}, "", `/b/${BOARD}?simple=1`);
    const { container } = shell();
    expect(useWorkspace.getState().simpleMode).toBe(true);
    expect(container.querySelector("[data-testid=workspace-controls]")).toBeNull();
  });
});
