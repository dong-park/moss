"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useT } from "@/i18n/Provider";
import {
  attachGoogleSignIn,
  GoogleClientIdMissingError,
} from "@/state/auth/googleIdentity";

const PORT_RE = /^\d{4,5}$/;
const STATE_RE = /^[0-9a-f]{16,64}$/;

function isValidCallbackParams(
  port: string | null,
  state: string | null,
): { port: number; state: string } | null {
  if (!port || !state) return null;
  if (!PORT_RE.test(port) || !STATE_RE.test(state)) return null;
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1024 || num > 65535) return null;
  return { port: num, state };
}

function submitLoopbackForm(port: number, state: string, idToken: string): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = `http://127.0.0.1:${port}/callback`;
  form.style.display = "none";

  const stateInput = document.createElement("input");
  stateInput.type = "hidden";
  stateInput.name = "state";
  stateInput.value = state;

  const tokenInput = document.createElement("input");
  tokenInput.type = "hidden";
  tokenInput.name = "idToken";
  tokenInput.value = idToken;

  form.appendChild(stateInput);
  form.appendChild(tokenInput);
  document.body.appendChild(form);
  form.submit();
}

function DesktopAuthContent() {
  const t = useT();
  const searchParams = useSearchParams();
  const params = isValidCallbackParams(
    searchParams.get("port"),
    searchParams.get("state"),
  );
  const hostRef = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!params || !host) return;
    let cancelled = false;
    let detach: (() => void) | undefined;

    attachGoogleSignIn(host, {
      width: 280,
      onToken: (idToken) => {
        if (cancelled) return;
        setSending(true);
        submitLoopbackForm(params.port, params.state, idToken);
      },
    }).then(
      (d) => {
        if (cancelled) d();
        else detach = d;
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof GoogleClientIdMissingError) {
          setLoadError(t("collab.auth.googleNoClient"));
        } else {
          setLoadError(t("collab.auth.googleLoadFailed"));
        }
      },
    );

    return () => {
      cancelled = true;
      detach?.();
      host.replaceChildren();
    };
  }, [params, t]);

  return (
    <main className="moss-float flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-[360px] rounded-[18px] bg-white/95 p-7 text-center text-[var(--color-text)] shadow-[0_12px_40px_rgba(0,0,0,.08),0_0_0_.5px_rgba(0,0,0,.05)]">
        <div className="inline-flex items-center gap-[7px] text-[17px] font-bold tracking-[-0.02em]">
          <i
            aria-hidden
            className="h-2.5 w-2.5 rounded-full bg-[var(--color-accent-lime)]"
          />
          moss
        </div>
        <h1 className="mt-3 text-[20px] font-bold tracking-[-0.02em]">
          {t("collab.auth.desktopAuthTitle")}
        </h1>

        {!params ? (
          <p className="mt-3 text-[13px] text-[#c0392b]">
            {t("collab.auth.desktopAuthInvalid")}
          </p>
        ) : sending ? (
          <p className="mt-5 text-[13px] text-[#636366]">
            {t("collab.auth.desktopAuthSending")}
          </p>
        ) : (
          <>
            <p className="mt-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
              {t("collab.auth.desktopAuthSubtitle")}
            </p>
            <div className="mt-5 flex min-h-[44px] justify-center">
              <div ref={hostRef} />
            </div>
            {loadError ? (
              <p role="alert" className="mt-3 text-[12px] text-[#c0392b]">
                {loadError}
              </p>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}

export default function DesktopAuthPage() {
  return (
    <Suspense fallback={null}>
      <DesktopAuthContent />
    </Suspense>
  );
}
