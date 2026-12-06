import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useShortcuts } from "@/components/workspace/useShortcuts";
import { useWorkspace, CAPTURE_TOOLS, type Card } from "@/state/workspace";
import { EMPTY_LINK_CONTENT } from "@/components/workspace/linkMemo";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";

let originalStorage: PropertyDescriptor | undefined;

function Mount() {
  useShortcuts();
  return null;
}

beforeEach(() => {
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
});

afterEach(async () => {
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    pendingAIGate: null,
    lastToolId: "text",
    textPlacementArmed: false,
    expandedCardId: null,
  });
  if (originalStorage) {
    Object.defineProperty(navigator, "storage", originalStorage);
  }
});

describe("FEAT-capture AC-1: 글로벌 단축키", () => {
  it("Cmd+Shift+N → lastToolId로 카드 추가", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    // FEAT-sticky-redesign: CaptureToolId가 "text" 하나로 줄어 lastToolId도 항상 "text".
    useWorkspace.setState({ lastToolId: "text" });

    render(<Mount />);

    const before = useWorkspace.getState().cards.length;
    fireEvent.keyDown(window, {
      key: "N",
      code: "KeyN",
      metaKey: true,
      shiftKey: true,
    });
    await new Promise((r) => setTimeout(r, 10));

    const after = useWorkspace.getState().cards;
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1].kind).toBe("text");
  });

  it("Cmd+1 → CAPTURE_TOOLS[0] (text) 카드 추가", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();

    render(<Mount />);
    const before = useWorkspace.getState().cards.length;
    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true });
    await new Promise((r) => setTimeout(r, 10));
    const after = useWorkspace.getState().cards;
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1].kind).toBe(CAPTURE_TOOLS[0]);
  });

  it("Cmd+1~7 → 메모·할일·링크·사진·텍스트·메모판·파일함 순서로 화면 가운데에 만든다 (spec 030)", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const createBoard = vi
      .spyOn(useWorkspace.getState(), "createSubcanvasAtViewportCenter")
      .mockImplementation((() => Promise.resolve(null)) as never);
    useWorkspace.setState({ createSubcanvasAtViewportCenter: createBoard });
    render(<Mount />);

    const made: { kind: string; content?: string }[] = [];
    for (let i = 1; i <= 6; i++) {
      const before = useWorkspace.getState().cards.length;
      const evt = new KeyboardEvent("keydown", { key: String(i), code: `Digit${i}`, metaKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(evt);
      await new Promise((r) => setTimeout(r, 5));
      expect(evt.defaultPrevented).toBe(true);
      const cards = useWorkspace.getState().cards;
      expect(cards.length).toBe(before + 1);
      const last = cards[cards.length - 1];
      made.push({ kind: last.kind, content: last.content });
      // 할 일·링크는 만들자마자 편집을 연다 — 다음 단축키를 위해 닫는다.
      useWorkspace.setState({ editingId: null });
    }
    expect(made.map((m) => m.kind)).toEqual(["text", "text", "text", "photo", "textbox", "frame"]);
    expect(made[0].content ?? "").toBe("");
    expect(made[1].content).toBe("- [ ] ");
    expect(made[2].content).toBe(EMPTY_LINK_CONTENT);

    // Cmd+7 → 파일함(하위 캔버스) — 도크 버튼과 같은 스토어 액션.
    fireEvent.keyDown(window, { key: "7", code: "Digit7", metaKey: true });
    expect(createBoard).toHaveBeenCalledTimes(1);

    // Cmd+9는 대상이 없어 아무 일도 안 한다(Cmd+8은 moss/070 인덱스).
    const before = useWorkspace.getState().cards.length;
    fireEvent.keyDown(window, { key: "9", code: "Digit9", metaKey: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("Ctrl+3(맥 밖)도 링크를 만든다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    render(<Mount />);
    fireEvent.keyDown(window, { key: "3", code: "Digit3", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 5));
    const cards = useWorkspace.getState().cards;
    expect(cards[cards.length - 1].content).toBe(EMPTY_LINK_CONTENT);
  });

  it("addCardAt 호출 시 lastToolId 자동 갱신 (Cmd+1 후 Cmd+Shift+N → 동일 도구)", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    render(<Mount />);

    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true });
    await new Promise((r) => setTimeout(r, 5));
    const tool = CAPTURE_TOOLS[0]; // index 1-1 = 0 → "text"
    expect(useWorkspace.getState().lastToolId).toBe(tool);

    fireEvent.keyDown(window, {
      key: "N",
      code: "KeyN",
      metaKey: true,
      shiftKey: true,
    });
    await new Promise((r) => setTimeout(r, 5));
    const cards = useWorkspace.getState().cards;
    expect(cards[cards.length - 1].kind).toBe(tool);
  });

  it("입력 중(input focus) Cmd+숫자는 무시", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const { container } = render(
      <>
        <Mount />
        <input data-testid="typing" />
      </>,
    );
    const input = container.querySelector("input")!;
    input.focus();
    const before = useWorkspace.getState().cards.length;
    for (let i = 1; i <= 7; i++) {
      fireEvent.keyDown(window, { key: String(i), code: `Digit${i}`, metaKey: true });
    }
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("메모 편집 중(contenteditable·editingId) Cmd+숫자는 무시", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const { container } = render(
      <>
        <Mount />
        <div contentEditable="true" suppressContentEditableWarning tabIndex={0}>메모</div>
      </>,
    );
    (container.querySelector("[contenteditable]") as HTMLElement).focus();
    const before = useWorkspace.getState().cards.length;
    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true });
    (document.activeElement as HTMLElement).blur();
    useWorkspace.setState({ editingId: "somebody" });
    fireEvent.keyDown(window, { key: "2", code: "Digit2", metaKey: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("modifier 없이 단순 N키는 무시", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    render(<Mount />);
    const before = useWorkspace.getState().cards.length;
    fireEvent.keyDown(window, { key: "N", code: "KeyN" });
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });
});

describe("FEAT-text-tool AC-2: T 배치 모드 단축키", () => {
  it("T → 배치 모드 켜짐, Esc → 꺼짐", () => {
    render(<Mount />);
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(true);

    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
  });

  it("입력 포커스 중 T는 무시 (DOD)", () => {
    const { container } = render(
      <>
        <Mount />
        <input data-testid="typing" />
      </>,
    );
    (container.querySelector("input") as HTMLInputElement).focus();
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
  });

  it("마카를 든 동안 T는 무시", () => {
    useWorkspace.setState({ heldTool: { kind: "marker", color: "blue" } });
    render(<Mount />);
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
    useWorkspace.setState({ heldTool: null });
  });

  it("선택된 메모가 있으면 T를 제목 편집에 양보한다 (P1-2)", () => {
    const card: Card = { id: "A", kind: "text", x: 0, y: 0, width: 240, content: "" };
    useWorkspace.setState({ cards: [card], selectedIds: ["A"], editingId: null });
    render(<Mount />);
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
  });

  it("확대 모달이 열려 있으면 T는 무시 (P1-2)", () => {
    useWorkspace.setState({ expandedCardId: "A" });
    render(<Mount />);
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
  });

  it("선택이 textbox면 제목 대상이 아니라 T가 배치 모드를 켠다", () => {
    const card: Card = { id: "tb", kind: "textbox", x: 0, y: 0, width: 120, content: "" };
    useWorkspace.setState({ cards: [card], selectedIds: ["tb"], editingId: null });
    render(<Mount />);
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(true);
  });
});
