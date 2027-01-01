import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Dock, magnifiedSize } from "@/components/workspace/Dock";
import { __resetBoardDocsForTest, useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { MobileCardActions } from "../MobileCardActions";
import { useMobileCanvas } from "../mobileCanvas";
import { useFinder } from "@/components/finder/finderStore";
import { getDB, resetDB } from "@/state/db/schema";
import { connectionMirrorSettled, flushAll, isPersistInFlight, persistSettled } from "@/state/cardPersist";

/**
 * FEAT-sticky-redesign n8: 독(Dock) — spec AC-1~AC-5 + Enter 생성(§8 접근성).
 */

let originalStorage: PropertyDescriptor | undefined;

/** 아이콘별 가짜 화면 좌표 — hover 확대 거리 계산 테스트용. 80px 간격으로 배치. */
const RECTS: Record<string, { left: number; width: number }> = {
  펜: { left: -80, width: 72 },
  영역: { left: 0, width: 72 },
  메모: { left: 80, width: 72 },
  파일함: { left: 160, width: 72 },
  시그널스: { left: 320, width: 72 },
  휴지통: { left: 400, width: 72 },
};

function mockRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const label = this.getAttribute("aria-label");
      const r = (label && RECTS[label]) || { left: 0, width: 72 };
      return {
        left: r.left,
        right: r.left + r.width,
        top: 0,
        bottom: 56,
        width: r.width,
        height: 56,
        x: r.left,
        y: 0,
        toJSON() {
          return {};
        },
      } as DOMRect;
    },
  );
}

/** 폰 도크는 평상시 + 하나다 — 눌러 도구를 펼친다. */
const openFan = () => fireEvent.click(screen.getByRole("button", { name: "만들기" }));

function renderDock(props: Partial<React.ComponentProps<typeof Dock>> = {}) {
  return render(
    <I18nProvider locale="ko">
      <Dock {...props} />
    </I18nProvider>,
  );
}

/** 캔버스 스텁 — tryDrop이 elementFromPoint로 찾는 data-canvas-root 엘리먼트. */
function mountCanvasStub() {
  const el = document.createElement("div");
  el.setAttribute("data-canvas-root", "true");
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 1200,
      bottom: 800,
      width: 1200,
      height: 800,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  // jsdom은 elementFromPoint를 구현하지 않는다 — tryDrop이 쓰므로 미리 자리를 만든다.
  if (!document.elementFromPoint) {
    Object.defineProperty(document, "elementFromPoint", {
      value: () => null,
      writable: true,
      configurable: true,
    });
  }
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
});

async function resetDockDatabase() {
  // Card creation starts writes synchronously but does not await their completion.
  // Finish those writes and detach document observers before closing their DB.
  await flushAll();
  await persistSettled(useWorkspace.getState().cards.map((card) => card.id));
  await __resetBoardDocsForTest();
  await connectionMirrorSettled();
  await resetDB();
}

afterEach(async () => {
  cleanup();
  useFinder.setState({ open: false, position: null });
  useMobileCanvas.getState().close();
  vi.restoreAllMocks();
  await resetDockDatabase();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    heldTool: null,
    dockDrag: null,
    trashOpen: false,
    trashCount: 0,
    dropTargetTrash: false,
    viewport: { x: 0, y: 0, scale: 1 },
  });
  document.body.innerHTML = "";
  if (originalStorage) {
    Object.defineProperty(navigator, "storage", originalStorage);
  }
});

it("database teardown waits for a pending Dock note save", async () => {
  const originalWidth = window.innerWidth;
  await useStorage.getState().init();
  await useWorkspace.getState().loadFromStorage();
  const db = getDB();
  const close = vi.spyOn(db, "close");
  const saveNote = useStorage.getState().saveNote;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(useStorage.getState(), "saveNote").mockImplementation(async (patch) => {
    await gate;
    return saveNote(patch);
  });
  window.innerWidth = 1280;
  renderDock();
  fireEvent.click(screen.getByRole("button", { name: "메모" }));
  const id = useWorkspace.getState().selectedIds[0];
  expect(id).toBeTruthy();
  expect(isPersistInFlight(id)).toBe(true);
  cleanup();
  const resetting = resetDockDatabase();
  try {
    // Yield one task while the controlled save is still pending.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(close).not.toHaveBeenCalled();
  } finally {
    release();
    await persistSettled([id]);
    await resetting;
    window.innerWidth = originalWidth;
  }
  // Dexie's delete also closes the handle; every close must follow the save.
  expect(close).toHaveBeenCalled();
  expect(isPersistInFlight(id)).toBe(false);
});

