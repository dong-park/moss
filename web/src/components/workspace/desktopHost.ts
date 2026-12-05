export interface DesktopPrefs {
  desktopOverlayEnabled: boolean;
  openAppOnLaunch: boolean;
  launchAtLogin: boolean;
  alwaysOnTop: boolean;
}

export const MOSS_OPEN_DESKTOP_SETTINGS_EVENT = "moss:open-desktop-settings";
export const MOSS_DESKTOP_PREFS_CHANGED_EVENT = "moss:desktop-prefs-changed";

interface TauriInternalsWindow extends Window {
  __MOSS_DESKTOP_HOST__?: boolean;
  __MOSS_OPEN_DESKTOP_SETTINGS__?: boolean;
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
}

function getTauriInvoke() {
  if (typeof window === "undefined") return null;
  const invoke = (window as TauriInternalsWindow).__TAURI_INTERNALS__?.invoke;
  return typeof invoke === "function" ? invoke : null;
}

export function isMossDesktopHost(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window as TauriInternalsWindow).__MOSS_DESKTOP_HOST__ === true &&
    getTauriInvoke() !== null
  );
}

export function consumePendingOpenDesktopSettings(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as TauriInternalsWindow;
  if (!win.__MOSS_OPEN_DESKTOP_SETTINGS__) return false;
  delete win.__MOSS_OPEN_DESKTOP_SETTINGS__;
  return true;
}

export async function fetchDesktopPrefs(): Promise<DesktopPrefs | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  const res = await invoke("get_desktop_prefs");
  return res as DesktopPrefs;
}

export async function saveDesktopPrefs(
  patch: Partial<DesktopPrefs>,
): Promise<DesktopPrefs | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  const res = await invoke("update_desktop_prefs", { patch });
  return res as DesktopPrefs;
}

export async function openDesktopPaletteFromHost(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke("open_desktop_palette");
}

export async function startBrowserGoogleAuth(): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke || typeof window === "undefined") {
    throw new Error("desktop host unavailable");
  }
  const res = await invoke("start_browser_google_auth", {
    origin: window.location.origin,
  });
  if (typeof res !== "string" || !res) {
    throw new Error("invalid token");
  }
  return res;
}
