import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Dock } from "@/components/workspace/Dock";
import { __resetBoardDocsForTest, useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { connectionMirrorSettled, flushAll, persistSettled } from "@/state/cardPersist";

/** 독바 끌기 — 마우스·터치·펜이 같은 길(pointer 이벤트)을 탄다. */

let originalStorage: PropertyDescriptor | undefined;

type PointerKind = "mouse" | "touch" | "pen";
const POINTERS: PointerKind[] = ["mouse", "touch", "pen"];

const TOOLS = [
  ["영역", "frame"],
  ["메모", "text"],
  ["할 일", "text"],
  ["링크", "text"],
  ["사진", "photo"],
  ["텍스트", "textbox"],
  ["인덱스", "text"],
] as const;

const at = (pointerType: PointerKind, x: number, y: number, pointerId = 1) => ({
  pointerType,
  pointerId,
  clientX: x,
  clientY: y,
  button: 0,
  isPrimary: pointerId === 1,
});

const cards = () => useWorkspace.getState().cards;
const dockDrag = () => useWorkspace.getState().dockDrag;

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
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
  await useStorage.getState().init();
  await useWorkspace.getState().loadFromStorage();

  const canvas = document.createElement("div");
  canvas.setAttribute("data-canvas-root", "true");
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1200, height: 800 }) as DOMRect;
  document.body.appendChild(canvas);
  Object.defineProperty(document, "elementFromPoint", {
    value: () => canvas,
    writable: true,
    configurable: true,
  });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await flushAll();
  await persistSettled(cards().map((c) => c.id));
  await __resetBoardDocsForTest();
  await connectionMirrorSettled();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    expandedCardId: null,
    dockDrag: null,
    viewport: { x: 0, y: 0, scale: 1 },
  });
  document.body.innerHTML = "";
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

function renderDock() {
  render(
    <I18nProvider locale="ko">
      <Dock />
    </I18nProvider>,
  );
}

/** 끌어 놓기. 터치·펜은 암묵 캡처라 이후 이벤트도 버튼에서 올라온다. */
function drag(button: HTMLElement, type: PointerKind) {
  fireEvent.pointerDown(button, at(type, 100, 700));
  fireEvent.pointerMove(button, at(type, 300, 400));
  fireEvent.pointerUp(button, at(type, 300, 400));
}

describe.each(POINTERS)("%s로 끌어 만들기", (type) => {
  it.each(TOOLS)("%s: 미리보기가 따라오고 놓은 자리에 하나만 생긴다", (label, kind) => {
    renderDock();
    const button = screen.getByLabelText(label);
    const before = cards().length;

    fireEvent.pointerDown(button, at(type, 100, 700));
    fireEvent.pointerMove(button, at(type, 500, 300));
    expect(dockDrag()).toMatchObject({ screenX: 500, screenY: 300 });
    fireEvent.pointerUp(button, at(type, 600, 350));
    fireEvent.click(button, { detail: 1 });

    expect(dockDrag()).toBeNull();
    expect(cards()).toHaveLength(before + 1);
    const card = cards().at(-1)!;
    expect(card.kind).toBe(kind);
    // 놓은 자리: 가로는 커서가 카드 가운데, 세로는 위에서 20px.
    expect(card.x + card.width / 2).toBeCloseTo(600, 0);
    expect(card.y).toBeCloseTo(330, 0);
  });

  it.each(TOOLS)("%s: 브라우저 기본 스크롤이 끌기를 가로채지 않는다", (label) => {
    renderDock();
    expect(screen.getByLabelText(label).style.touchAction).toBe("none");
  });
});