describe("AC-1: 독 버튼 (펜·시그널스 임시 숨김 + 휴지통)", () => {
  // 시그널스 진입점은 숨겨 둔다. 마카는 독 버튼 하나다.
  it("마카 하나 다음에 메모판·메모·파일함·휴지통 순서로 버튼이 있다", () => {
    renderDock();
    const toolbar = screen.getByRole("toolbar");
    expect(toolbar).toBeTruthy();
    const buttons = screen.getAllByRole("button");
    const labels = buttons.map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual([
      "펜",
      "영역",
      "메모",
      "할 일",
      "링크",
      "사진",
      "텍스트",
      "인덱스",
      "스티커",
      "보드 목록",
      "휴지통",
    ]);
    // 만드는 도구와 폴더·휴지통 사이에만 구분선이 하나 있다.
    const separators = toolbar.querySelectorAll(":scope > [aria-hidden]");
    expect(separators).toHaveLength(1);
    expect(separators[0].hasAttribute("data-dock-separator")).toBe(true);
    expect(separators[0].nextElementSibling?.getAttribute("aria-label")).toBe("보드 목록");
  });

  it("FEAT-trash: 휴지통 버튼을 누르면 패널 열림 상태가 된다", () => {
    renderDock();
    fireEvent.click(screen.getByLabelText("휴지통"));
    expect(useWorkspace.getState().trashOpen).toBe(true);
  });

  it("FEAT-trash: 휴지통에 메모가 있으면 점 배지가 보인다", () => {
    useWorkspace.setState({ trashCount: 2 });
    renderDock();
    const trashBtn = screen.getByLabelText("휴지통");
    expect(trashBtn.querySelector("[data-dock-badge]")).not.toBeNull();
  });

  it("FEAT-trash-drag: dropTargetTrash면 휴지통 버튼에 강조 클래스와 1.08배가 붙는다", () => {
    useWorkspace.setState({ dropTargetTrash: true });
    renderDock();
    const trashBtn = screen.getByLabelText("휴지통");
    expect(trashBtn.className).toContain("bg-accent-lime");
    expect(trashBtn.style.transform).toContain("scale(1.08)");
  });

  it("FEAT-trash-drag: dropTargetTrash가 false면 강조가 없다", () => {
    renderDock();
    const trashBtn = screen.getByLabelText("휴지통");
    expect(trashBtn.className).not.toContain("bg-accent-lime");
    expect(trashBtn.style.transform).not.toContain("scale(1.08)");
  });

  it("사이드바 DOM이 없다", () => {
    const { container } = renderDock();
    expect(container.querySelector("aside")).toBeNull();
  });

  it("2단계 리뷰 P1-1: 평상시 독 폭이 실측되어 토큰 폭 근사(±20px)이고 화면 가운데에 온다", () => {
    // 독 컨테이너(role=toolbar) 실제 렌더 폭을 260px로 가정(토큰 269px과 ±20px 이내).
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const isToolbar = this.getAttribute("role") === "toolbar";
        const width = isToolbar ? 260 : 40;
        return {
          left: 0,
          right: width,
          top: 0,
          bottom: 56,
          width,
          height: 56,
          x: 0,
          y: 0,
          toJSON() {
            return {};
          },
        } as DOMRect;
      },
    );
    renderDock();
    const dock = screen.getByRole("toolbar");
    const expectedLeft = window.innerWidth / 2 - 260 / 2;
    expect(Math.abs(parseFloat(String(dock.style.left)) - expectedLeft)).toBeLessThan(1);
  });
});

