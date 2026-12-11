import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { gateView, WorkspaceGate } from "@/components/auth/WorkspaceGate";
import { configureAuth, resetAuthStore, useAuth } from "@/state/auth/store";
import { deleteAuthDatabase, saveSession } from "@/state/auth/tokenStore";
import { useWorkspace } from "@/state/workspace";
import type { AuthApi } from "@/state/auth/api";

beforeEach(async () => {
  await deleteAuthDatabase();
  resetAuthStore();
  useWorkspace.setState({ desktopMode: false });
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

afterEach(() => {
  cleanup();
  resetAuthStore();
  useWorkspace.setState({ desktopMode: false });
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

function mount() {
  return render(
    <I18nProvider locale="ko">
      <WorkspaceGate>
        <div>WORKSPACE</div>
      </WorkspaceGate>
    </I18nProvider>,
  );
}

describe("gateView · 복원 전후 판정 (AC-4, D5-3)", () => {
  test("저장된 세션 복원 전(anonymous)에는 온보딩도 캔버스도 아니다", () => {
    expect(gateView("anonymous", false)).toBe("loading");
    expect(gateView("anonymous", true)).toBe("onboarding");
  });

  test("세션이 복원됐으면 hydrated와 무관하게 워크스페이스", () => {
    expect(gateView("authenticated", true)).toBe("workspace");
    expect(gateView("expired", true)).toBe("workspace");
    // D5-3: 오프라인에서 갱신이 실패해 hydrated가 서지 않아도 계속 연다.
    expect(gateView("authenticated", false)).toBe("workspace");
    expect(gateView("expired", false)).toBe("workspace");
  });
});

describe("WorkspaceGate 렌더", () => {
  test("복원 전에는 빈 화면", () => {
    useAuth.setState({ status: "anonymous", hydrated: false });
    const { container } = mount();
    expect(container.textContent).toBe("");
  });

  test("anonymous + hydrated면 로그인 온보딩만, 워크스페이스는 없다", () => {
    useAuth.setState({ status: "anonymous", hydrated: true });
    mount();
    expect(
      screen.getByText("생각을 붙이면,\n연결이 보여요", { normalizer: (s) => s }),
    ).toBeTruthy();
    expect(screen.queryByText("WORKSPACE")).toBeNull();
  });

  test("authenticated면 워크스페이스를 렌더한다", () => {
    useAuth.setState({
      status: "authenticated",
      hydrated: true,
      user: { id: "u1", name: "동환", avatar: null },
    });
    mount();
    expect(screen.getByText("WORKSPACE")).toBeTruthy();
    expect(
      screen.queryByText("생각을 붙이면,\n연결이 보여요", { normalizer: (s) => s }),
    ).toBeNull();
  });

  test("expired여도 워크스페이스를 렌더한다 (D5-3)", () => {
    useAuth.setState({
      status: "expired",
      hydrated: true,
      user: { id: "u1", name: "동환", avatar: null },
    });
    mount();
    expect(screen.getByText("WORKSPACE")).toBeTruthy();
  });

  test("오프라인이라 hydrated가 서지 않아도 복원된 세션이면 연다 (AC-13)", () => {
    useAuth.setState({
      status: "authenticated",
      hydrated: false,
      user: { id: "u1", name: "동환", avatar: null },
      session: {
        accessToken: "a.b.c",
        refreshToken: "a.b.c",
        user: { id: "u1", name: "동환", avatar: null },
      },
    });
    mount();
    expect(screen.getByText("WORKSPACE")).toBeTruthy();
  });

  test("desktopMode + anonymous면 로그인 화면을 띄우지 않고 클릭 통과(captureAll: false)를 보낸다", () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    (window as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = {
      invoke,
    };
    useWorkspace.setState({ desktopMode: true });
    useAuth.setState({ status: "anonymous", hydrated: true });

    const { container } = mount();
    expect(container.textContent).toBe("");
    expect(
      screen.queryByText("생각을 붙이면,\n연결이 보여요", { normalizer: (s) => s }),
    ).toBeNull();
    expect(invoke).toHaveBeenCalledWith("update_desktop_hit_regions", {
      payload: { rects: [], captureAll: false },
    });
  });

  test("syncFromStorage는 다른 창의 로그인/로그아웃 결과를 저장소에서 동기화한다", async () => {
    const now = 1_700_000_000_000;
    const futureExp = Math.floor((now + 3_600_000) / 1000);
    const makeJwt = (exp: number) =>
      `eyJhbGciOiJub25lIn0.${btoa(JSON.stringify({ exp }))}.sig`;

    configureAuth({
      api: {
        googleLogin: vi.fn(),
        signup: vi.fn(),
        login: vi.fn(),
        refresh: vi.fn(),
        logout: vi.fn().mockResolvedValue(undefined),
        previewInvite: vi.fn(),
        acceptInvite: vi.fn(),
      } as unknown as AuthApi,
      googleIdToken: vi.fn(),
      now: () => now,
    });

    await saveSession({
      accessToken: makeJwt(futureExp),
      refreshToken: makeJwt(futureExp + 3600),
      user: { id: "u1", name: "동환", avatar: null },
    });

    await useAuth.getState().syncFromStorage();
    expect(useAuth.getState().status).toBe("authenticated");
    expect(useAuth.getState().user?.id).toBe("u1");

    await useAuth.getState().logout();
    await useAuth.getState().syncFromStorage();
    expect(useAuth.getState().status).toBe("anonymous");
    expect(useAuth.getState().user).toBeNull();
  });
});
