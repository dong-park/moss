import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Dock } from "@/components/workspace/Dock";
import { MobileCardActions } from "@/components/workspace/MobileCardActions";
import { SHEET_DISMISS_PX, STICKER_CELL_PX } from "@/components/workspace/StickerPicker";
import { useWorkspace } from "@/state/workspace";
import { useStickerPicker } from "@/components/workspace/stickerPickerStore";
import { STICKER_RECENT_KEY } from "@/state/sticker";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";

/* moss/240 — 폰(390×844)에서 도크 스티커 단추가 아래 시트를 연다. 탭하면 가운데에 붙고 시트가 닫힌다. */

let originalStorage: PropertyDescriptor | undefined;
const originalWidth = window.innerWidth;
const originalHeight = window.innerHeight;

beforeEach(async () => {
  window.innerWidth = 390;
  window.innerHeight = 844;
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
  window.innerWidth = originalWidth;
  window.innerHeight = originalHeight;
  vi.restoreAllMocks();
  await new Promise((r) => setTimeout(r, 20));
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null, expandedCardId: null });
  useStickerPicker.setState({ open: false });
  localStorage.removeItem(STICKER_RECENT_KEY);
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

/** 폰 도크는 평상시 + 하나다 — 눌러 만들기 도구를 펼친 채로 시작한다. */
function renderPhone() {
  const view = render(
    <I18nProvider locale="ko">
      <Dock />
      <MobileCardActions canvasRef={{ current: null }} />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "만들기" }));
  return view;
}
const openCardMenu = async () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "카드 메뉴" }), { key: "ArrowDown" });
  return screen.findByRole("menu");
};
const sheet = () => document.querySelector<HTMLElement>("[data-sticker-sheet]");
const itemOf = (ch: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-sticker-sheet] [data-sticker-item]")].find((b) => b.dataset.stickerItem === ch)!;
const openFaceTab = () =>
  fireEvent.click(document.querySelector<HTMLElement>('[data-sticker-sheet] [data-sticker-group="face"]')!);
const tap = (el: Element, x = 10, y = 10) => {
  fireEvent.pointerDown(el, { button: 0, clientX: x, clientY: y, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: x, clientY: y, pointerId: 1 });
};