describe("AC-2: 독 확대", () => {
  /** motion 스프링은 rAF로 DOM style을 쓴다 — 크기가 목표에 수렴할 때까지 기다린다.
   * 보이는 아이콘 크기는 버튼 칸의 크기다. 안쪽 아이콘은 72px로 그려 배율로 줄인다. */
  const widthOf = (btn: HTMLElement) => parseFloat(btn.style.width);
  const iconOf = (btn: HTMLElement) => btn.querySelector("span") as HTMLElement;

  it("magnifiedSize: 거리 0이면 72px, 멀수록 작아지고 90px 이상이면 40px", () => {
    expect(magnifiedSize(0)).toBe(72);
    expect(magnifiedSize(45)).toBeGreaterThan(40);
    expect(magnifiedSize(45)).toBeLessThan(72);
    expect(magnifiedSize(-45)).toBe(magnifiedSize(45));
    expect(magnifiedSize(90)).toBe(40);
    expect(magnifiedSize(Infinity)).toBe(40);
  });

  it("hover한 아이콘은 72px로, 이웃은 40~72px 사이로 커진다", async () => {
    mockRects();
    renderDock();
    const dock = screen.getByRole("toolbar");
    const memoBtn = screen.getByLabelText("메모");
    const neighborBtn = screen.getByLabelText("영역");

    fireEvent.mouseEnter(dock);
    // 메모 버튼 중심(80+36=116)에 마우스.
    fireEvent.mouseMove(dock, { clientX: 116 });

    await waitFor(() => expect(Math.abs(widthOf(memoBtn) - 72)).toBeLessThan(1));
    await waitFor(() => expect(Math.abs(widthOf(neighborBtn) - magnifiedSize(80))).toBeLessThan(1));
    const neighborWidth = widthOf(neighborBtn);
    expect(neighborWidth).toBeGreaterThan(40);
    expect(neighborWidth).toBeLessThan(72);
    // 가운데가 가장 크다.
    expect(widthOf(memoBtn)).toBeGreaterThan(neighborWidth);
    // 아이콘 그림 자체는 크기를 바꾸지 않는다 — 72px 그대로 두고 transform 배율만 바꾼다.
    expect(iconOf(memoBtn).style.width).toBe("72px");
    expect(iconOf(neighborBtn).style.width).toBe("72px");
    await waitFor(() => expect(iconOf(memoBtn).style.transform).toMatch(/scale\((1|0\.99\d*)\)/));
    expect(iconOf(neighborBtn).style.transform).toMatch(/scale\(0\.\d+\)/);
  });

  it("마카 트레이도 다른 버튼처럼 커서 밑에서 72px로 커지고 이름표가 뜬다", async () => {
    mockRects();
    renderDock();
    const dock = screen.getByRole("toolbar");
    const marker = screen.getByLabelText("펜");
    fireEvent.mouseEnter(dock);
    // 마카 버튼 중심(-80+36=-44)에 마우스.
    fireEvent.mouseMove(dock, { clientX: -44 });
    await waitFor(() => expect(Math.abs(parseFloat(marker.style.width) - 72)).toBeLessThan(1));
    expect(marker.querySelector("[data-dock-label]")?.textContent).toBe("펜");
  });

  it("마우스가 독을 벗어나면 40px로 돌아온다(200ms 이내)", async () => {
    mockRects();
    renderDock();
    const dock = screen.getByRole("toolbar");
    const memoBtn = screen.getByLabelText("메모");

    fireEvent.mouseEnter(dock);
    fireEvent.mouseMove(dock, { clientX: 116 });
    await waitFor(() => expect(Math.abs(widthOf(memoBtn) - 72)).toBeLessThan(1));

    const left = performance.now();
    fireEvent.mouseLeave(dock);
    await waitFor(() => expect(Math.abs(widthOf(memoBtn) - 40)).toBeLessThan(1), {
      timeout: 1000,
      interval: 5,
    });
    // jsdom rAF 해상도(~16ms)를 감안해도 200ms 안.
    expect(performance.now() - left).toBeLessThan(200);
  });

  it("동작 줄이기(prefers-reduced-motion)면 확대하지 않고 이름표만 보여준다", async () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    mockRects();
    renderDock();
    const dock = screen.getByRole("toolbar");
    const memoBtn = screen.getByLabelText("메모");
    fireEvent.mouseEnter(dock);
    fireEvent.mouseMove(dock, { clientX: 116 });
    await new Promise((r) => setTimeout(r, 50));
    expect(widthOf(memoBtn)).toBe(40);
    // 이름표는 그대로 보여야 한다.
    expect(memoBtn.textContent).toContain("메모");
  });
});

