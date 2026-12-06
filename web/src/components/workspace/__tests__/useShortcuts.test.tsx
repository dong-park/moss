import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useShortcuts } from "@/components/workspace/useShortcuts";
import { useWorkspace, CAPTURE_TOOLS, type Card } from "@/state/workspace";
import { EMPTY_LINK_CONTENT } from "@/components/workspace/linkMemo";
import { TOOL_KEYS } from "@/components/workspace/dockTools";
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

  it("M 메모 뒤 Cmd+Shift+N 도 같은 도구로 만든다 (lastToolId)", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    render(<Mount />);

    fireEvent.keyDown(window, { key: "m", code: "KeyM" });
    await new Promise((r) => setTimeout(r, 5));
    const tool = CAPTURE_TOOLS[0];
    expect(useWorkspace.getState().lastToolId).toBe(tool);

    fireEvent.keyDown(window, { key: "N", code: "KeyN", metaKey: true, shiftKey: true });
    await new Promise((r) => setTimeout(r, 5));
    const cards = useWorkspace.getState().cards;
    expect(cards[cards.length - 1].kind).toBe(tool);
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

/** moss/110: 도크 도구는 수식키 없는 글자 키 하나다. ⌘1~7은 Chrome 맥이 탭 전환에 쓴다. */
describe("moss/110: 도크 도구 글자 키", () => {
  async function ready() {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const createBoard = vi.fn((() => Promise.resolve(null)) as never);
    useWorkspace.setState({ createSubcanvasAtViewportCenter: createBoard });
    render(<Mount />);
    return createBoard;
  }

  function press(init: KeyboardEventInit): KeyboardEvent {
    const evt = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(evt);
    return evt;
  }

  /** 만든 카드 하나를 돌려준다. 할 일·링크는 만들자마자 편집을 열어 다음 키를 위해 닫는다. */
  async function made(init: KeyboardEventInit) {
    const before = useWorkspace.getState().cards.length;
    const evt = press(init);
    await new Promise((r) => setTimeout(r, 5));
    const cards = useWorkspace.getState().cards;
    useWorkspace.setState({ editingId: null, selectedIds: [] });
    return { evt, added: cards.length - before, last: cards[cards.length - 1] };
  }

  it("배정표: 메모 M · 할 일 D · 링크 L · 사진 P · 텍스트 T · 메모판 F · 파일함 B", () => {
    expect(TOOL_KEYS).toEqual({
      text: "KeyM",
      todo: "KeyD",
      linkMemo: "KeyL",
      photo: "KeyP",
      textbox: "KeyT",
      frame: "KeyF",
      board: "KeyB",
    });
  });

  it("글자 키마다 그 도구 카드를 화면 가운데에 만든다", async () => {
    const createBoard = await ready();
    const cases: [string, string, string, string | undefined][] = [
      ["m", "KeyM", "text", ""],
      ["d", "KeyD", "text", "- [ ] "],
      ["l", "KeyL", "text", EMPTY_LINK_CONTENT],
      ["p", "KeyP", "photo", undefined],
      ["t", "KeyT", "textbox", undefined],
      ["f", "KeyF", "frame", undefined],
    ];
    for (const [key, code, kind, content] of cases) {
      const r = await made({ key, code });
      expect(r.evt.defaultPrevented, code).toBe(true);
      expect(r.added, code).toBe(1);
      expect(r.last.kind, code).toBe(kind);
      if (content !== undefined) expect(r.last.content ?? "", code).toBe(content);
    }
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
    const evt = press({ key: "b", code: "KeyB" });
    expect(evt.defaultPrevented).toBe(true);
    expect(createBoard).toHaveBeenCalledTimes(1);
  });

  it("Caps Lock·대문자 key 여도 같은 code 면 만든다", async () => {
    await ready();
    const r = await made({ key: "M", code: "KeyM" });
    expect(r.added).toBe(1);
  });

  it("한글 자판(key 가 자모·Process)이어도 자판 위치(event.code)로 만든다", async () => {
    const createBoard = await ready();
    const cases: [string, string, string][] = [
      ["ㅡ", "KeyM", "text"],
      ["ㅇ", "KeyD", "text"],
      ["ㅣ", "KeyL", "text"],
      ["ㅔ", "KeyP", "photo"],
      ["ㅅ", "KeyT", "textbox"],
      ["Process", "KeyF", "frame"],
    ];
    for (const [key, code, kind] of cases) {
      const r = await made({ key, code });
      expect(r.added, code).toBe(1);
      expect(r.last.kind, code).toBe(kind);
    }
    press({ key: "ㅠ", code: "KeyB" });
    expect(createBoard).toHaveBeenCalledTimes(1);
  });

  it("입력칸·contenteditable 에 포커스가 있으면 글자로 둔다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const { container } = render(
      <>
        <Mount />
        <input />
        <div contentEditable="true" suppressContentEditableWarning tabIndex={0}>메모</div>
      </>,
    );
    const before = useWorkspace.getState().cards.length;
    container.querySelector("input")!.focus();
    for (const code of Object.values(TOOL_KEYS)) {
      expect(press({ key: code.slice(3).toLowerCase(), code }).defaultPrevented, code).toBe(false);
    }
    (container.querySelector("[contenteditable]") as HTMLElement).focus();
    for (const code of Object.values(TOOL_KEYS)) {
      expect(press({ key: code.slice(3).toLowerCase(), code }).defaultPrevented, code).toBe(false);
    }
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("메모 편집 중(editingId)·확대 모달·마카를 든 동안은 만들지 않는다", async () => {
    await ready();
    const before = useWorkspace.getState().cards.length;
    useWorkspace.setState({ editingId: "somebody" });
    press({ key: "m", code: "KeyM" });
    useWorkspace.setState({ editingId: null, expandedCardId: "A" });
    press({ key: "m", code: "KeyM" });
    useWorkspace.setState({ expandedCardId: null, heldTool: { kind: "marker", color: "blue" } });
    press({ key: "m", code: "KeyM" });
    useWorkspace.setState({ heldTool: null });
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("한글 조합 중(isComposing)이면 만들지 않는다", async () => {
    await ready();
    const before = useWorkspace.getState().cards.length;
    press({ key: "Process", code: "KeyM", isComposing: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("고른 메모 한 장이 있으면 글자 키를 제목 편집에 양보한다", async () => {
    const card: Card = { id: "A", kind: "text", x: 0, y: 0, width: 240, content: "" };
    useWorkspace.setState({ cards: [card], selectedIds: ["A"], editingId: null });
    render(<Mount />);
    const evt = press({ key: "m", code: "KeyM" });
    expect(evt.defaultPrevented).toBe(false);
    expect(useWorkspace.getState().cards.length).toBe(1);
  });

  it("⌘·Ctrl·Alt·Shift 와 함께 누르면 만들지 않는다", async () => {
    await ready();
    const before = useWorkspace.getState().cards.length;
    for (const mods of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
      for (const code of Object.values(TOOL_KEYS)) {
        const evt = press({ key: code.slice(3).toLowerCase(), code, ...mods });
        // ⌘B·⌘F 등 다른 단축키는 그 훅 몫이다. 이 훅은 손대지 않는다.
        expect(evt.defaultPrevented, `${code} ${JSON.stringify(mods)}`).toBe(false);
      }
    }
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("누르고 있어 반복되는 키(repeat)는 카드를 더 만들지 않는다", async () => {
    await ready();
    const before = useWorkspace.getState().cards.length;
    press({ key: "m", code: "KeyM", repeat: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
  });

  it("⌘1~7·Ctrl+1~7 은 가로채지 않고 브라우저에 돌려준다", async () => {
    const createBoard = await ready();
    const before = useWorkspace.getState().cards.length;
    for (let i = 1; i <= 9; i++) {
      for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
        const evt = press({ key: String(i), code: `Digit${i}`, ...mod });
        expect(evt.defaultPrevented, `${i}`).toBe(false);
      }
    }
    await new Promise((r) => setTimeout(r, 5));
    expect(useWorkspace.getState().cards.length).toBe(before);
    expect(createBoard).not.toHaveBeenCalled();
  });

  it("Esc 는 남아 있는 텍스트 배치 모드를 끈다", () => {
    useWorkspace.setState({ textPlacementArmed: true });
    render(<Mount />);
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(useWorkspace.getState().textPlacementArmed).toBe(false);
  });
});
