import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { GoogleSlot } from "@/components/auth/GoogleSlot";
import { configureAuth, resetAuthStore, useAuth } from "@/state/auth/store";
import type { AuthApi } from "@/state/auth/api";

type MockWindow = Window & {
  __MOSS_DESKTOP_HOST__?: boolean;
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
};

beforeEach(() => {
  resetAuthStore();
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_CLIENT_ID", "test-client-id");
  const win = window as MockWindow;
  delete win.__MOSS_DESKTOP_HOST__;
  delete win.__TAURI_INTERNALS__;
});

afterEach(() => {
  cleanup();
  resetAuthStore();
  vi.unstubAllEnvs();
  const win = window as MockWindow;
  delete win.__MOSS_DESKTOP_HOST__;
  delete win.__TAURI_INTERNALS__;
});

describe("GoogleSlot · desktop host system-browser flow", () => {
  it("renders system-browser Google button and exchanges returned idToken via loginWithGoogle", async () => {
    const googleLogin = vi.fn().mockResolvedValue({
      accessToken: "acc",
      refreshToken: "ref",
      user: { id: "u-1", name: "동환", avatar: null },
    });
    configureAuth({
      api: { googleLogin } as unknown as AuthApi,
      googleIdToken: vi.fn(),
      now: () => 1_700_000_000_000,
    });

    const invoke = vi.fn().mockResolvedValue("loopback.id.token");
    const win = window as MockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__TAURI_INTERNALS__ = { invoke };

    const onStatus = vi.fn();
    render(
      <I18nProvider locale="ko">
        <GoogleSlot online={true} mailBusy={false} onStatus={onStatus} />
      </I18nProvider>,
    );

    const btn = screen.getByRole("button", { name: "Google 계정으로 로그인" });
    expect(document.querySelector('script[src*="accounts.google.com"]')).toBeNull();

    fireEvent.click(btn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("start_browser_google_auth", {
        origin: window.location.origin,
      });
      expect(googleLogin).toHaveBeenCalledWith("loopback.id.token");
      expect(useAuth.getState().status).toBe("authenticated");
    });
  });

  it("shows notice and re-enables button if system-browser auth fails", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("timeout"));
    const win = window as MockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__TAURI_INTERNALS__ = { invoke };

    render(
      <I18nProvider locale="ko">
        <GoogleSlot online={true} mailBusy={false} onStatus={vi.fn()} />
      </I18nProvider>,
    );

    const btn = screen.getByRole("button", {
      name: "Google 계정으로 로그인",
    }) as HTMLButtonElement;
    fireEvent.click(btn);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("브라우저 로그인을 완료하지 못했어요");
    expect(btn.disabled).toBe(false);
  });
});
