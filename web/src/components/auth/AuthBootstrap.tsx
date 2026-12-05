"use client";

import { useEffect } from "react";
import { useAuth } from "@/state/auth";
import { AUTH_BROADCAST_CHANNEL } from "@/state/auth/store";

/**
 * 저장된 세션을 한 번 복원한다. 세션이 없으면 네트워크 0건 (AC-1).
 * 액세스 토큰만 만료됐으면 여기서 조용히 갱신되고, 다른 창의 로그인/로그아웃도 동기화한다.
 */
export function AuthBootstrap() {
  useEffect(() => {
    void useAuth.getState().hydrate();
    if (typeof BroadcastChannel === "undefined") return;
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
      ch.addEventListener("message", (event) => {
        const data = event.data as { type?: string } | null;
        if (data?.type === "auth-changed") {
          void useAuth.getState().syncFromStorage();
        }
      });
    } catch {
      return;
    }
    return () => {
      ch?.close();
    };
  }, []);
  return null;
}