describe("moss/110: 도크 이름표에 글자 키가 보인다", () => {
  it("마우스를 올리면 「텍스트 T」처럼 글자 키가 보인다", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    mockRects();
    renderDock();
    const dock = screen.getByRole("toolbar");
    const memoBtn = screen.getByLabelText("메모");
    fireEvent.mouseEnter(dock);
    fireEvent.mouseMove(dock, { clientX: 116 });
    const label = await waitFor(() => {
      const el = memoBtn.querySelector('[data-dock-label="true"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(label.textContent).toBe("메모M");
    expect(label.querySelector('[data-dock-shortcut="true"]')?.textContent).toBe("M");
    expect(memoBtn.getAttribute("aria-keyshortcuts")).toBe("M");
    expect(memoBtn.getAttribute("title")).toContain("메모 M");
    expect(memoBtn.textContent).not.toContain("⌘");
  });

  it("버튼마다 배정한 글자 키가 붙고 휴지통에는 없다", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    renderDock();
    const expected: [string, string | null][] = [
      ["메모", "M"],
      ["할 일", "D"],
      ["링크", "L"],
      ["사진", "P"],
      ["텍스트", "T"],
      ["영역", "F"],
      ["인덱스", "I"],
      ["보드 목록", "B"],
      ["휴지통", null],
    ];
    for (const [name, key] of expected) {
      const btn = screen.getByLabelText(name);
      fireEvent.focus(btn);
      const shortcut = await waitFor(() => {
        expect(btn.querySelector('[data-dock-label="true"]')).toBeTruthy();
        return btn.querySelector('[data-dock-shortcut="true"]');
      });
      expect(shortcut?.textContent ?? null).toBe(key);
      fireEvent.blur(btn);
    }
  });

  it("맥이 아니어도 같은 글자 키다(Ctrl+ 숫자가 아니다)", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    renderDock();
    const btn = screen.getByLabelText("링크");
    fireEvent.focus(btn);
    await waitFor(() =>
      expect(btn.querySelector('[data-dock-shortcut="true"]')?.textContent).toBe("L"),
    );
    expect(btn.getAttribute("aria-keyshortcuts")).toBe("L");
  });

  it("좁은 화면(키보드 없는 compact)에는 단축키를 붙이지 않는다", () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 390;
    try {
      renderDock();
      expect(document.querySelector('[data-dock-shortcut="true"]')).toBeNull();
    } finally {
      window.innerWidth = originalWidth;
    }
  });
});

