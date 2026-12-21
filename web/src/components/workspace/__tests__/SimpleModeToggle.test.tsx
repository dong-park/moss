import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { SimpleModeToggle } from "../SimpleModeToggle";
import { useWorkspace } from "@/state/workspace";

/**
 * spec/simple-mode.md 성공 기준 5·6 — 떠 있는 단추.
 * 왼쪽 아래 88×88 안에 포인터가 들어오면 보이고, 나가면 숨는다.
 * 숨은 동안에는 클릭이 통과해야 보드 조작을 막지 않는다(AC-9).
 */

function card(id: string) {
  return { id, kind: "text", x: 0, y: 0, w: 200, h: 200, content: "메모" } as never;
}

function view() {
  return render(
    <I18nProvider locale="ko">
      <SimpleModeToggle />
    </I18nProvider>,
  );
}

function toggleEl(container: HTMLElement) {
  const el = container.querySelector<HTMLElement>("[data-simple-toggle]");
  if (!el) throw new Error("간편모드 단추가 없다");
  return el;
}

function pointerAt(x: number, y: number) {
  fireEvent.pointerMove(window, { clientX: x, clientY: y });
}

const desktopWidth = window.innerWidth;

beforeEach(() => {
  useWorkspace.setState({ simpleMode: false, selectedIds: [], cards: [], expandedCardId: null, editingId: null, penMode: false });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: desktopWidth });
});

describe("간편모드 단추", () => {
  it("처음에는 숨고 클릭이 통과한다", () => {
    const { container } = view();
    const el = toggleEl(container);
    expect(el.dataset.visible).toBe("false");
    expect(el.getAttribute("aria-label")).toBeTruthy();
  });

  it("왼쪽 아래 구석으로 포인터가 오면 보인다", () => {
    const { container } = view();
    const el = toggleEl(container);
    pointerAt(12, window.innerHeight - 12);
    expect(el.dataset.visible).toBe("true");
  });

  it("구석을 벗어나면 다시 숨는다", () => {
    const { container } = view();
    const el = toggleEl(container);
    pointerAt(12, window.innerHeight - 12);
    expect(el.dataset.visible).toBe("true");
    pointerAt(window.innerWidth / 2, window.innerHeight / 2);
    expect(el.dataset.visible).toBe("false");
  });

  it("포커스를 받으면 보인다", () => {
    const { container } = view();
    const el = toggleEl(container);
    fireEvent.focus(el);
    expect(el.dataset.visible).toBe("true");
  });

  it("포인터로 누른 뒤에는 포커스를 남기지 않는다", () => {
    const { container } = view();
    const el = toggleEl(container);
    fireEvent.focus(el);
    expect(el.dataset.visible).toBe("true");
    fireEvent.pointerDown(el);
    fireEvent.click(el);
    expect(el.dataset.visible).toBe("false");
  });

  it("키보드로 누른 클릭은 포커스를 남긴다", () => {
    const { container } = view();
    const el = toggleEl(container);
    fireEvent.focus(el);
    fireEvent.click(el);
    expect(el.dataset.visible).toBe("true");
  });

  it("누르면 간편모드가 켜지고, 다시 누르면 꺼진다", () => {
    const { container } = view();
    fireEvent.click(toggleEl(container));
    expect(useWorkspace.getState().simpleMode).toBe(true);
    fireEvent.click(toggleEl(container));
    expect(useWorkspace.getState().simpleMode).toBe(false);
  });

  it("aria-pressed가 지금 상태를 말한다", () => {
    const { container } = view();
    expect(toggleEl(container).getAttribute("aria-pressed")).toBe("false");
    act(() => useWorkspace.setState({ simpleMode: true }));
    expect(toggleEl(container).getAttribute("aria-pressed")).toBe("true");
  });

  // moss/190: 폰에서 카드를 고르면 아래 조작 바가 왼쪽 아래까지 차지한다 — 겹치지 않게 비킨다.
  it("좁은 폭 평소에는 계정 메뉴로 옮겨 숨고, 간편모드일 때만 끄는 단추로 남는다", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    act(() => useWorkspace.setState({ simpleMode: false }));
    const { container } = view();
    expect(container.querySelector("[data-simple-toggle]")).toBeNull();
    act(() => useWorkspace.setState({ simpleMode: true }));
    expect(container.querySelector("[data-simple-toggle]")).not.toBeNull();
  });

  it("좁은 폭에서 카드를 고르면 조작 바와 겹치지 않게 숨는다", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    act(() => useWorkspace.setState({ simpleMode: true }));
    const { container } = view();
    expect(container.querySelector("[data-simple-toggle]")).not.toBeNull();
    act(() => useWorkspace.setState({ cards: [card("c1")], selectedIds: ["c1"] }));
    expect(container.querySelector("[data-simple-toggle]")).toBeNull();
    act(() => useWorkspace.setState({ selectedIds: [] }));
    expect(container.querySelector("[data-simple-toggle]")).not.toBeNull();
  });

  // 리뷰 주의: 숨기는 조건은 바가 뜨는 조건(딱 한 장, 펼침·편집·펜 아님)과 같아야 한다.
  it.each([
    ["여럿 고름", { cards: [card("c1"), card("c2")], selectedIds: ["c1", "c2"] }],
    ["펼쳐 편집 중", { cards: [card("c1")], selectedIds: ["c1"], expandedCardId: "c1" }],
    ["제자리 편집 중", { cards: [card("c1")], selectedIds: ["c1"], editingId: "c1" }],
    ["펜 모드", { cards: [card("c1")], selectedIds: ["c1"], penMode: true }],
  ])("좁은 폭이라도 조작 바가 없을 때(%s)는 남는다", (_name, state) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    act(() => useWorkspace.setState({ simpleMode: true }));
    const { container } = view();
    act(() => useWorkspace.setState(state as never));
    expect(container.querySelector("[data-simple-toggle]")).not.toBeNull();
  });

  it("넓은 폭에서는 카드를 골라도 남는다", () => {
    const { container } = view();
    act(() => useWorkspace.setState({ cards: [card("c1")], selectedIds: ["c1"] }));
    expect(container.querySelector("[data-simple-toggle]")).not.toBeNull();
  });
});
