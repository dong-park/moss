import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { useShare } from "@/state/share/store";
import { DraggableCard } from "@/components/workspace/DraggableCard";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: () => <div />,
  ExpandedMarkdownEditor: () => <div />,
}));

const reorderCards = vi.fn();
const removeSelected = vi.fn();

const make = (id: string, kind: Card["kind"]): Card => ({ id, kind, x: 0, y: 0, width: 200, height: 200, content: "" });

beforeEach(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  reorderCards.mockReset();
  removeSelected.mockReset();
  useShare.setState({ byBoard: {} });
  useWorkspace.setState({
    currentBoardId: "B",
    selectedIds: [],
    selectedWallStrokeIds: [],
    editingId: null,
    heldTool: null,
    reorderCards,
    removeSelected,
  });
});

function open(card: Card, cards: Card[] = [card]) {
  useWorkspace.setState({ cards });
  const { container } = render(
    <I18nProvider locale="ko">
      <DraggableCard card={card} />
    </I18nProvider>,
  );
  fireEvent.contextMenu(container.querySelector(`[data-card-id="${card.id}"]`)!);
}

describe("카드 우클릭 — 맨 앞·맨 뒤·삭제", () => {
  it.each(["text", "textbox", "sticker", "photo", "frame"] as const)("%s 카드에 세 항목이 뜨고 삭제에 ⌫ 가 보인다", async (kind) => {
    open(make("c1", kind));
    expect(await screen.findByText("맨 앞으로")).toBeTruthy();
    expect(screen.getByText("맨 뒤로")).toBeTruthy();
    expect(screen.getByText("삭제").closest('[role="menuitem"]')!.textContent).toContain("⌫");
  });

  it("고른 카드 안에서 우클릭하면 고른 전부에 적용한다", async () => {
    const a = make("a", "text"), b = make("b", "text");
    useWorkspace.setState({ selectedIds: ["a", "b"] });
    open(a, [a, b]);
    fireEvent.click(await screen.findByText("맨 앞으로"));
    expect(reorderCards).toHaveBeenCalledWith(["a", "b"], "front");
  });

  it("고르지 않은 카드는 그 카드만", async () => {
    const a = make("a", "text"), b = make("b", "text");
    useWorkspace.setState({ selectedIds: ["b"] });
    open(a, [a, b]);
    fireEvent.click(await screen.findByText("삭제"));
    expect(removeSelected).toHaveBeenCalledWith(["a"]);
  });

  it("보기 전용이면 세 항목이 없다", async () => {
    useShare.setState({ byBoard: { B: { status: "revoked" } as never } });
    open(make("a", "text"));
    await screen.findAllByRole("menuitem");
    expect(screen.queryByText("맨 앞으로")).toBeNull();
    expect(screen.queryByText("삭제")).toBeNull();
  });
});

describe("붙은 스티커의 층", () => {
  const z = (cards: Card[], id: string) => {
    useWorkspace.setState({ cards });
    const { container, unmount } = render(
      <I18nProvider locale="ko">
        <DraggableCard card={cards.find((c) => c.id === id)!} />
      </I18nProvider>,
    );
    const value = (container.querySelector(`[data-card-id="${id}"]`) as HTMLElement).style.zIndex;
    unmount();
    return value;
  };

  it("붙은 카드가 맨 위면 지금처럼 11, 더 앞의 카드가 있으면 10(그리는 순서가 정한다)", () => {
    const holder = make("a", "text");
    const sticker: Card = { ...make("s", "sticker"), stickerOn: "a" };
    expect(z([holder, sticker], "s")).toBe("11");
    expect(z([holder, sticker, { ...make("b", "text"), z: 1 }], "s")).toBe("10");
  });
});
