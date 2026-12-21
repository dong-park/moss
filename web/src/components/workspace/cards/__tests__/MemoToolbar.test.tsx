import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID, useWorkspace, type Card } from "@/state/workspace";
import { useShare } from "@/state/share/store";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { MemoStyleToolbarLayer } from "@/components/workspace/cards/text/MemoStyleToolbar";
import { renderCard } from "./setupCard";
import { memoFace } from "@/state/memoFace";
import { serializeBlock } from "@/state/blocks";
import { EMPTY_LINK_CONTENT } from "@/state/linkContent";
import { INDEX_CONTENT } from "@/state/indexContent";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: () => null,
  ExpandedMarkdownEditor: () => null,
}));

const memo = (over: Partial<Card> = {}): Card =>
  ({ id: "m1", kind: "text", x: 100, y: 200, width: 240, height: 240, content: "본문", title: "회의", ...over }) as Card;

function Layer({ id }: { id: string }) {
  const card = useWorkspace((s) => s.cards.find((c) => c.id === id));
  return card ? <MemoStyleToolbarLayer card={card} /> : null;
}

function show(cards: Card[], selectedIds: string[], editingId: string | null = null) {
  useWorkspace.setState({ cards, selectedIds, editingId, currentBoardId: SYSTEM_BOARD_ID });
  return render(
    <I18nProvider locale="ko">
      {cards.map((c) => (
        <Layer key={c.id} id={c.id} />
      ))}
    </I18nProvider>,
  );
}

const toolbar = () => document.querySelector<HTMLElement>("[data-memo-toolbar]");

afterEach(() => {
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null, currentBoardId: SYSTEM_BOARD_ID });
  useShare.setState({ byBoard: {} });
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
});

describe("moss/250 메모 막대 — 뜨는 때", () => {
  it("메모 한 장을 고르면 정렬 3·크기 4·색 5 순서로 버튼 12개가 뜬다", () => {
    show([memo()], ["m1"]);
    const bar = toolbar();
    expect(bar).not.toBeNull();
    const buttons = Array.from(bar!.querySelectorAll("button"));
    expect(buttons).toHaveLength(12);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "제목 왼쪽 위", "제목 한가운데", "제목 오른쪽 위",
      "제목 작게", "제목 보통", "제목 크게", "제목 아주 크게",
      "기본", "파랑", "연두", "보라", "분홍",
    ]);
    // 기본값: 왼쪽 위·M·기본 색이 눌려 있다.
    expect(screen.getByLabelText("제목 왼쪽 위").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("제목 보통").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("기본").getAttribute("aria-pressed")).toBe("true");
  });

  it("막대는 카드의 가로 가운데에 맞춰 카드 위에 뜬다", () => {
    show([memo()], ["m1"]);
    const bar = toolbar()!;
    expect(bar.style.left).toBe("220px"); // x 100 + 폭 240 / 2
    expect(bar.style.transform).toBe("translate(-50%, -100%)");
    expect(parseFloat(bar.style.top)).toBeLessThan(200);
  });

  it("두 장을 고르면 막대가 없다", () => {
    show([memo(), memo({ id: "m2", x: 400 })], ["m1", "m2"]);
    expect(toolbar()).toBeNull();
  });

  it("제목을 고치는 중이면 막대가 없다", () => {
    show([memo()], ["m1"], "m1");
    expect(toolbar()).toBeNull();
  });

  it("고르지 않으면 막대가 없다", () => {
    show([memo()], []);
    expect(toolbar()).toBeNull();
  });

  it("링크·체크리스트·색인 앞면 메모와 글상자에는 막대가 없다", () => {
    const link = serializeBlock({ type: "link", url: "https://example.com", title: "예시" })!;
    show([memo({ content: link })], ["m1"]);
    expect(memoFace(link).t).toBe("link");
    expect(toolbar()).toBeNull();
    act(() => useWorkspace.setState({ cards: [memo({ content: EMPTY_LINK_CONTENT })] }));
    expect(toolbar()).toBeNull();
    act(() => useWorkspace.setState({ cards: [memo({ content: INDEX_CONTENT })] }));
    expect(toolbar()).toBeNull();
    act(() => useWorkspace.setState({ cards: [memo({ content: "- [ ] 할 일" })] }));
    expect(toolbar()).toBeNull();
    act(() => useWorkspace.setState({ cards: [memo({ kind: "textbox" })] }));
    expect(toolbar()).toBeNull();
  });

  it("읽기 전용으로 공유받은 캔버스에서는 막대가 없다", () => {
    useShare.setState({ byBoard: { [SYSTEM_BOARD_ID]: { status: "shared", inviteToken: null, role: "viewer" } } as never });
    show([memo()], ["m1"]);
    expect(toolbar()).toBeNull();
  });

  it("폰 폭(390px)에서는 막대가 없다", () => {
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    show([memo()], ["m1"]);
    expect(toolbar()).toBeNull();
  });
});