describe("시작 거리", () => {
  it.each(["touch", "pen"] as const)("%s: 8px 이하로 떨린 탭은 끌기가 아니라 누르기다", (type) => {
    renderDock();
    const button = screen.getByLabelText("메모");
    fireEvent.pointerDown(button, at(type, 100, 700));
    fireEvent.pointerMove(button, at(type, 108, 700));
    expect(dockDrag()).toBeNull();
    fireEvent.pointerUp(button, at(type, 108, 700));
    expect(cards()).toHaveLength(0);
    fireEvent.click(button, { detail: 1 });
    expect(cards()).toHaveLength(1);
  });

  it.each(["touch", "pen"] as const)("%s: 8px를 넘으면 끌기다", (type) => {
    renderDock();
    const button = screen.getByLabelText("메모");
    fireEvent.pointerDown(button, at(type, 100, 700));
    fireEvent.pointerMove(button, at(type, 109, 700));
    expect(dockDrag()).not.toBeNull();
    fireEvent.pointerCancel(button, at(type, 109, 700));
  });

  it("마우스는 지금처럼 4px를 넘으면 끌기다", () => {
    renderDock();
    const button = screen.getByLabelText("메모");
    fireEvent.pointerDown(button, at("mouse", 100, 700));
    fireEvent.pointerMove(button, at("mouse", 104, 700));
    expect(dockDrag()).toBeNull();
    fireEvent.pointerMove(button, at("mouse", 105, 700));
    expect(dockDrag()).not.toBeNull();
    fireEvent.pointerCancel(button, at("mouse", 105, 700));
  });
});

describe.each(POINTERS)("%s 끌기 취소", (type) => {
  const start = () => {
    renderDock();
    const button = screen.getByLabelText("메모");
    fireEvent.pointerDown(button, at(type, 100, 700));
    fireEvent.pointerMove(button, at(type, 300, 400));
    expect(dockDrag()).not.toBeNull();
    return button;
  };
  const expectNothing = (button: HTMLElement) => {
    expect(dockDrag()).toBeNull();
    // 취소 뒤의 이동·놓기는 아무 일도 하지 않는다.
    fireEvent.pointerMove(button, at(type, 320, 420));
    fireEvent.pointerUp(button, at(type, 320, 420));
    fireEvent.click(button, { detail: 1 });
    expect(dockDrag()).toBeNull();
    expect(cards()).toHaveLength(0);
  };

  it("pointercancel", () => {
    const button = start();
    fireEvent.pointerCancel(button, at(type, 300, 400));
    expectNothing(button);
  });

  it("Esc", () => {
    const button = start();
    fireEvent.keyDown(document, { key: "Escape" });
    expectNothing(button);
  });

  it("창 포커스 잃음", () => {
    const button = start();
    fireEvent.blur(window);
    expectNothing(button);
  });
});

describe("처음 포인터만 따른다", () => {
  it("끄는 중 다른 손가락이 닿고 움직이고 떼도 처음 끌기가 이어진다", () => {
    renderDock();
    const memo = screen.getByLabelText("메모");
    const text = screen.getByLabelText("텍스트");
    fireEvent.pointerDown(memo, at("touch", 100, 700, 1));
    fireEvent.pointerMove(memo, at("touch", 300, 400, 1));

    fireEvent.pointerDown(text, at("touch", 200, 700, 2));
    fireEvent.pointerMove(text, at("touch", 900, 100, 2));
    expect(dockDrag()).toMatchObject({ screenX: 300, screenY: 400 });
    fireEvent.pointerCancel(text, at("touch", 900, 100, 2));
    fireEvent.pointerUp(text, at("touch", 900, 100, 2));
    expect(cards()).toHaveLength(0);
    expect(dockDrag()).not.toBeNull();

    fireEvent.pointerUp(memo, at("touch", 300, 400, 1));
    expect(cards()).toHaveLength(1);
    expect(cards()[0].kind).toBe("text");
  });
});

describe("끌기 뒤의 키보드 실행", () => {
  it("click이 따라오지 않은 끌기 뒤에도 Enter가 바로 만든다", () => {
    renderDock();
    const button = screen.getByLabelText("메모");
    drag(button, "touch");
    expect(cards()).toHaveLength(1);
    // 브라우저의 Enter: keydown 다음에 click(detail 0).
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button, { detail: 0 });
    expect(cards()).toHaveLength(2);
  });
});
