import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { encodeFrameContent } from "@/state/frameContent";
import { DraggableCard } from "@/components/workspace/DraggableCard";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: () => <div data-testid="inline-editor" />,
  ExpandedMarkdownEditor: () => <div />,
}));

const frame: Card = {
  id: "f1",
  kind: "frame",
  x: 0,
  y: 0,
  width: 320,
  height: 220,
  content: encodeFrameContent({ name: "판" }),
};

function cardClass() {
  const { container } = render(
    <I18nProvider locale="ko">
      <DraggableCard card={frame} />
    </I18nProvider>,
  );
  return (container.querySelector('[data-card-id="f1"]') as HTMLElement).className;
}

beforeEach(() => {
  useWorkspace.setState({
    cards: [frame],
    selectedIds: [],
    editingId: null,
    heldTool: null,
    simpleMode: false,
  });
});

describe("DraggableCard · 메모판 바탕 커서", () => {
  it("고르지 않은 판의 바탕은 기본 화살표다 — 끌면 고르기 상자가 된다", () => {
    const cls = cardClass();
    expect(cls).toContain("cursor-default");
    expect(cls).not.toMatch(/(^| )cursor-grab( |$)/);
    expect(cls).toContain("[&_[data-frame-label]]:cursor-grab");
  });

  it("고른 판은 바탕을 끌어 옮기므로 손 모양이다", () => {
    useWorkspace.setState({ selectedIds: ["f1"] });
    expect(cardClass()).toMatch(/(^| )cursor-grab( |$)/);
  });
});
