import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { I18nProvider } from "@/i18n/Provider";
import { AccountMenu } from "@/components/auth/AccountMenu";
import { CollabSession } from "@/components/collab/CollabSession";
import { resetAuthStore, useAuth, type AuthSession } from "@/state/auth";
import { configureCollab, resetCollabStore, useCollab } from "@/state/collab";
import { resetShareStore, useShare } from "@/state/share";
import { MOSS_OPEN_DESKTOP_SETTINGS_EVENT } from "@/components/workspace/desktopHost";
import { OPEN_SHARE_EVENT } from "@/components/share/ShareControl";
import { useWorkspace, SYSTEM_BOARD_ID } from "@/state/workspace";

type DesktopMockWindow = Window & {
  __MOSS_DESKTOP_HOST__?: boolean;
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
};

const token = (() => {
  const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "");
  return `${enc({ alg: "HS256" })}.${enc({ exp: 9_999_999_999 })}.sig`;
})();
const session: AuthSession = {
  accessToken: token,
  refreshToken: token,
  user: { id: "u1", name: "동환", avatar: null },
};

function signIn() {
  useAuth.setState({ session, user: session.user, status: "authenticated", hydrated: true, hydrating: false });
}

function mount() {
  return render(
    <I18nProvider locale="ko">
      <AccountMenu />
      <CollabSession />
    </I18nProvider>,
  );
}

function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "계정" }), { key: "Enter" });
}

beforeEach(() => {
  const win = window as DesktopMockWindow;
  delete win.__MOSS_DESKTOP_HOST__;
  delete win.__TAURI_INTERNALS__;
  resetAuthStore();
  resetCollabStore();
  resetShareStore();
});

afterEach(() => {
  const win = window as DesktopMockWindow;
  delete win.__MOSS_DESKTOP_HOST__;
  delete win.__TAURI_INTERNALS__;
  resetAuthStore();
  resetCollabStore();
  resetShareStore();
  useWorkspace.setState({ currentBoardId: SYSTEM_BOARD_ID });
});

describe("AccountMenu", () => {
  describe("폰 캔버스", () => {
    const originalWidth = window.innerWidth;
    beforeEach(() => { window.innerWidth = 390; useWorkspace.setState({ view: "canvas", simpleMode: false, trashOpen: false }); });
    afterEach(() => { window.innerWidth = originalWidth; useWorkspace.setState({ view: "canvas", simpleMode: false, trashOpen: false }); });

    it("화면에서 숨긴 도구를 메뉴에 모은다", async () => {
      signIn();
      mount();
      openMenu();
      await screen.findByText("동환");
      expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
        "공유", "표로 보기", "전체 보기", "휴지통", "간편모드 켜기", "데이터 내보내기", "데이터 가져오기", "연결된 앱", "로그아웃",
      ]);
    });

    it("공유는 숨긴 공유 단추에 여는 이벤트를 보낸다", async () => {
      signIn();
      mount();
      const onOpen = vi.fn();
      window.addEventListener(OPEN_SHARE_EVENT, onOpen);
      try {
        openMenu();
        fireEvent.click(await screen.findByRole("menuitem", { name: "공유" }));
        expect(onOpen).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener(OPEN_SHARE_EVENT, onOpen);
      }
    });

    it.each([
      ["표로 보기", () => useWorkspace.getState().view === "table"],
      ["휴지통", () => useWorkspace.getState().trashOpen],
      ["간편모드 켜기", () => useWorkspace.getState().simpleMode],
    ])("%s를 누르면 그 화면이 된다", async (name, done) => {
      signIn();
      mount();
      openMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name }));
      expect(done()).toBe(true);
    });

    it("넓은 화면에는 이 칸들이 없다", async () => {
      window.innerWidth = 1280;
      signIn();
      mount();
      openMenu();
      await screen.findByText("동환");
      expect(screen.queryByRole("menuitem", { name: "공유" })).toBeNull();
    });
  });

  it("로그인 전에는 계정 아이콘이 없다", () => {
    mount();
    expect(screen.queryByRole("button", { name: "계정" })).toBeNull();
  });

  it("아이콘을 열면 이름과 로그아웃 2줄이 보인다", async () => {
    signIn();
    mount();
    openMenu();
    expect(await screen.findByText("동환")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "로그아웃" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /앱 설정/ })).toBeNull();
  });

  it("데스크톱 호스트에서는 앱 설정 항목이 보이고 클릭 시 설정 이벤트를 보낸다", async () => {
    const win = window as DesktopMockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__TAURI_INTERNALS__ = { invoke: vi.fn() };
    const onOpenSettings = vi.fn();
    window.addEventListener(MOSS_OPEN_DESKTOP_SETTINGS_EVENT, onOpenSettings);

    try {
      signIn();
      mount();
      openMenu();
      const item = await screen.findByRole("menuitem", { name: /앱 설정/ });
      fireEvent.click(item);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(MOSS_OPEN_DESKTOP_SETTINGS_EVENT, onOpenSettings);
    }
  });

  it("로그아웃 한 번에 anonymous가 되고 공유 연결이 끊기며 보드는 남는다", async () => {
    const destroy = vi.fn();
    configureCollab({
      providerFactory: { create: () => ({ awareness: null, connect: vi.fn(), disconnect: vi.fn(), destroy }) },
      fetchBoardToken: async () => ({ boardToken: "bt", expiresInSeconds: 3600 }),
      getBoardDoc: () => new Y.Doc(),
      syncUrl: () => "ws://sync.test",
      now: () => 1_700_000_000_000,
    });
    signIn();
    useWorkspace.setState({ currentBoardId: "b1" });
    useShare.setState({ byBoard: { b1: { status: "shared", inviteToken: null } } });
    const boardsBefore = useWorkspace.getState().boards.length;

    mount();
    await waitFor(() => expect(useCollab.getState().boardId).toBe("b1"));

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "로그아웃" }));

    await waitFor(() => expect(useAuth.getState().status).toBe("anonymous"));
    await waitFor(() => expect(destroy).toHaveBeenCalled());
    expect(useCollab.getState().boardId).toBeNull();
    expect(useWorkspace.getState().boards.length).toBe(boardsBefore);
    expect(screen.queryByRole("button", { name: "계정" })).toBeNull();
  });
});