describe("AC-3: 독에서 끌어 만들기", () => {
  it("메모 아이콘을 끌어 캔버스에 놓으면 빈 메모가 생긴다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    mountCanvasStub();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(
      document.querySelector("[data-canvas-root]"),
    );
    renderDock();
    const before = useWorkspace.getState().cards.length;
    const memoBtn = screen.getByLabelText("메모");

    fireEvent.pointerDown(memoBtn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 600 });
    fireEvent.pointerUp(document, { clientX: 300, clientY: 400 });
    await new Promise((r) => setTimeout(r, 10));

    const after = useWorkspace.getState().cards;
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1].kind).toBe("text");
  });

  it("텍스트 아이콘을 끌어 놓으면 textbox가 생기고 편집 상태 (AC-1)", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    mountCanvasStub();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(
      document.querySelector("[data-canvas-root]"),
    );
    renderDock();
    const btn = screen.getByLabelText("텍스트");

    fireEvent.pointerDown(btn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 600 });
    fireEvent.pointerUp(document, { clientX: 300, clientY: 400 });
    await new Promise((r) => setTimeout(r, 10));

    const state = useWorkspace.getState();
    const card = state.cards.find((c) => c.kind === "textbox");
    expect(card).toBeDefined();
    expect(state.editingId).toBe(card!.id);
  });

  it("메모판 아이콘을 끌어 놓으면 이름이 '새 영역'인 틀이 생긴다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    mountCanvasStub();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(
      document.querySelector("[data-canvas-root]"),
    );
    renderDock();
    const frameBtn = screen.getByLabelText("영역");

    fireEvent.pointerDown(frameBtn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 600 });
    fireEvent.pointerUp(document, { clientX: 300, clientY: 400 });
    await new Promise((r) => setTimeout(r, 10));

    const frame = useWorkspace
      .getState()
      .cards.find((c) => c.kind === "frame");
    expect(frame).toBeDefined();
    expect(JSON.parse(frame!.content).name).toBe("새 영역");
  });

  it("finder-folders N6: 폴더 아이콘은 끌어도 카드를 만들지 않고, 누르면 Finder 창을 열고 닫는다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    mountCanvasStub();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(
      document.querySelector("[data-canvas-root]"),
    );
    renderDock();
    const folderBtn = screen.getByLabelText("보드 목록");
    const cardsBefore = useWorkspace.getState().cards.length;

    fireEvent.pointerDown(folderBtn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 600 });
    expect(useWorkspace.getState().dockDrag).toBeNull();
    fireEvent.pointerUp(document, { clientX: 300, clientY: 400 });
    await new Promise((r) => setTimeout(r, 10));
    expect(useWorkspace.getState().cards).toHaveLength(cardsBefore);

    fireEvent.click(folderBtn);
    expect(useFinder.getState().open).toBe(true);
    await waitFor(() => expect(folderBtn.getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(folderBtn);
    expect(useFinder.getState().open).toBe(false);
  });

  it("finder-folders N6: 모바일 더보기의 폴더도 Finder 창을 연다", async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 390;
    try {
      renderDock();
      openFan();
      const cardsBefore = useWorkspace.getState().cards.length;
      fireEvent.keyDown(screen.getByRole("button", { name: "더 보기" }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "보드 목록" }));
      expect(useFinder.getState().open).toBe(true);
      expect(useWorkspace.getState().cards).toHaveLength(cardsBefore);
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it("독 위에서 놓으면 아무것도 생기지 않는다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    // elementFromPoint가 캔버스가 아닌 dock 자신을 반환 — canvas-root 없음.
    vi.spyOn(document, "elementFromPoint").mockReturnValue(document.body);
    renderDock();
    const before = useWorkspace.getState().cards.length;
    const memoBtn = screen.getByLabelText("메모");

    fireEvent.pointerDown(memoBtn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 690 });
    fireEvent.pointerUp(document, { clientX: 105, clientY: 695 });
    await new Promise((r) => setTimeout(r, 10));

    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("Esc를 누르면 아무것도 생기지 않는다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    mountCanvasStub();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(
      document.querySelector("[data-canvas-root]"),
    );
    renderDock();
    const before = useWorkspace.getState().cards.length;
    const memoBtn = screen.getByLabelText("메모");

    fireEvent.pointerDown(memoBtn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 600 });
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.pointerUp(document, { clientX: 300, clientY: 400 });
    await new Promise((r) => setTimeout(r, 10));

    expect(useWorkspace.getState().cards.length).toBe(before);
    expect(useWorkspace.getState().dockDrag).toBeNull();
  });

  it("드래그 중 독은 확대 상태를 유지한다(dockDrag가 채워진다)", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    mountCanvasStub();
    renderDock();
    const memoBtn = screen.getByLabelText("메모");

    fireEvent.pointerDown(memoBtn, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 130, clientY: 650 });

    expect(useWorkspace.getState().dockDrag).toEqual({
      toolId: "text",
      screenX: 130,
      screenY: 650,
    });

    fireEvent.pointerUp(document, { clientX: 130, clientY: 650 });
  });
});

