"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useT } from "@/i18n/Provider";
import { OLD_SITE_URL } from "@/app/site";
import { AuthBootstrap } from "@/components/auth/AuthBootstrap";
import { LoginActions } from "@/components/auth/LoginActions";
import { useAuth } from "@/state/auth";
import { connectMove, MoveDisconnectedError, type MoveRequest } from "@/state/move/protocol";
import { isComplete, MOVE_KINDS, MoveAccountError, receiveMove, type MoveCounts } from "@/state/move/receive";
import { useWorkspace } from "@/state/workspace";

type Phase = "waiting" | "running" | "done" | "incomplete" | "account" | "disconnected" | "error";

const noopSubscribe = () => () => {};

/** 새 주소의 `/move`. 옛 주소가 연 창에서만 돌고, 로그인하면 바로 옮기기 시작한다. */
export function MovePage() {
  const t = useT();
  const status = useAuth((s) => s.status);
  const hydrated = useAuth((s) => s.hydrated);
  const bootstrapComplete = useWorkspace((s) => s.bootstrapComplete);
  // 서버에서 그릴 때는 모른다(null).
  const connected = useSyncExternalStore<boolean | null>(noopSubscribe, () => window.opener !== null, () => null);
  const [phase, setPhase] = useState<Phase>("waiting");
  const [counts, setCounts] = useState<MoveCounts | null>(null);
  const requestRef = useRef<MoveRequest | null>(null);
  const runningRef = useRef(false);

  useEffect(() => {
    const opener = window.opener as Window | null;
    if (!opener) return;
    const link = connectMove(opener, OLD_SITE_URL);
    requestRef.current = link.request;
    return link.close;
  }, []);

  const run = useCallback(async () => {
    const request = requestRef.current;
    if (!request || runningRef.current) return;
    runningRef.current = true;
    setPhase("running");
    setCounts(null);
    try {
      const report = await receiveMove(request, setCounts);
      setCounts(report.counts);
      setPhase(report.complete ? "done" : "incomplete");
    } catch (err) {
      console.warn("[moss] 자료 옮기기 멈춤", err);
      setPhase(
        err instanceof MoveAccountError ? "account" : err instanceof MoveDisconnectedError ? "disconnected" : "error",
      );
    } finally {
      runningRef.current = false;
    }
  }, []);

  const ready = connected === true && status === "authenticated" && bootstrapComplete;
  useEffect(() => {
    if (ready && phase === "waiting") void run();
  }, [ready, phase, run]);

  const missing = counts
    ? MOVE_KINDS.filter((k) => counts[k].moved < counts[k].total).map((k) =>
        t("move.receive.missing", {
          kind: t(`move.receive.kind.${k}`),
          count: counts[k].total - counts[k].moved,
        }),
      )
    : [];

  const message =
    phase === "running" ? t("move.receive.running")
    : phase === "done" ? t("move.receive.done")
    : phase === "incomplete"
      ? counts && !isComplete(counts)
        ? t("move.receive.incomplete", { items: missing.join(", ") })
        : t("move.receive.changed")
    : phase === "account" ? t("move.receive.account")
    : phase === "disconnected" ? t("move.receive.disconnected")
    : phase === "error" ? t("move.receive.error")
    : null;

  const needsLogin = connected === true && hydrated && status !== "authenticated";
  const button =
    "mt-5 flex min-h-11 w-full items-center justify-center rounded-[10px] bg-[var(--color-accent-blue)] px-4 text-[14px] font-medium text-white";

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--color-bg)] p-5 text-[var(--color-text)]">
      <AuthBootstrap />
      <div className="w-full max-w-[360px] rounded-[18px] bg-white p-7 text-center shadow-[0_12px_40px_rgba(0,0,0,.08),0_0_0_.5px_rgba(0,0,0,.05)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/dooda.svg" alt={t("meta.title")} draggable={false} className="mx-auto h-10 w-auto select-none" />
        <h1 className="mt-4 text-[18px] font-semibold">{phase === "done" ? t("move.doneTitle") : t("move.start")}</h1>

        {connected === false ? (
          <>
            <p className="mt-2 text-[13px] text-[var(--color-text-muted)]">{t("move.receive.direct")}</p>
            <a href={OLD_SITE_URL} className={button}>{t("move.receive.openOld")}</a>
          </>
        ) : needsLogin ? (
          <>
            <p className="mt-2 text-[13px] text-[var(--color-text-muted)]">{t("move.receive.login")}</p>
            <LoginActions />
          </>
        ) : (
          <>
            {message ? (
              <p
                role={phase === "running" || phase === "done" ? "status" : "alert"}
                className={`mt-2 break-keep text-[13px] leading-5 ${phase === "running" || phase === "done" ? "text-[var(--color-text-muted)]" : "text-[#c0392b]"}`}
              >
                {message}
              </p>
            ) : null}
            {counts ? (
              <dl className="mt-5 space-y-1.5 text-[14px]">
                {MOVE_KINDS.map((k) => (
                  <div key={k} data-move-kind={k} className="flex justify-between">
                    <dt className="text-[var(--color-text-muted)]">{t(`move.receive.kind.${k}`)}</dt>
                    <dd className={phase === "incomplete" && counts[k].moved < counts[k].total ? "font-medium text-[#c0392b]" : "tabular-nums"}>
                      {counts[k].moved} / {counts[k].total}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {phase === "done" ? (
              // 화면이 들고 있는 옮기기 전 상태를 버리도록 페이지를 새로 연다.
              <button type="button" onClick={() => window.location.replace("/")} className={button}>{t("move.openNew")}</button>
            ) : null}
            {phase === "incomplete" || phase === "error" ? (
              <button type="button" onClick={() => void run()} className={button}>{t("move.restart")}</button>
            ) : null}
            {phase === "disconnected" ? <a href={OLD_SITE_URL} className={button}>{t("move.receive.openOld")}</a> : null}
            {phase === "account" ? (
              <button
                type="button"
                onClick={() => void useAuth.getState().logout().then(() => setPhase("waiting"))}
                className={button}
              >
                {t("move.receive.logout")}
              </button>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
