import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { DesktopSettingsControl } from "@/components/workspace/DesktopSettingsDialog";
import {
  MOSS_DESKTOP_PREFS_CHANGED_EVENT,
  MOSS_OPEN_DESKTOP_SETTINGS_EVENT,
  type DesktopPrefs,
} from "@/components/workspace/desktopHost";
import { useWorkspace } from "@/state/workspace";

type MockWindow = Window & {
  __MOSS_DESKTOP_HOST__?: boolean;
  __MOSS_OPEN_DESKTOP_SETTINGS__?: boolean;
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
};

const BASE_PREFS: DesktopPrefs = {
  desktopOverlayEnabled: true,
  openAppOnLaunch: true,
  launchAtLogin: false,
  alwaysOnTop: false,
};

function renderControl() {
  return render(
    <I18nProvider locale="ko">
      <DesktopSettingsControl />
    </I18nProvider>,
  );
}

beforeEach(() => {
  const win = window as MockWindow;
  delete win.__MOSS_DESKTOP_HOST__;
  delete win.__MOSS_OPEN_DESKTOP_SETTINGS__;
  delete win.__TAURI_INTERNALS__;
  useWorkspace.setState({ desktopMode: false });
});

afterEach(() => {
  cleanup();
});

describe("DesktopSettingsControl", () => {
  it("renders nothing in a regular web browser even when open event fires", () => {
    renderControl();
    act(() => {
      window.dispatchEvent(new CustomEvent(MOSS_OPEN_DESKTOP_SETTINGS_EVENT));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ignores open event inside desktop overlay mode even when host flag is present", () => {
    const win = window as MockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__TAURI_INTERNALS__ = { invoke: vi.fn().mockResolvedValue(BASE_PREFS) };
    useWorkspace.setState({ desktopMode: true });

    renderControl();
    act(() => {
      window.dispatchEvent(new CustomEvent(MOSS_OPEN_DESKTOP_SETTINGS_EVENT));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders nothing until opened, then loads prefs and updates via update_desktop_prefs", async () => {
    let state: DesktopPrefs = { ...BASE_PREFS };
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_desktop_prefs") return { ...state };
      if (cmd === "update_desktop_prefs") {
        const patch = (args?.patch ?? {}) as Partial<DesktopPrefs>;
        state = { ...state, ...patch };
        return { ...state };
      }
      if (cmd === "open_desktop_palette") return null;
      return null;
    });

    const win = window as MockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__TAURI_INTERNALS__ = { invoke };

    const { container } = renderControl();
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      window.dispatchEvent(new CustomEvent(MOSS_OPEN_DESKTOP_SETTINGS_EVENT));
    });

    const overlaySwitch = await screen.findByRole("switch", {
      name: "바탕화면 메모 표시",
    });
    expect(overlaySwitch.getAttribute("aria-checked")).toBe("true");
    expect(invoke).toHaveBeenCalledWith("get_desktop_prefs");

    fireEvent.click(overlaySwitch);
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("update_desktop_prefs", {
        patch: { desktopOverlayEnabled: false },
      });
      expect(overlaySwitch.getAttribute("aria-checked")).toBe("false");
    });

    const paletteBtn = screen.getByRole("button", {
      name: "바탕화면 메모 팔레트 열기",
    }) as HTMLButtonElement;
    expect(paletteBtn.disabled).toBe(true);
  });

  it("reflects moss:desktop-prefs-changed live while open", async () => {
    const invoke = vi.fn().mockResolvedValue({ ...BASE_PREFS });
    const win = window as MockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__TAURI_INTERNALS__ = { invoke };

    renderControl();
    act(() => {
      window.dispatchEvent(new CustomEvent(MOSS_OPEN_DESKTOP_SETTINGS_EVENT));
    });

    const alwaysOnTopSwitch = await screen.findByRole("switch", {
      name: "Moss 창 항상 위에 고정",
    });
    expect(alwaysOnTopSwitch.getAttribute("aria-checked")).toBe("false");

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MOSS_DESKTOP_PREFS_CHANGED_EVENT, {
          detail: { ...BASE_PREFS, alwaysOnTop: true },
        }),
      );
    });

    expect(alwaysOnTopSwitch.getAttribute("aria-checked")).toBe("true");
  });

  it("opens automatically when __MOSS_OPEN_DESKTOP_SETTINGS__ flag is pre-injected", async () => {
    const invoke = vi.fn().mockResolvedValue({ ...BASE_PREFS });
    const win = window as MockWindow;
    win.__MOSS_DESKTOP_HOST__ = true;
    win.__MOSS_OPEN_DESKTOP_SETTINGS__ = true;
    win.__TAURI_INTERNALS__ = { invoke };

    renderControl();

    await screen.findByRole("dialog", { name: "Moss 데스크톱 설정" });
    expect(win.__MOSS_OPEN_DESKTOP_SETTINGS__).toBeUndefined();
  });
});