describe("마카는 독 버튼 하나", () => {
  function coarsePointer() {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("coarse"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  }

  it("마우스로 마카를 누르면 메뉴 없이 마지막 색 마카를 들고, 다시 누르면 내려놓는다", () => {
    useWorkspace.setState({ heldTool: null, lastMarkerColor: "green" });
    renderDock();
    fireEvent.click(screen.getByLabelText("펜"));
    expect(screen.queryByLabelText("빨강")).toBeNull();
    expect(useWorkspace.getState().heldTool).toEqual({ kind: "marker", color: "green" });
    fireEvent.click(screen.getByLabelText("펜"));
    expect(useWorkspace.getState().heldTool).toBeNull();
  });

  it("터치에서는 독 안에 마카 버튼만 있고, 색과 천은 메뉴를 열어야 보인다", () => {
    coarsePointer();
    renderDock();
    const dock = screen.getByRole("toolbar", { name: "독" });
    expect(dock.contains(screen.getByLabelText("펜"))).toBe(true);
    // 옛 펜 도구는 없고, 긋는 도구는 이 버튼 하나다.
    expect(screen.getAllByLabelText("펜")).toHaveLength(1);
    expect(screen.queryByLabelText("지우개")).toBeNull();
    fireEvent.click(screen.getByLabelText("펜"));
    expect(screen.getByLabelText("빨강")).toBeTruthy();
    expect(screen.getByLabelText("지우개")).toBeTruthy();
  });

  it("터치 메뉴에서 색을 고르면 실제 스토어의 heldTool이 바뀐다", () => {
    coarsePointer();
    renderDock();
    fireEvent.click(screen.getByLabelText("펜"));
    fireEvent.click(screen.getByLabelText("빨강"));
    expect(useWorkspace.getState().heldTool).toEqual({ kind: "marker", color: "red" });
  });
});

describe("AC-4: 독의 시그널스 (2026-09-19 임시 숨김)", () => {
  // 시그널스 진입점을 주석 처리로 숨겨 버튼이 DOM에 없다 — 복원 시 아래를 되살린다.
  // (펜 버튼은 wall-marker n2에서 마카 트레이로 대체됐다 — MarkerTray.test.tsx)
  it.skip("시그널스 버튼을 누르면 onSignalsClick이 호출된다", () => {
    const onSignalsClick = vi.fn();
    renderDock({ onSignalsClick });
    fireEvent.click(screen.getByLabelText("시그널스"));
    expect(onSignalsClick).toHaveBeenCalledTimes(1);
  });
});

describe("접근성: Enter로 화면 가운데에 생성", () => {
  it("메모 버튼에 Enter(클릭)를 누르면 화면 가운데에 메모가 생긴다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    renderDock();
    const before = useWorkspace.getState().cards.length;
    const memoBtn = screen.getByLabelText("메모");
    memoBtn.focus();
    fireEvent.click(memoBtn);
    await new Promise((r) => setTimeout(r, 10));
    const after = useWorkspace.getState().cards;
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1].kind).toBe("text");
  });

  it("메모판 버튼 클릭(Enter) → 화면 가운데에 메모판 생성", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    renderDock();
    const frameBtn = screen.getByLabelText("영역");
    fireEvent.click(frameBtn);
    await new Promise((r) => setTimeout(r, 10));
    const frame = useWorkspace
      .getState()
      .cards.find((c) => c.kind === "frame");
    expect(frame).toBeDefined();
  });
});

