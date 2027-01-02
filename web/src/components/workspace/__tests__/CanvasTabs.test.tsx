import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { CanvasTabs } from "@/components/workspace/CanvasTabs";
import {
  SYSTEM_BOARD_ID,
  setBoardNavigator,
  __resetBoardNavigatorForTest,
  useWorkspace,
} from "@/state/workspace";
import { CANVAS_TABS_KEY, loadTabs, useCanvasTabs } from "@/state/canvasTabs";
import { useAuth } from "@/state/auth/store";
import type { Board } from "@/state/db/schema";

const board = (id: string, name: string, isSystem = false): Board =>
  ({ id, name, isSystem }) as Board;

const BOARDS = [
  board(SYSTEM_BOARD_ID, "", true),
  board("b1", "식전영상"),
  board("b2", "식전영상 2"),
  board("b3", "청첩장"),
];

let navigate: ReturnType<typeof vi.fn<(id: string) => void>>;

function goTo(id: string) {
  act(() => useWorkspace.setState({ currentBoardId: id }));
}

function mount() {
  return render(
    <I18nProvider locale="ko">
      <CanvasTabs />
    </I18nProvider>,
  );
}

function tabLabels(): string[] {
  return screen
    .getAllByRole("tab")
    .map((el) => el.getAttribute("data-canvas-tab-name") ?? "");
}

beforeEach(() => {
  localStorage.clear();
  useCanvasTabs.setState(loadTabs());
  navigate = vi.fn<(id: string) => void>((id) => useWorkspace.setState({ currentBoardId: id }));
  setBoardNavigator(navigate);
  useWorkspace.setState({
    boards: BOARDS,
    currentBoardId: SYSTEM_BOARD_ID,
    bootstrapComplete: true,
    migrationPending: false,
  });
});

afterEach(() => {
  __resetBoardNavigatorForTest();
  useAuth.setState({ user: null });
  useWorkspace.setState({ boards: [], currentBoardId: SYSTEM_BOARD_ID, bootstrapComplete: false });
});