describe("moss/250 메모 막대 — 누르면", () => {
  it("정렬·크기 버튼은 카드 칸에, 색 점은 메모 색에 쓴다", () => {
    show([memo()], ["m1"]);
    fireEvent.click(screen.getByLabelText("제목 한가운데"));
    fireEvent.click(screen.getByLabelText("제목 크게"));
    fireEvent.click(screen.getByLabelText("파랑"));
    const card = useWorkspace.getState().cards[0];
    expect(card.titleAlign).toBe("center");
    expect(card.titleSize).toBe("l");
    expect(card.color).toBe("blue");
    expect(screen.getByLabelText("제목 한가운데").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("파랑").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByLabelText("기본"));
    expect(useWorkspace.getState().cards[0].color).toBeUndefined();
  });

  it("막대를 누르는 것은 캔버스로 번지지 않는다", () => {
    show([memo()], ["m1"]);
    const outer = vi.fn();
    document.addEventListener("mousedown", outer);
    fireEvent.mouseDown(screen.getByLabelText("제목 크게"));
    document.removeEventListener("mousedown", outer);
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("moss/250 앞면 제목 자리·크기", () => {
  const front = (card: Partial<Card>) => {
    const { container } = renderCard("text", { content: "본문", editing: false, card: { title: "회의", ...card } });
    return {
      wrap: container.querySelector<HTMLElement>("[data-memo-front-title]")!,
      title: screen.getByText("회의") as HTMLElement,
    };
  };

  it("한가운데는 가로·세로 가운데, 줄도 가운데 맞춤이다", () => {
    const { wrap, title } = front({ titleAlign: "center" });
    expect(wrap.className).toContain("items-center");
    expect(wrap.className).toContain("justify-center");
    expect(title.style.textAlign).toBe("center");
  });

  it("오른쪽 위는 오른쪽 위로 가고 줄이 오른쪽 맞춤이다", () => {
    const { wrap, title } = front({ titleAlign: "topRight" });
    expect(wrap.className).toContain("items-start");
    expect(wrap.className).toContain("justify-end");
    expect(title.style.textAlign).toBe("right");
  });

  it("왼쪽 위를 고르면 값이 없을 때와 같다", () => {
    const { wrap, title } = front({ titleAlign: "topLeft" });
    expect(wrap.className).toContain("items-start");
    expect(wrap.className).toContain("justify-start");
    expect(title.style.textAlign).toBe("left");
  });

  it("크기 단계는 카드 폭 기준 최대 크기에 배율을 곱한다 — M 은 지금 식 그대로", () => {
    expect(front({}).title.style.fontSize).toContain("clamp(18px, 22cqw, 140px)");
  });

  it.each([
    ["s", "clamp(12.6px, 15.4cqw, 98px)"],
    ["m", "clamp(18px, 22cqw, 140px)"],
    ["l", "clamp(23.4px, 28.6cqw, 182px)"],
    ["xl", "clamp(28.8px, 35.2cqw, 224px)"],
  ] as const)("%s 단계 글자 크기 식", (size, css) => {
    expect(front({ titleSize: size }).title.style.fontSize).toContain(css);
  });

  it("제목을 고치는 입력 칸도 고른 정렬과 크기로 보인다", () => {
    renderCard("text", { content: "", editing: true, card: { title: "회의", titleAlign: "topRight", titleSize: "xl" } });
    const input = screen.getByLabelText("메모 제목") as HTMLTextAreaElement;
    expect(input.style.textAlign).toBe("right");
    expect(input.style.fontSize).toContain("35.2cqw");
  });
});

describe("moss/250 새로고침해도 그대로다", () => {
  let originalStorage: PropertyDescriptor | undefined;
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
    await new Promise((r) => setTimeout(r, 20));
    await flushAll().catch(() => undefined);
    await resetDB();
    useStorage.setState({ initialized: false, settings: null, quota: null });
    if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
  });

  it("정렬·크기·색을 바꾸고 다시 불러와도 남는다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const id = useWorkspace.getState().addCardAt("text", 0, 0);
    useWorkspace.getState().setContent(id, "본문");
    useWorkspace.getState().setMemoTitleStyle(id, { titleAlign: "center", titleSize: "xl" });
    useWorkspace.getState().setMemoColor([id], "pink");
    await flushAll();
    await new Promise((r) => setTimeout(r, 20));

    useStorage.setState({ initialized: false, settings: null, quota: null });
    useWorkspace.setState({ cards: [], selectedIds: [], editingId: null });
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();

    const restored = useWorkspace.getState().cards.find((c) => c.id === id);
    expect(restored?.titleAlign).toBe("center");
    expect(restored?.titleSize).toBe("xl");
    expect(restored?.color).toBe("pink");
  });

  it("메모가 아닌 카드에는 쓰지 않는다", () => {
    useWorkspace.setState({ cards: [memo({ kind: "textbox" })] });
    useWorkspace.getState().setMemoTitleStyle("m1", { titleAlign: "center" });
    expect(useWorkspace.getState().cards[0].titleAlign).toBeUndefined();
  });
});
