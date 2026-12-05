"use client";

import { useEffect } from "react";
import { sendDesktopHitRegions } from "@/components/workspace/desktopHitRegions";
import { type AuthStatus, useAuth } from "@/state/auth";
import { useWorkspace } from "@/state/workspace";
import { AccountOwnerGuard } from "./AccountOwnerGuard";
import { LoginOnboarding } from "./LoginOnboarding";

export type GateView = "loading" | "onboarding" | "workspace";

export function gateView(status: AuthStatus, hydrated: boolean): GateView {
  if (status === "authenticated" || status === "expired") return "workspace";
  if (!hydrated) return "loading";
  return "onboarding";
}

/**
 * 세션 복원(AuthBootstrap)이 끝난 뒤에만 워크스페이스를 보여 준다.
 * - 로그인 전/로그아웃 후: 일반 웹·응용프로그램 창은 `<LoginOnboarding />`을 띄운다.
 * - 바탕화면 오버레이(`desktopMode`)에서는 불투명 로그인 화면을 띄우지 않고 클릭을 통과시킨다.
 */
export function WorkspaceGate({ children }: { children: React.ReactNode }) {
  const status = useAuth((s) => s.status);
  const hydrated = useAuth((s) => s.hydrated);
  const desktopMode = useWorkspace((s) => s.desktopMode);

  const view = gateView(status, hydrated);

  useEffect(() => {
    if (desktopMode && view !== "workspace") {
      sendDesktopHitRegions({ rects: [], captureAll: false });
    }
  }, [desktopMode, view]);

  if (view === "loading") return null;
  if (view === "onboarding") {
    return desktopMode ? null : <LoginOnboarding />;
  }
  return (
    <>
      <AccountOwnerGuard />
      {children}
    </>
  );
}
