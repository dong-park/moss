"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useT } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { isComposingKey } from "./ime";
import {
  consumePendingOpenDesktopSettings,
  fetchDesktopPrefs,
  isMossDesktopHost,
  MOSS_DESKTOP_PREFS_CHANGED_EVENT,
  MOSS_OPEN_DESKTOP_SETTINGS_EVENT,
  openDesktopPaletteFromHost,
  saveDesktopPrefs,
  type DesktopPrefs,
} from "./desktopHost";

type PrefKey = keyof DesktopPrefs;

const PREF_ROWS: readonly {
  key: PrefKey;
  labelKey: string;
  descKey: string;
}[] = [
  {
    key: "desktopOverlayEnabled",
    labelKey: "workspace.desktopSettings.desktopOverlay.label",
    descKey: "workspace.desktopSettings.desktopOverlay.desc",
  },
  {
    key: "openAppOnLaunch",
    labelKey: "workspace.desktopSettings.openAppOnLaunch.label",
    descKey: "workspace.desktopSettings.openAppOnLaunch.desc",
  },
  {
    key: "launchAtLogin",
    labelKey: "workspace.desktopSettings.launchAtLogin.label",
    descKey: "workspace.desktopSettings.launchAtLogin.desc",
  },
  {
    key: "alwaysOnTop",
    labelKey: "workspace.desktopSettings.alwaysOnTop.label",
    descKey: "workspace.desktopSettings.alwaysOnTop.desc",
  },
];

const noopSubscribe = () => () => {};
const getServerSnapshot = () => false;

function useIsMossDesktopHost(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    isMossDesktopHost,
    getServerSnapshot,
  );
}

/**
 * macOS Moss.app 데스크톱 설정 모달 컨트롤러.
 * 계정 메뉴("앱 설정"), 메뉴바(⌘,), 또는 트레이에서 열리며 일반 웹과 바탕화면 오버레이에서는 비활성화된다.
 */
export function DesktopSettingsControl() {
  const t = useT();
  const desktopMode = useWorkspace((s) => s.desktopMode);
  const isHost = useIsMossDesktopHost();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(null);
  const [busyKey, setBusyKey] = useState<PrefKey | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!isHost || desktopMode) return;
    let cancelled = false;

    if (consumePendingOpenDesktopSettings()) {
      Promise.resolve().then(() => {
        if (!cancelled) setOpen(true);
      });
    }

    const onOpenSettings = () => {
      setOpen(true);
    };
    const onPrefsChanged = (event: Event) => {
      const detail = (event as CustomEvent<DesktopPrefs | undefined>).detail;
      if (detail && typeof detail.desktopOverlayEnabled === "boolean") {
        setPrefs(detail);
        setError(false);
      }
    };

    window.addEventListener(MOSS_OPEN_DESKTOP_SETTINGS_EVENT, onOpenSettings);
    window.addEventListener(MOSS_DESKTOP_PREFS_CHANGED_EVENT, onPrefsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(
        MOSS_OPEN_DESKTOP_SETTINGS_EVENT,
        onOpenSettings,
      );
      window.removeEventListener(
        MOSS_DESKTOP_PREFS_CHANGED_EVENT,
        onPrefsChanged,
      );
    };
  }, [isHost, desktopMode]);

  useEffect(() => {
    if (!open || !isHost || desktopMode) return;
    let cancelled = false;
    fetchDesktopPrefs()
      .then((next) => {
        if (!cancelled && next) {
          setPrefs(next);
          setError(false);
        }
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isHost, desktopMode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!isHost || desktopMode || !open) {
    return null;
  }

  const handleToggle = async (key: PrefKey) => {
    if (!prefs || busyKey) return;
    const nextValue = !prefs[key];
    setBusyKey(key);
    setError(false);
    try {
      const updated = await saveDesktopPrefs({ [key]: nextValue });
      if (updated) {
        setPrefs(updated);
      }
    } catch {
      setError(true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenPalette = async () => {
    if (!prefs?.desktopOverlayEnabled) return;
    try {
      await openDesktopPaletteFromHost();
    } catch {
      setError(true);
    }
  };

  return (
    <div className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4">
      <div
        aria-hidden="true"
        className="absolute inset-0 backdrop-blur-md"
        style={{ background: "rgba(239,240,242,.35)" }}
        onClick={() => setOpen(false)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("workspace.desktopSettings.title")}
        className="relative w-full max-w-[400px] rounded-[18px] bg-white/95 p-6 shadow-[0_12px_40px_rgba(0,0,0,.08),0_0_0_.5px_rgba(0,0,0,.05)]"
      >
        <h3 className="text-center text-[17px] font-semibold text-text">
          {t("workspace.desktopSettings.title")}
        </h3>
        <p className="mt-1 text-center text-[12px] text-[var(--color-text-muted)]">
          {t("workspace.desktopSettings.subtitle")}
        </p>

        <div className="mt-5 space-y-3">
          {PREF_ROWS.map((row) => {
            const checked = prefs ? prefs[row.key] : false;
            const disabled = !prefs || busyKey === row.key;
            return (
              <div
                key={row.key}
                className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-white/70 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-text">
                    {t(row.labelKey)}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[var(--color-text-muted)]">
                    {t(row.descKey)}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  aria-label={t(row.labelKey)}
                  disabled={disabled}
                  onClick={() => void handleToggle(row.key)}
                  className={`relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    checked ? "bg-[#1c1c1e]" : "bg-[#d1d1d6]"
                  }`}
                >
                  <span
                    className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform ${
                      checked ? "translate-x-[18px]" : "translate-x-[2px]"
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>

        <div className="mt-4">
          <button
            type="button"
            disabled={!prefs?.desktopOverlayEnabled}
            onClick={() => void handleOpenPalette()}
            className="w-full cursor-pointer rounded-xl border border-border bg-white px-3 py-2 text-[13px] font-medium text-text transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {t("workspace.desktopSettings.openPalette")}
          </button>
        </div>

        <div className="mt-4 rounded-xl bg-black/[0.03] px-3.5 py-3 text-[11px] leading-relaxed text-[#636366]">
          <div className="font-semibold text-text">
            {t("workspace.desktopSettings.tipTitle")}
          </div>
          <p className="mt-1">{t("workspace.desktopSettings.tipPalette")}</p>
          <p className="mt-0.5">{t("workspace.desktopSettings.tipClose")}</p>
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-center text-[12px] text-red-600">
            {t("workspace.desktopSettings.error")}
          </p>
        ) : null}

        <button
          type="button"
          onClick={() => setOpen(false)}
          className="mt-4 flex w-full cursor-pointer items-center justify-center rounded-lg px-4 py-2 text-[12px] font-medium text-[var(--color-text-muted)] transition-colors hover:bg-hover hover:text-text"
        >
          {t("workspace.desktopSettings.close")}
        </button>
      </div>
    </div>
  );
}
