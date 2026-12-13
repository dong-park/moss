import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { ConnectionHandles, ConnectionHandlesLayer, PHOTO_CAPTION_HEIGHT } from "../ConnectionHandles";
import { DOT_CENTER, dotHitBox } from "../../handleGeometry";

const memo = (id: string, x: number): Card =>
  ({ id, kind: "text", x, y: 100, width: 200, height: 120, content: "" }) as unknown as Card;

const original = useWorkspace.getState().connectCards;
afterEach(() => {
  vi.useRealTimers();
  useWorkspace.setState({ cards: [], connectionDraft: null, hoveredCardId: null, connectCards: original });
  delete (document as unknown as { elementsFromPoint?: unknown }).elementsFromPoint;
});

const wrap = (ui: React.ReactNode) => render(<I18nProvider locale="ko">{ui}</I18nProvider>);

describe("연결점은 변 바깥의 동그라미", () => {
  it("변마다 동그라미 하나, 삼각형은 없다", () => {
    const { container } = wrap(<ConnectionHandles card={memo("a", 100)} />);
    const handles = container.querySelectorAll<HTMLElement>("[data-connection-handle]");
    expect(handles).toHaveLength(4);
    for (const h of handles) {
      const dot = h.querySelector<HTMLElement>("[data-connection-dot]")!;
      expect(dot.className).toContain("rounded-full");
      expect(dot.className).toContain("border-accent-blue");
      expect(h.querySelector("polygon")).toBeNull();
      expect(h.style.cursor).toBe("crosshair");
    }
  });

  it("고르지 않은 카드: 잡는 칸이 카드 변에 붙어 카드와 연결점 사이에 빈틈이 없다", () => {
    const a = memo("a", 100);
    const { container } = wrap(<ConnectionHandles card={a} />);
    const box = (side: string) => {
      const el = container.querySelector<HTMLElement>(`[data-connection-handle="${side}"]`)!;
      return { left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), height: parseFloat(el.style.height) };
    };
    expect(box("top").top + box("top").height).toBe(a.y);
    expect(box("bottom").top).toBe(a.y + 120);
    expect(box("left").left + box("left").width).toBe(a.x);
    expect(box("right").left).toBe(a.x + 200);
    for (const side of ["top", "right", "bottom", "left"] as const) {
      expect(box(side)).toEqual(((b) => ({ ...b, left: a.x + b.left, top: a.y + b.top }))(dotHitBox(side, 200, 120)));
    }
  });

  it("하나만 고른 카드: 잡는 칸이 크기 조절 칸 바깥에서 시작하고 동그라미 자리는 그대로다", () => {
    const a = memo("a", 100);
    const dotCenter = () => {
      const { container, unmount } = wrap(<ConnectionHandles card={a} />);
      const el = container.querySelector<HTMLElement>('[data-connection-handle="right"]')!;
      const dot = el.querySelector<HTMLElement>("[data-connection-dot]")!;
      const r = { boxLeft: parseFloat(el.style.left), center: parseFloat(el.style.left) + parseFloat(dot.style.left) + 6 };
      unmount();
      return r;
    };
    const free = dotCenter();
    useWorkspace.setState({ selectedIds: ["a"], editingId: null });
    const picked = dotCenter();
    useWorkspace.setState({ selectedIds: [] });
    expect(picked.boxLeft).toBe(a.x + dotHitBox("right", 200, 120, true).left);
    expect(picked.boxLeft).toBeGreaterThan(free.boxLeft);
    expect(free.center).toBe(a.x + 200 + DOT_CENTER);
    expect(picked.center).toBe(free.center);
  });

  it("연결점을 끌어 다른 카드에 놓으면 연결선이 생긴다", () => {
    const a = memo("a", 100);
    const b = memo("b", 500);
    const connectCards = vi.fn();
    useWorkspace.setState({ cards: [a, b], connectCards });
    const target = document.createElement("div");
    target.dataset.cardId = "b";
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [target];
    const { container } = wrap(<ConnectionHandles card={a} />);
    const right = container.querySelector<HTMLElement>('[data-connection-handle="right"]')!;
    fireEvent.mouseDown(right, { button: 0, clientX: 320, clientY: 160 });
    expect(useWorkspace.getState().connectionDraft?.sourceSide).toBe("right");
    fireEvent.mouseMove(window, { clientX: 450, clientY: 160 });
    fireEvent.mouseMove(window, { clientX: 510, clientY: 160 });
    fireEvent.mouseUp(window, { clientX: 510, clientY: 160 });
    expect(connectCards).toHaveBeenCalledWith("a", "right", "b", expect.any(String));
  });
});

describe("카드에서 연결점으로 건너가는 동안 연결점이 남는다", () => {
  it("카드에서 마우스가 나가도 잠깐 남고, 연결점에 오르면 유지된다", () => {
    vi.useFakeTimers();
    useWorkspace.setState({ cards: [memo("a", 100)], hoveredCardId: "a" });
    const { container } = wrap(<ConnectionHandlesLayer cards={useWorkspace.getState().cards} />);
    expect(container.querySelectorAll("[data-connection-handle]")).toHaveLength(4);
    act(() => useWorkspace.getState().setHoveredCard(null));
    expect(container.querySelectorAll("[data-connection-handle]")).toHaveLength(4);
    fireEvent.mouseEnter(container.querySelector('[data-connection-handle="top"]')!);
    act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelectorAll("[data-connection-handle]")).toHaveLength(4);
    act(() => useWorkspace.getState().setHoveredCard(null));
    act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelectorAll("[data-connection-handle]")).toHaveLength(0);
  });
});

describe("spec 020 · 사진·메모·텍스트 같은 규칙", () => {
  it.each(["text", "textbox", "photo"])("%s 카드에 올리면 연결점 4개", (kind) => {
    const c = { ...memo("k", 100), kind } as Card;
    useWorkspace.setState({ cards: [c], hoveredCardId: "k" });
    const { container } = wrap(<ConnectionHandlesLayer cards={[c]} />);
    expect(container.querySelectorAll("[data-connection-dot]")).toHaveLength(4);
  });
});

describe("spec 020 · 캡션 단 사진", () => {
  it("아래 연결점은 캡션 여백 밑에 놓인다", () => {
    const base = { ...memo("p", 100), kind: "photo", attachmentRef: "r" } as Card;
    const top = (c: Card) => {
      const { container, unmount } = wrap(<ConnectionHandles card={c} />);
      const v = parseFloat(container.querySelector<HTMLElement>('[data-connection-handle="bottom"]')!.style.top);
      unmount();
      return v;
    };
    expect(top({ ...base, content: "제주 바다" }) - top({ ...base, content: "" })).toBe(PHOTO_CAPTION_HEIGHT);
  });
});