describe("finder-folders N7 · CanvasTabs", () => {
  it("연 캔버스마다 탭이 순서대로 붙고, 기본 캔버스는 계정 이름으로 보인다", () => {
    useAuth.setState({ user: { id: "u1", name: "동환", avatar: null } });
    mount();
    goTo("b1");
    goTo("b2");
    expect(tabLabels()).toEqual(["동환", "식전영상", "식전영상 2"]);
    const selected = screen.getAllByRole("tab").find((el) => el.getAttribute("aria-selected") === "true");
    expect(selected?.getAttribute("data-canvas-tab-id")).toBe("b2");
  });

  it("로그인하지 않았으면 기본 캔버스는 '기본 보드', '내 벽'은 쓰지 않는다", () => {
    mount();
    expect(tabLabels()).toEqual(["기본 보드"]);
    expect(screen.queryByText("내 벽")).toBeNull();
  });

  it("탭을 누르면 그 캔버스로 간다", () => {
    mount();
    goTo("b1");
    fireEvent.click(screen.getByText("기본 보드"));
    expect(navigate).toHaveBeenLastCalledWith(SYSTEM_BOARD_ID);
  });

  it("새로고침해도 같은 탭과 순서가 남는다", () => {
    const first = mount();
    goTo("b1");
    goTo("b3");
    goTo("b2");
    expect(JSON.parse(localStorage.getItem(CANVAS_TABS_KEY)!).ids).toEqual([
      SYSTEM_BOARD_ID,
      "b1",
      "b3",
      "b2",
    ]);
    first.unmount();
    // 새로고침: 저장된 탭 줄을 다시 읽고 주소의 캔버스(b2)로 연다.
    useCanvasTabs.setState(loadTabs());
    useWorkspace.setState({ currentBoardId: "b2" });
    mount();
    expect(tabLabels()).toEqual(["기본 보드", "식전영상", "청첩장", "식전영상 2"]);
  });

  it("마지막 탭을 닫으면 기본 캔버스가 열린다", () => {
    useCanvasTabs.setState({ ids: ["b1"], active: "b1" });
    useWorkspace.setState({ currentBoardId: "b1" });
    mount();
    expect(tabLabels()).toEqual(["식전영상"]);
    const tab = screen.getAllByRole("tab")[0];
    fireEvent.click(within(tab.parentElement!).getByRole("button", { name: /닫기/ }));
    expect(navigate).toHaveBeenLastCalledWith(SYSTEM_BOARD_ID);
    expect(tabLabels()).toEqual(["기본 보드"]);
    expect(useCanvasTabs.getState()).toMatchObject({ ids: [SYSTEM_BOARD_ID], active: SYSTEM_BOARD_ID });
  });

  it("고른 탭을 닫으면 이웃 탭으로 간다", () => {
    mount();
    goTo("b1");
    goTo("b2");
    goTo("b1");
    const tab = screen.getAllByRole("tab").find((el) => el.getAttribute("data-canvas-tab-id") === "b1")!;
    fireEvent.click(within(tab.parentElement!).getByRole("button", { name: /닫기/ }));
    expect(navigate).toHaveBeenLastCalledWith("b2");
    expect(tabLabels()).toEqual(["기본 보드", "식전영상 2"]);
  });

  it("기본 캔버스 하나만 남으면 닫기 버튼이 없다", () => {
    mount();
    expect(screen.queryByRole("button", { name: /닫기/ })).toBeNull();
  });

  it("지워진 캔버스의 탭은 보이지 않는다", () => {
    useCanvasTabs.setState({ ids: [SYSTEM_BOARD_ID, "gone", "b1"], active: SYSTEM_BOARD_ID });
    mount();
    expect(tabLabels()).toEqual(["기본 보드", "식전영상"]);
  });

  it("스토어 currentBoardId가 늦게 따라와도 닫은 탭이 되살아나지 않는다(주소가 원본)", () => {
    // 주소만 바꾸고 스토어는 그대로 두는 라우터 sink — 접근 확인이 늦는 실제 브라우저와 같다.
    let route = "b2";
    navigate.mockImplementation((id: string) => {
      route = id;
    });
    useCanvasTabs.setState({ ids: [SYSTEM_BOARD_ID, "b1", "b2"], active: "b2" });
    useWorkspace.setState({ currentBoardId: "b2" });
    const view = render(
      <I18nProvider locale="ko">
        <CanvasTabs activeBoardId={route} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "식전영상 2 닫기" }));
    expect(route).toBe("b1");
    view.rerender(
      <I18nProvider locale="ko">
        <CanvasTabs activeBoardId={route} />
      </I18nProvider>,
    );
    expect(tabLabels()).toEqual(["기본 보드", "식전영상"]);
    // 스토어가 뒤늦게 b1으로 와도 b2는 돌아오지 않는다.
    goTo("b1");
    expect(useCanvasTabs.getState().ids).toEqual([SYSTEM_BOARD_ID, "b1"]);
  });

  it("고른 탭을 닫을 때 지운 캔버스의 탭으로 가지 않는다", () => {
    useCanvasTabs.setState({ ids: [SYSTEM_BOARD_ID, "b1", "gone"], active: "b1" });
    useWorkspace.setState({ currentBoardId: "b1" });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "식전영상 닫기" }));
    expect(navigate).toHaveBeenLastCalledWith(SYSTEM_BOARD_ID);
    expect(navigate).not.toHaveBeenCalledWith("gone");
  });

  it("고르지 않은 탭의 닫기 버튼은 자리를 차지하지 않는다(폭 0, 올리면 펼침)", () => {
    mount();
    goTo("b1");
    const inactive = screen.getByRole("button", { name: "기본 보드 닫기" });
    expect(inactive.className).toContain("w-0");
    expect(inactive.className).not.toContain("opacity-0");
    expect(inactive.className).toContain("group-hover:w-5");
    const active = screen.getByRole("button", { name: "식전영상 닫기" });
    expect(active.className).toContain("w-5");
    expect(active.className).not.toMatch(/(^| )w-0( |$)/);
  });

  it("로그인·로그아웃하면 기본 캔버스 탭 이름이 바로 바뀐다", () => {
    mount();
    expect(tabLabels()).toEqual(["기본 보드"]);
    act(() => useAuth.setState({ user: { id: "u1", name: "동환", avatar: null } }));
    expect(tabLabels()).toEqual(["동환"]);
    act(() => useAuth.setState({ user: null }));
    expect(tabLabels()).toEqual(["기본 보드"]);
  });

  // finder-folders N9: 옛 브레드크럼의 「첫 벽 조각」 시험을 탭 줄로 옮겼다(경로 조각은 없어졌다).
  it("기본 캔버스 이름을 바꾸면 탭이 바꾼 이름을 쓴다", () => {
    useWorkspace.setState({
      boards: BOARDS.map((b) => (b.id === SYSTEM_BOARD_ID ? { ...b, name: "이직 고민" } : b)),
    });
    mount();
    expect(tabLabels()).toEqual(["이직 고민"]);
    expect(screen.queryByText("기본 보드")).toBeNull();
  });

  it("탭에는 아이콘 없이 이름만 보인다", () => {
    mount();
    goTo("b1");
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab.querySelector("svg")).toBeNull();
      expect(tab.textContent).toBe(tab.getAttribute("data-canvas-tab-name"));
    }
  });

  it("이름의 좌우 여백이 고르다(닫기 버튼이 보이면 오른쪽 여백은 ✕가 채운다)", () => {
    mount();
    // 기본 캔버스 하나: 닫기 버튼이 없으니 좌우가 같다. 44px 로 넓어진 상자에서도 가운데다.
    const only = screen.getByRole("tab");
    expect(only.className).toMatch(/(^| )px-2\.5( |$)/);
    expect(only.className).toContain("justify-center");

    goTo("b1");
    const [inactive, active] = screen.getAllByRole("tab");
    expect(inactive.className).toMatch(/(^| )px-2\.5( |$)/);
    // ✕: 글리프 여백 4px + mr-1.5(6px) = 왼쪽 여백 10px.
    expect(active.className).toMatch(/(^| )pl-2\.5( |$)/);
    expect(active.className).toMatch(/(^| )pr-1( |$)/);
    expect(screen.getByRole("button", { name: "식전영상 닫기" }).className).toMatch(/(^| )mr-1\.5( |$)/);
    // 터치: ✕ 상자가 44px(글리프 양옆 16px)라 이름 왼쪽도 16px(px-4)로 맞춘다.
    expect(inactive.className).toContain("pointer-coarse:px-4");
    expect(active.className).toContain("pointer-coarse:pl-4");
    expect(active.className).toContain("pointer-coarse:pr-0");
    expect(screen.getByRole("button", { name: "식전영상 닫기" }).className).toContain("pointer-coarse:mr-0");
  });
});
