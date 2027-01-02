import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import type { Board } from "@/state/db/schema";
import { DraggableCard } from "@/components/workspace/DraggableCard";
import { point } from "./penFingerKit";

/**
 * 카드 우클릭 메뉴와 드롭. finder-folders N9 전에는 함(서브캔버스) 밖으로 내보내기를 여기서 봤다.
 *
 * Milkdown(ProseMirror)은 jsdom에서 불안정하므로 MarkdownEditor를 textarea stub으로
 * 모킹한다(dragLift/MemoExpand 테스트와 동일 전략).
 */
vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (md: string) => void;
  }) => (
    <textarea
      data-testid="inline-editor"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
  ExpandedMarkdownEditor: (props: { value: string }) => (
    <div data-testid="expanded-editor-wrap">{props.value}</div>
  ),
}));

function wrap(ui: ReactNode) {
  return render(<I18nProvider locale="ko">{ui}</I18nProvider>);
}

function textCard(over: Partial<Card> = {}): Card {
  return { id: "c1", kind: "text", x: 0, y: 0, width: 200, content: "안녕", ...over };
}

function seedBoard(cards: Card[] = []) {
  useWorkspace.setState({
    boards: [{ id: "P", name: "부모보드" }, { id: "C", name: "자식보드" }] as Board[],
    currentBoardId: "C",
    cards,
    selectedIds: [],
    editingId: null,
    heldTool: null,
    draggingId: null,
    draggingMulti: false,
    viewport: { x: 0, y: 0, scale: 1 },
  });
}

beforeEach(() => {
  // jsdom엔 elementsFromPoint가 없다 — 드래그의 crumb/funnel 탐지가 매 onMove마다
  // 호출하므로 기본 빈 배열 stub. 각 테스트에서 필요 시 덮어쓴다.
  (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint =
    () => [];
  // Radix ContextMenu(Popper) 의존 — jsdom에 없을 수 있는 API들 방어 stub.
  if (!window.ResizeObserver) {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!HTMLElement.prototype.hasPointerCapture) {
    HTMLElement.prototype.hasPointerCapture = () => false;
    HTMLElement.prototype.setPointerCapture = () => {};
    HTMLElement.prototype.releasePointerCapture = () => {};
  }
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = () => {};
  }
});

describe("finder-folders N9: 카드는 캔버스 위 다른 카드로 옮겨지지 않는다", () => {
  it("다른 카드 위에서 놓아도 지금 캔버스에 남고 자리만 바뀐다", () => {
    const card = textCard();
    const other = textCard({ id: "c2", x: 300 });
    seedBoard([card, other]);
    const { container } = wrap(
      <>
        <DraggableCard card={card} />
        <DraggableCard card={other} />
      </>,
    );
    const otherEl = container.querySelector('[data-card-id="c2"]') as HTMLElement;
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint =
      () => [otherEl];

    const el = container.querySelector('[data-card-id="c1"]') as HTMLElement;
    fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientX: 300, clientY: 0 });
    fireEvent.mouseUp(window, { clientX: 300, clientY: 0 });

    const moved = useWorkspace.getState().cards.find((c) => c.id === "c1");
    expect(moved).toBeTruthy();
    expect(moved?.x).toBe(300);
    expect(useWorkspace.getState().currentBoardId).toBe("C");
  });

  it("메모 우클릭 메뉴에 위 캔버스로 내보내기 항목이 없다", async () => {
    const card = textCard();
    seedBoard([card]);
    const { container } = wrap(<DraggableCard card={card} />);
    fireEvent.contextMenu(container.querySelector('[data-card-id="c1"]') as HTMLElement);

    // 메뉴는 뜬다(메모 색 고르기) — 내보내기 항목만 없다.
    expect((await screen.findAllByRole("menuitem")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/내보내기/)).toBeNull();
  });
});

describe("사진 우클릭 → 캡션 달기", () => {
  it("메뉴가 닫힌 뒤에도 포커스가 캡션 입력칸에 있다", async () => {
    useWorkspace.setState({
      boards: [{ id: "P", name: "부모보드" }] as Board[],
      currentBoardId: "P",
      editingId: null,
      heldTool: null,
    });
    const card: Card = {
      id: "p1", kind: "photo", x: 0, y: 0, width: 240, height: 180, content: "",
      attachmentRef: "opfs:x.png", mediaType: "image/png",
    };
    const { container } = wrap(<DraggableCard card={card} />);

    fireEvent.contextMenu(container.querySelector("[data-card-id='p1']")!);
    fireEvent.click(await screen.findByText("캡션 달기"));

    const input = await screen.findByPlaceholderText("캡션 한 줄");
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(input);
  });
});

describe("펜이 닿은 것으로는 길게 눌러 메뉴를 열지 않는다", () => {
  const kinds: Array<[string, Partial<Card>]> = [
    ["영역", { kind: "frame", width: 320, height: 220, content: "새 영역" }],
    ["사진", { kind: "photo", width: 240, height: 180, content: "", attachmentRef: "opfs:x.png", mediaType: "image/png" }],
    ["메모", {}],
  ];
  const mount = (over: Partial<Card>) => {
    const card = textCard(over);
    seedBoard([card]);
    const { container } = wrap(<DraggableCard card={card} />);
    vi.useFakeTimers();
    return container.querySelector('[data-card-id="c1"]') as HTMLElement;
  };
  // 펜 입력은 벽 레이어가 캡처해 카드에는 뗌이 오지 않는다 — 누름만 보내고 기다린다.
  const wait = () => act(() => { vi.advanceTimersByTime(900); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(kinds)("%s: 펜을 대고 기다려도 메뉴가 없다", (name, over) => {
    const el = mount(over);
    const down = point("pen", el, "down", 1, 10, 10);
    wait();
    expect(screen.queryByRole("menu")).toBeNull();
    // 진짜로 막으면 브라우저가 mousedown을 보내지 않아 펜으로 고르고 끌 수 없게 된다.
    // 메모와 사진의 누름은 카드에 쓰는 획 레이어가 이미 막는다(#118).
    if (name === "영역") expect(down.defaultPrevented).toBe(false);
  });

  it.each(kinds)("%s: 손가락으로 길게 누르면 지금처럼 메뉴가 열린다", (_name, over) => {
    const el = mount(over);
    point("touch", el, "down", 1, 10, 10);
    wait();
    expect(screen.queryByRole("menu")).not.toBeNull();
  });
});
