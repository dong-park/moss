"use client";

import { useT } from "@/i18n/Provider";
import { FloatingCards } from "./FloatingCards";
import { LoginActions } from "./LoginActions";

export function LoginOnboarding({ context }: { context?: React.ReactNode } = {}) {
  const t = useT();
  return (
    <div className="fixed inset-0 z-[var(--z-panel)] flex items-center justify-center bg-[var(--color-bg)]">
      <FloatingCards />
      <div
        role="dialog"
        aria-label={t("collab.auth.onboarding.title")}
        className="relative z-[1000] text-center text-[var(--color-text)]"
      >
        <div
          aria-hidden
          className="absolute -inset-x-[160px] -inset-y-[150px] -z-10"
          style={{
            background:
              "radial-gradient(closest-side, rgb(239 240 242 / 0.96) 68%, rgb(239 240 242 / 0))",
          }}
        />
        {context ? <div className="mb-4">{context}</div> : null}
        <h1 className="mb-7">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/dooda.svg" alt={t("meta.title")} draggable={false} className="mx-auto h-[72px] w-auto select-none" />
          <span className="mt-5 block text-[17px] font-medium">{t("collab.auth.onboarding.title")}</span>
        </h1>
        <div className="mx-auto w-[300px]">
          <LoginActions />
        </div>
      </div>
    </div>
  );
}
