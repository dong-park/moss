import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Dock } from "@/components/workspace/Dock";
import { useShortcuts } from "@/components/workspace/useShortcuts";
import { useWorkspace } from "@/state/workspace";
import { INDEX_CONTENT, INDEX_HEIGHT, INDEX_WIDTH } from "@/state/indexContent";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";

/* moss/070 — 도크 인덱스 버튼과 글자 키 I(main moss/110 이 ⌘숫자를 글자 키로 바꿔 ⌘8 대신 I). */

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
const lastCard = () => useWorkspace.getState().cards.at(-1);

function expectFreshIndex() {
  const card = lastCard();
  expect(card?.kind).toBe("text");
  expect(card?.content).toBe(INDEX_CONTENT);
  expect(card?.width).toBe(INDEX_WIDTH);
  expect(card?.height).toBe(INDEX_HEIGHT);
  // 제목 입력 상태로 온다 — 메모 창은 열지 않는다.
  expect(useWorkspace.getState().editingId).toBe(card?.id);
  expect(useWorkspace.getState().expandedCardId).toBeNull();
  return card!;
}

describe("도크 인덱스", () => {
  it("도크에 텍스트와 폴더 사이에 인덱스 버튼이 있고 이름표 단축키는 I다", () => {
    renderDock();
    const ids = [...document.querySelectorAll<HTMLElement>("button[data-dock-id]")].map((b) => b.dataset.dockId);
    expect(ids.slice(ids.indexOf("textbox"), ids.indexOf("board") + 1)).toEqual(["textbox", "index", "sticker", "board"]);
    expect(screen.getByLabelText("인덱스").getAttribute("aria-keyshortcuts")).toBe("I");
  });

  it("누르면 화면 가운데에 130×34 인덱스 메모지를 만들고 제목 입력 상태로 둔다", () => {
    renderDock();
    fireEvent.click(screen.getByLabelText("인덱스"));
    expectFreshIndex();
  });

  it("글자 키 I(한글 자판 ㅑ도 같은 자리)가 인덱스 메모지를 만들고 M은 그대로 메모다", () => {
    renderDock();
    const before = useWorkspace.getState().cards.length;
    const evt = new KeyboardEvent("keydown", { key: "ㅑ", code: "KeyI", bubbles: true, cancelable: true });
    window.dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(true);
    expect(useWorkspace.getState().cards.length).toBe(before + 1);
    expectFreshIndex();

    useWorkspace.setState({ editingId: null, selectedIds: [] });
    fireEvent.keyDown(window, { key: "m", code: "KeyM" });
    expect(lastCard()?.content).toBe("");
  });
});
