"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { useT } from "@/i18n/Provider";
import { OLD_SITE_URL, SITE_URL } from "@/app/site";
import { isMossDesktopHost } from "@/components/workspace/desktopHost";
import { detectInitialDesktopMode } from "@/components/workspace/desktopMode";
import { useAuth } from "@/state/auth";
import { hasMoved } from "@/state/move/moved";
import { serveMove } from "@/state/move/protocol";
import { createMoveSource, type MoveStatus } from "@/state/move/source";

const noopSubscribe = () => () => {};

function shouldOffer(): boolean {
  return (
    window.location.origin === OLD_SITE_URL &&
    !isMossDesktopHost() &&
    !detectInitialDesktopMode() &&
    !hasMoved()
  );
}

/** 옛 주소의 웹에서만 보인다. 새 주소 창을 열고, 그 창이 달라는 자료를 내준다. 일회용이다. */
export function MoveNotice() {
  const t = useT();
  const pathname = usePathname();
  const offer = useSyncExternalStore(noopSubscribe, shouldOffer, () => false);
  // 로그인 화면을 가리지 않게 로그인한 뒤에만 띄운다.
  const signedIn = useAuth((s) => s.status === "authenticated");
  const [status, setStatus] = useState<"idle" | "later" | "blocked" | MoveStatus>("idle");
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  // 옮기는 동안 이 창에서 고치지 못하게 캔버스 단축키를 막는다. 바뀌면 처음부터 다시 받아야 한다.
  const busy = status === "moving" || status === "incomplete" || status === "done";
  useEffect(() => {
    if (!busy) return;
    const block = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-move-notice]")) return;
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    window.addEventListener("keydown", block, true);
    return () => window.removeEventListener("keydown", block, true);
  }, [busy]);

  const start = () => {
    stopRef.current?.();
    stopRef.current = null;
    // 누른 그 자리에서 열어야 팝업으로 막히지 않는다. noopener 를 쓰면 두 창이 말을 못 한다.
    const peer = window.open(`${SITE_URL}/move`, "_blank");
    if (!peer) {
      setStatus("blocked");
      return;
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    stopRef.current = serveMove(peer, SITE_URL, createMoveSource(setStatus).handle);
    setStatus("moving");
  };

  const stop = () => {
    stopRef.current?.();
    stopRef.current = null;
    setStatus("later");
  };

  const appPath = pathname === "/" || pathname.startsWith("/b/");
  if (((!offer || !signedIn) && !busy) || !appPath || status === "later") return null;

  if (!busy) {
    return (
      <section
        data-move-notice
        aria-label={t("move.title")}
        className="fixed inset-x-3 bottom-24 z-[var(--z-modal)] mx-auto max-w-[360px] rounded-[18px] bg-white p-5 text-[var(--color-text)] shadow-[0_12px_40px_rgba(0,0,0,.12),0_0_0_.5px_rgba(0,0,0,.08)]"
      >
        <h2 className="text-[16px] font-semibold">{t("move.title")}</h2>
        <p className="mt-1 text-[13px] leading-5 break-keep text-[var(--color-text-muted)]">{t("move.body")}</p>
        {status === "blocked" ? (
          <p role="alert" className="mt-2 text-[12px] text-[#c0392b]">{t("move.blocked")}</p>
        ) : null}
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={start}
            className="min-h-11 flex-1 rounded-[10px] bg-[var(--color-accent-blue)] px-4 text-[14px] font-medium text-white"
          >
            {t("move.start")}
          </button>
          <button type="button" onClick={stop} className="min-h-11 px-3 text-[13px] text-[var(--color-text)]">
            {t("move.later")}
          </button>
        </div>
      </section>
    );
  }

  const prefix = status === "done" ? "done" : status === "incomplete" ? "incomplete" : "moving";
  return (
    <div data-move-notice className="fixed inset-0 z-[var(--z-toast)] flex items-center justify-center bg-[rgba(239,240,242,.75)] p-5">
      <div
        role="dialog"
        aria-modal
        aria-label={t(`move.${prefix}Title`)}
        className="w-full max-w-[340px] rounded-[18px] bg-white p-6 text-center text-[var(--color-text)] shadow-[0_12px_40px_rgba(0,0,0,.12),0_0_0_.5px_rgba(0,0,0,.08)]"
      >
        <h2 className="text-[17px] font-semibold">{t(`move.${prefix}Title`)}</h2>
        <p className="mt-2 text-[13px] leading-5 break-keep text-[var(--color-text-muted)]">{t(`move.${prefix}Body`)}</p>
        {status === "done" ? (
          <a
            href={SITE_URL}
            className="mt-4 flex min-h-11 items-center justify-center rounded-[10px] bg-[var(--color-accent-blue)] px-4 text-[14px] font-medium text-white"
          >
            {t("move.openNew")}
          </a>
        ) : (
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" onClick={start} className="min-h-11 px-3 text-[13px] font-medium underline">
              {t("move.restart")}
            </button>
            <button type="button" onClick={stop} className="min-h-11 px-3 text-[13px] text-[var(--color-text-muted)]">
              {t("move.stop")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
