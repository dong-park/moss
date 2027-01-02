import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { WorkspaceShell } from "../WorkspaceShell";
import { resetAuthStore, useAuth } from "@/state/auth";
import { resetCollabStore, useCollab } from "@/state/collab";
import { useSaveFeedback } from "@/state/saveFeedback";
import { useWorkspace, SYSTEM_BOARD_ID } from "@/state/workspace";

/** 손가락 화면의 오른쪽 위 막대는 평소에 접히고 계정 단추로 펼친다. 접는 모양은 canvasControls.module.css 가 그린다. */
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
vi.mock("@/components/share/ShareControlMount", () => ({ ShareControlMount: () => <div /> }));
vi.mock("@/components/workspace/StorageFailureNotice", () => ({ StorageFailureNotice: () => <div /> }));
vi.mock("@/components/workspace/BoardAccessCard", () => ({ BoardAccessCard: () => <div /> }));


const originalMatchMedia = window.matchMedia;
const originalWidth = window.innerWidth;
const setPointer = (coarse: boolean) => {
  window.matchMedia = ((query: string) => ({
    matches: coarse && query.includes("coarse"), media: query,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  })) as unknown as typeof window.matchMedia;
};
const setOnline = (value: boolean) =>
  Object.defineProperty(window.navigator, "onLine", { value, configurable: true });
const shell = () => render(<I18nProvider locale="ko"><WorkspaceShell /></I18nProvider>);
const bar = () => screen.getByTestId("workspace-controls");
const avatar = () => screen.getByRole("button", { name: "계정" });
const press = (el: Element) => fireEvent.pointerDown(el, { button: 0, ctrlKey: false, pointerType: "touch" });

beforeEach(() => {
  window.innerWidth = 1180;
  setPointer(true);
  setOnline(true);
  useAuth.setState({ user: { id: "u1", name: "동환", avatar: null }, status: "authenticated", hydrated: true });
  useWorkspace.setState({ simpleMode: false, view: "canvas", bootstrapComplete: false, currentBoardId: SYSTEM_BOARD_ID });
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  window.innerWidth = originalWidth;
  setOnline(true);
  resetAuthStore();
  resetCollabStore();
  useSaveFeedback.setState({ boards: {} });
});

describe("손가락 화면의 오른쪽 위 막대", () => {
  it("평소에는 접혀 있고, 계정 단추를 누르면 메뉴 없이 펼쳐지고, 한 번 더 누르면 메뉴가 열린다", () => {
    shell();
    expect(bar().dataset.touch).toBe("true");
    expect(bar().dataset.expanded).toBe("false");
    press(avatar());
    expect(bar().dataset.expanded).toBe("true");
    expect(screen.queryByRole("menu")).toBeNull();
    press(avatar());
    expect(screen.queryByRole("menu")).toBeTruthy();
  });

  it("막대 안을 누르면 펼친 채로 있고, 판을 누르면 접힌다", () => {
    shell();
    press(avatar());
    press(screen.getByTestId("view-toggle"));
    expect(bar().dataset.expanded).toBe("true");
    press(screen.getByTestId("canvas"));
    expect(bar().dataset.expanded).toBe("false");
  });

  it("키보드로 막대에 들어오면 펼친다", () => {
    shell();
    fireEvent.keyUp(avatar(), { key: "Tab" });
    expect(bar().dataset.expanded).toBe("true");
  });

  it("저장에 실패하면 누르지 않아도 펼친다", () => {
    useSaveFeedback.setState({ boards: { [SYSTEM_BOARD_ID]: { document: { revision: 1, pending: [], failed: [1] } } } } as never);
    shell();
    expect(bar().dataset.expanded).toBe("true");
  });

  it("계정 단추가 없으면 펼칠 방법이 없으므로 접지 않는다", () => {
    resetAuthStore();
    shell();
    expect(bar().dataset.touch).toBeUndefined();
  });
});

describe("오프라인 표시", () => {
  it.each([{ coarse: true }, { coarse: false }])("막대를 펼치지 않고 점만 단다 (손가락: $coarse)", ({ coarse }) => {
    setPointer(coarse);
    useCollab.setState({ boardId: SYSTEM_BOARD_ID });
    shell();
    expect(bar().dataset.offline).toBeUndefined();
    act(() => { setOnline(false); window.dispatchEvent(new Event("offline")); });
    expect(bar().dataset.expanded).toBe("false");
    expect(bar().dataset.offline).toBe("true");
    expect(screen.getByTestId("offline-badge")).toBeTruthy();
  });
});

describe("바뀌지 않는 화면", () => {
  it("마우스 화면은 계정 단추 한 번에 메뉴가 열린다", () => {
    setPointer(false);
    shell();
    expect(bar().dataset.touch).toBeUndefined();
    press(avatar());
    expect(screen.queryByRole("menu")).toBeTruthy();
  });

  it("폰은 계정 단추 한 번에 메뉴가 열리고 오프라인 글자가 그대로 뜬다", () => {
    window.innerWidth = 390;
    setOnline(false);
    useCollab.setState({ boardId: SYSTEM_BOARD_ID });
    shell();
    expect(bar().dataset.touch).toBeUndefined();
    expect(bar().dataset.expanded).toBe("true");
    expect(bar().dataset.offline).toBeUndefined();
    press(avatar());
    expect(screen.queryByRole("menu")).toBeTruthy();
  });
});
