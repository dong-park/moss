import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useAuth } from "@/state/auth/store";
import { I18nProvider } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { useShare } from "@/state/share";
import type { Board } from "@/state/db/schema";
import { Breadcrumb } from "@/components/workspace/Breadcrumb";

const boards: Board[] = [
  { id: SYSTEM_BOARD_ID, name: "", isSystem: true, createdAt: 0 } as Board,
  { id: "b1", name: "팀 보드", isSystem: false, parentBoardId: SYSTEM_BOARD_ID, createdAt: 0 } as Board,
];

function mount() {
  return render(
    <I18nProvider locale="ko">
      <Breadcrumb />
    </I18nProvider>,
  );
}

afterEach(() => {
  useShare.setState({ byBoard: {} });
  useAuth.setState({ user: null });
});

describe("Breadcrumb — 현재 보드 조각", () => {
  it("홈 다음에 지금 보드 이름을 그린다", () => {
    useWorkspace.setState({ boards, currentBoardId: "b1" });
    mount();
    expect(screen.getByText("팀 보드").closest("[aria-current=page]")).toBeTruthy();
    expect(screen.queryByText("공유")).toBeNull();
  });

  it("첫 벽 조각은 '기본 캔버스', 이름을 바꾸면 바뀐 이름이다", () => {
    useWorkspace.setState({ boards, currentBoardId: "b1" });
    const { unmount } = mount();
    expect(screen.getByText("기본 캔버스").closest("[data-crumb-board-id]")).toBeTruthy();
    unmount();

    useWorkspace.setState({
      boards: boards.map((b) => (b.id === SYSTEM_BOARD_ID ? { ...b, name: "이직 고민" } : b)),
      currentBoardId: "b1",
    });
    mount();
    expect(screen.getByText("이직 고민").closest("[data-crumb-board-id]")).toBeTruthy();
    expect(screen.queryByText("기본 캔버스")).toBeNull();
  });

  it("공유 보드면 이름 옆에 공유 표시를 붙인다", () => {
    useWorkspace.setState({ boards, currentBoardId: "b1" });
    useShare.setState({ byBoard: { b1: { status: "shared", inviteToken: null, role: "editor" } } });
    mount();
    expect(screen.getByText("공유")).toBeTruthy();
  });

  it("로그인하면 다시 그리지 않아도 기본 캔버스 조각이 계정 이름으로 바뀐다", () => {
    useWorkspace.setState({ boards, currentBoardId: "b1" });
    mount();
    expect(screen.getByText("기본 캔버스")).toBeTruthy();
    act(() => useAuth.setState({ user: { id: "u1", name: "동환", avatar: null } }));
    expect(screen.getByText("동환").closest("[data-crumb-board-id]")).toBeTruthy();
  });
});
