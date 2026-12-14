import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Dock } from "@/components/workspace/Dock";
import { useShortcuts } from "@/components/workspace/useShortcuts";
import { useWorkspace } from "@/state/workspace";
import { useStickerPicker } from "@/components/workspace/stickerPickerStore";
import { STICKER_RECENT_KEY } from "@/state/sticker";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";

/* spec 210 — 도크 스티커 버튼과 글자 키 S가 고르기 창을 연다. 클릭하면 화면 가운데 96px 스티커. */

let originalStorage: PropertyDescriptor | undefined;

beforeEach(async () => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    value: {
      persist: vi.fn(async () => true),
      persisted: vi.fn(async () => false),
      estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
      getDirectory: vi.fn(),
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  await useStorage.getState().init();
  await useWorkspace.getState().loadFromStorage();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((r) => setTimeout(r, 20));
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null, expandedCardId: null });
  useStickerPicker.setState({ open: false });
  localStorage.removeItem(STICKER_RECENT_KEY);
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

function Keys() {
  useShortcuts();
  return null;
}

function renderDock() {
  return render(
    <I18nProvider locale="ko">
      <Keys />
      <Dock />
    </I18nProvider>,
  );
}
const picker = () => document.querySelector("[data-sticker-picker]");

describe("도크 스티커", () => {
  it("도크 스티커 버튼은 인덱스 뒤, 폴더 앞에 있고 단축키는 S다", () => {
    renderDock();
    const btn = screen.getByLabelText("스티커");
    expect(btn.getAttribute("aria-keyshortcuts")).toBe("S");
    const ids = [...document.querySelectorAll<HTMLElement>("button[data-dock-id]")].map((b) => b.dataset.dockId);
    expect(ids.indexOf("sticker")).toBe(ids.indexOf("board") - 1);
  });

  it("도크 버튼을 누르면 고르기 창이 열리고 다시 누르면 닫힌다. 카드는 만들지 않는다", () => {
    renderDock();
    expect(picker()).toBeNull();
    fireEvent.click(screen.getByLabelText("스티커"));
    expect(picker()).not.toBeNull();
    expect(screen.getByRole("tab", { name: "moss" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "얼굴" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "손" })).toBeTruthy();
    expect(useWorkspace.getState().cards).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("스티커"));
    expect(picker()).toBeNull();
  });

  it("글자 키 S(한글 자판 ㄴ)가 창을 열고 Esc가 닫는다", () => {
    renderDock();
    const evt = new KeyboardEvent("keydown", { key: "ㄴ", code: "KeyS", bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(evt); });
    expect(evt.defaultPrevented).toBe(true);
    expect(picker()).not.toBeNull();
    act(() => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(picker()).toBeNull();
  });

  it("첫 탭 moss에 스티커 12개가 그림으로 있고, 클릭하면 moss:<이름> 스티커가 붙는다", () => {
    renderDock();
    fireEvent.click(screen.getByLabelText("스티커"));
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs[0]).toBe("moss");
    const items = [...document.querySelectorAll<HTMLElement>("[role=tabpanel] [data-sticker-item]")];
    expect(items).toHaveLength(12);
    for (const it of items) {
      expect(it.dataset.stickerItem).toMatch(/^moss:/);
      expect(it.querySelector("img")?.getAttribute("src")).toMatch(/^\/stickers\/moss\/[a-z-]+\.svg$/);
    }
    const heart = items.find((b) => b.dataset.stickerItem === "moss:heart")!;
    fireEvent.pointerDown(heart, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 10, pointerId: 1 });
    const card = useWorkspace.getState().cards.at(-1)!;
    expect(card.kind).toBe("sticker");
    expect(card.content).toBe("moss:heart");
    expect(card.width).toBe(96);
  });

  it("이모지를 클릭하면 화면 가운데에 96px 스티커가 −8°~8°로 붙고 최근 줄 맨 앞에 온다", () => {
    useWorkspace.setState({ viewport: { x: -100, y: 50, scale: 2 } });
    renderDock();
    fireEvent.click(screen.getByLabelText("스티커"));
    fireEvent.click(screen.getByRole("tab", { name: "얼굴" }));
    const item = [...document.querySelectorAll<HTMLElement>("[data-sticker-item]")].find((b) => b.dataset.stickerItem === "😍")!;
    fireEvent.pointerDown(item, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 10, pointerId: 1 });
    const card = useWorkspace.getState().cards.at(-1)!;
    expect(card.kind).toBe("sticker");
    expect(card.content).toBe("😍");
    expect(card.width).toBe(96);
    expect(card.height).toBe(96);
    // 가운데(화면 → 월드)
    const cx = (window.innerWidth / 2 + 100) / 2;
    const cy = (window.innerHeight / 2 - 50) / 2;
    expect(card.x + 48).toBeCloseTo(cx);
    expect(card.y + 48).toBeCloseTo(cy);
    expect(Math.abs(card.rotation ?? 0)).toBeLessThanOrEqual(8);
    expect(useWorkspace.getState().editingId).toBeNull();
    const recent = [...document.querySelectorAll<HTMLElement>("[data-sticker-recent] [data-sticker-item]")].map((b) => b.dataset.stickerItem);
    expect(recent[0]).toBe("😍");
  });
});