describe("폰 스티커 시트", () => {
  it("폰 도크의 스티커 단추를 탭하면 아래 시트가 열린다", () => {
    renderPhone();
    expect(sheet()).toBeNull();
    fireEvent.click(screen.getByLabelText("스티커"));
    const el = sheet();
    expect(el).not.toBeNull();
    expect(el!.className).toContain("bottom-0");
    expect(el!.className).toContain("inset-x-0");
  });

  it("스티커를 탭하면 시트가 닫히고 화면 가운데에 붙는다", () => {
    useWorkspace.setState({ viewport: { x: -100, y: 50, scale: 2 } });
    renderPhone();
    fireEvent.click(screen.getByLabelText("스티커"));
    openFaceTab();
    tap(itemOf("😍"));
    expect(sheet()).toBeNull();
    const card = useWorkspace.getState().cards.at(-1)!;
    expect(card.kind).toBe("sticker");
    expect(card.content).toBe("😍");
    expect(card.x + card.width / 2).toBeCloseTo((390 / 2 + 100) / 2);
    expect(card.y + (card.height ?? 0) / 2).toBeCloseTo((844 / 2 - 50) / 2);
  });

  it("칸을 밀면(스크롤) 붙이지 않는다", () => {
    renderPhone();
    fireEvent.click(screen.getByLabelText("스티커"));
    openFaceTab();
    const el = itemOf("😍");
    fireEvent.pointerDown(el, { button: 0, clientX: 10, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 40, pointerId: 1 });
    expect(useWorkspace.getState().cards).toHaveLength(0);
    expect(sheet()).not.toBeNull();
  });

  it("바깥(막)을 탭하면 닫힌다", () => {
    renderPhone();
    fireEvent.click(screen.getByLabelText("스티커"));
    const backdrop = document.querySelector("[data-sticker-backdrop]")!;
    fireEvent.pointerDown(backdrop, { button: 0, pointerId: 1 });
    // 누르는 순간에는 닫지 않는다 — 손을 뗄 때 벽이 탭을 받지 않게.
    expect(sheet()).not.toBeNull();
    fireEvent.click(backdrop);
    expect(sheet()).toBeNull();
    expect(useWorkspace.getState().cards).toHaveLength(0);
  });

  it("손잡이 줄을 끌어내리면 닫히고, 조금만 끌면 제자리로 돌아간다", () => {
    renderPhone();
    fireEvent.click(screen.getByLabelText("스티커"));
    const grab = () => document.querySelector("[data-sticker-sheet-grab]")!;
    fireEvent.pointerDown(grab(), { button: 0, clientX: 200, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 200, clientY: 530, pointerId: 1 });
    expect(sheet()!.style.transform).toBe("translateY(30px)");
    fireEvent.pointerUp(window, { clientX: 200, clientY: 530, pointerId: 1 });
    expect(sheet()).not.toBeNull();
    expect(sheet()!.style.transform).toBe("");

    fireEvent.pointerDown(grab(), { button: 0, clientX: 200, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 200, clientY: 500 + SHEET_DISMISS_PX + 20, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 200, clientY: 500 + SHEET_DISMISS_PX + 20, pointerId: 1 });
    expect(sheet()).toBeNull();
  });

  it("시트 칸과 탭은 모두 44×44 이상이다", () => {
    localStorage.setItem(STICKER_RECENT_KEY, JSON.stringify(["😀", "⭐"]));
    renderPhone();
    fireEvent.click(screen.getByLabelText("스티커"));
    expect(STICKER_CELL_PX).toBeGreaterThanOrEqual(44);
    const buttons = [...sheet()!.querySelectorAll<HTMLElement>("button")];
    // 최근 2 + 탭 6 + moss 묶음 칸
    expect(buttons.length).toBeGreaterThan(7);
    expect(sheet()!.querySelectorAll("[data-sticker-recent] [data-sticker-item]")).toHaveLength(2);
    for (const b of buttons) {
      const w = parseFloat(b.style.width || b.style.minWidth);
      const h = parseFloat(b.style.height || b.style.minHeight);
      expect(w, b.textContent ?? "").toBeGreaterThanOrEqual(44);
      expect(h, b.textContent ?? "").toBeGreaterThanOrEqual(44);
    }
    const grab = sheet()!.querySelector<HTMLElement>("[data-sticker-sheet-grab]")!;
    expect(parseFloat(grab.style.height)).toBeGreaterThanOrEqual(44);
  });

  it("붙인 스티커를 고르면 카드 메뉴에 지우기가 있고 누르면 지워진다", async () => {
    renderPhone();
    fireEvent.click(screen.getByLabelText("스티커"));
    openFaceTab();
    tap(itemOf("😂"));
    const id = useWorkspace.getState().cards.at(-1)!.id;
    act(() => { useWorkspace.getState().selectOne(id); });
    await openCardMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "지우기" }));
    expect(useWorkspace.getState().cards.find((c) => c.id === id)).toBeUndefined();
  });

  it("메모도 카드 메뉴의 지우기로 지운다 — 바에는 지우기 단추를 꺼내 두지 않는다", async () => {
    renderPhone();
    let id = "";
    act(() => { id = useWorkspace.getState().addCardAtViewportCenter("text"); });
    act(() => { useWorkspace.getState().setEditing(null); useWorkspace.getState().selectOne(id); });
    expect(screen.queryByRole("button", { name: "지우기" })).toBeNull();
    await openCardMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "지우기" }));
    expect(useWorkspace.getState().cards.find((c) => c.id === id)).toBeUndefined();
  });
});
