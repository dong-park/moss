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
              "radial-gradient(closest-side, rgb(235 236 238 / 0.96) 68%, rgb(235 236 238 / 0))",
          }}
        />
        {context ? <div className="mb-4">{context}</div> : null}
        <div className="inline-flex items-center gap-[7px] text-[19px] font-bold tracking-[-0.02em]">
          <i aria-hidden className="h-2.5 w-2.5 rounded-full bg-[var(--color-accent-lime)]" />
          moss
        </div>
        <h1 className="mb-7 mt-4 whitespace-pre-line text-[clamp(34px,4vw,58px)] font-bold leading-[1.16] tracking-[-0.035em]">
          {t("collab.auth.onboarding.title")}
        </h1>
        <div className="mx-auto w-[300px]">
          <LoginActions />
        </div>
      </div>
    </div>
  );
}