describe("compact dock", () => {
  const originalWidth = window.innerWidth;
  afterEach(() => { window.innerWidth = originalWidth; });

  it.each([360, 390, 430, 767])("shows one + at %ipx and unfolds the primary tools above it", (width) => {
    window.innerWidth = width;
    renderDock();
    expect(screen.getAllByRole("button").map(b => b.getAttribute("aria-label"))).toEqual(["만들기"]);
    openFan();
    // 휴지통은 폰 계정 메뉴로 갔다.
    expect(screen.getAllByRole("button").map(b => b.getAttribute("aria-label")))
      .toEqual(["만들기 닫기", "펜", "메모", "할 일", "사진", "스티커", "더 보기"]);
    // 옛 펜 도구는 없고, 긋는 도구는 이 버튼 하나다.
    expect(screen.getAllByLabelText("펜")).toHaveLength(1);
    expect(screen.queryByLabelText("시그널스")).toBeNull();
  });

  it("opens by keyboard, creates a link memo, and closes", async () => {
    window.innerWidth = 390;
    renderDock();
    openFan();
    // Canvas owns compact selection controls; retain the full dialog assertions.
    render(<I18nProvider locale="ko"><MobileCardActions canvasRef={{ current: null }} /></I18nProvider>);
    const more = screen.getByRole("button", { name: "더 보기" });
    fireEvent.keyDown(more, { key: "ArrowDown" });
    const link = await screen.findByRole("menuitem", { name: "링크" });
    expect(screen.getAllByRole("menuitem").map(b => b.getAttribute("aria-label"))).toEqual(["영역", "링크", "텍스트", "보드 목록"]);
    expect(link.textContent).toContain("주소와 페이지 미리보기");
    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(useWorkspace.getState().cards).toHaveLength(1);
    expect(useWorkspace.getState().cards[0].kind).toBe("text");
    const id = useWorkspace.getState().cards[0].id;
    expect(useWorkspace.getState().editingId).toBeNull();
    expect(useWorkspace.getState().selectedIds).toEqual([id]);
    expect(useMobileCanvas.getState().operation).toMatchObject({kind:"link",cardId:id});
    expect(screen.getByRole("dialog", {name:"링크 주소 수정"})).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", {name:"링크 주소"}));
    fireEvent.click(screen.getByRole("button", {name:"취소"}));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useWorkspace.getState().cards).toHaveLength(1);
  });

  it.each([["영역", "frame"], ["텍스트", "textbox"]])("More creates %s", async (label, kind) => {
    window.innerWidth = 390;
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    renderDock();
    openFan();
    fireEvent.keyDown(screen.getByRole("button", { name: "더 보기" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(useWorkspace.getState().cards.some(c => c.kind === kind)).toBe(true);
  });

  it("compact primary memo still supports drag/drop and suppresses the trailing click", async () => {
    window.innerWidth = 360;
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const canvas = mountCanvasStub();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    renderDock();
    openFan();
    const before = useWorkspace.getState().cards.length;
    const memo = screen.getByLabelText("메모");
    fireEvent.pointerDown(memo, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(document, { clientX: 100, clientY: 600 });
    expect(useWorkspace.getState().dockDrag?.toolId).toBe("text");
    fireEvent.pointerUp(document, { clientX: 300, clientY: 400 });
    fireEvent.click(memo);
    expect(useWorkspace.getState().dockDrag).toBeNull();
    expect(useWorkspace.getState().cards).toHaveLength(before + 1);
  });

  it("folds back to the single + after creating from the unfolded tools", async () => {
    window.innerWidth = 390;
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    renderDock();
    openFan();
    fireEvent.click(screen.getByRole("button", { name: "할 일" }));
    expect(useWorkspace.getState().cards.some(c => c.kind === "text")).toBe(true);
    expect(screen.getAllByRole("button").map(b => b.getAttribute("aria-label"))).toEqual(["만들기"]);
  });

  it("outside pointer and resize dismiss the extra tools", async () => {
    window.innerWidth = 390;
    renderDock();
    openFan();
    const more = screen.getByRole("button", { name: "더 보기" });
    fireEvent.keyDown(more, { key: "ArrowDown" });
    await screen.findByRole("menu");
    fireEvent.pointerDown(document.body, { pointerType: "mouse", button: 0 });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // 바깥을 누르면 펼친 도구도 접혀 + 하나만 남는다.
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
    openFan();
    fireEvent.keyDown(screen.getByRole("button", { name: "더 보기" }), { key: "ArrowDown" });
    await screen.findByRole("menu");
    window.innerWidth = 1280;
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.getByRole("button", { name: "영역" })).toBeTruthy();
  });

  it("Escape dismisses and restores focus", async () => {
    window.innerWidth = 360;
    renderDock();
    openFan();
    const more = screen.getByRole("button", { name: "더 보기" });
    fireEvent.keyDown(more, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });
});
