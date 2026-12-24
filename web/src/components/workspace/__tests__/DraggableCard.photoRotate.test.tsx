import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { DraggableCard } from "@/components/workspace/DraggableCard";
import { resizeFromHandle } from "@/components/workspace/cardSizing";
import * as undo from "@/state/ydoc/undo";

const photo = (over: Partial<Card> = {}): Card => ({
  id: "p1", kind: "photo", x: 0, y: 0, width: 240, height: 160, content: "바다",
  attachmentRef: "ref", mediaType: "image/png", ...over,
});

function renderSelected(card: Card) {
  useWorkspace.setState({
    cards: [card], selectedIds: [card.id], editingId: null, penMode: false, heldTool: null,
    viewport: { x: 0, y: 0, scale: 1 },
  });
  return render(<I18nProvider locale="ko"><DraggableCard card={card} /></I18nProvider>);
}

const handle = (c: HTMLElement) => c.querySelector("[data-sticker-rotate-handle]");

beforeEach(() => useWorkspace.setState({ cards: [], selectedIds: [] }));

describe("사진 카드 돌리기", () => {
  it("사진이 든 카드를 하나 고르면 손잡이가 뜨고 이름은 사진에 맞다", () => {
    const { container } = renderSelected(photo());
    expect(handle(container)?.getAttribute("aria-label")).toBe("사진 돌리기");
  });

  it("빈 사진 카드에는 손잡이가 없다", () => {
    const { container } = renderSelected(photo({ attachmentRef: undefined }));
    expect(handle(container)).toBeNull();
  });

  it("사진은 아무 각도나 되고 (−180, 180]으로 접힌다. 메모는 ±10° 그대로", () => {
    useWorkspace.setState({ cards: [photo(), { id: "m", kind: "text", x: 0, y: 0, width: 200, content: "" }] });
    const rot = (id: string) => useWorkspace.getState().cards.find((c) => c.id === id)!.rotation;
    useWorkspace.getState().setCardRotation("p1", 200);
    useWorkspace.getState().setCardRotation("m", 200);
    expect(rot("p1")).toBe(-160);
    expect(rot("m")).toBe(10);
  });

  it("크게 돌린 사진은 스티커처럼 모서리 넷만 있고, 크기 조절은 비율과 사진 한계를 지킨다", () => {
    const card = photo({ rotation: 90 });
    const { container } = renderSelected(card);
    const dirs = [...container.querySelectorAll("[data-resize-handle]")].map((e) => e.getAttribute("data-resize-handle"));
    expect(dirs.sort()).toEqual(["ne", "nw", "se", "sw"]);
    // 대각선으로 끌면 폭이 그만큼 는다 — 스티커 상한 480에 묶이지 않는다.
    const next = resizeFromHandle(card, 160, "se", 480, 320);
    expect(next.width).toBeCloseTo(720);
    expect(next.height).toBeCloseTo(480);
  });

  it("살짝 기운 사진(±10° 안)은 손잡이 8개 그대로다", () => {
    const { container } = renderSelected(photo({ rotation: 2 }));
    expect(container.querySelectorAll("[data-resize-handle]")).toHaveLength(8);
  });
});

describe("사진 돌리기 저장", () => {
  it("손잡이 한 번 끌기는 되돌리기 1단계다", () => {
    useWorkspace.setState({ cards: [], selectedIds: [] });
    const card = photo();
    const { container } = renderSelected(card);
    const el = container.querySelector(`[data-card-id="p1"]`) as HTMLElement;
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 160 }) as DOMRect;
    const begin = vi.spyOn(undo, "beginUndoGroup");
    const end = vi.spyOn(undo, "endUndoGroup");
    const at = (type: string, x: number, y: number) =>
      new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    fireEvent(handle(container)!, at("pointerdown", 120, -22));
    fireEvent(window, at("pointermove", 300, 80));
    fireEvent(window, at("pointermove", 120, 300));
    fireEvent(window, at("pointerup", 120, 300));
    expect(useWorkspace.getState().cards[0].rotation).toBe(180);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
  });
});
