import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { ConnectionHandles, ConnectionHandlesLayer, PHOTO_CAPTION_HEIGHT } from "../ConnectionHandles";
import { DOT_INSET, dotHitBox } from "../../handleGeometry";

const memo = (id: string, x: number): Card =>
  ({ id, kind: "text", x, y: 100, width: 200, height: 120, content: "" }) as unknown as Card;

const original = useWorkspace.getState().connectCards;
afterEach(() => {
  vi.useRealTimers();
  useWorkspace.setState({ cards: [], connectionDraft: null, hoveredCardId: null, connectCards: original });
  delete (document as unknown as { elementsFromPoint?: unknown }).elementsFromPoint;
});

const wrap = (ui: React.ReactNode) => render(<I18nProvider locale="ko">{ui}</I18nProvider>);

describe("연결점은 변 안쪽의 동그라미", () => {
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

  it("잡는 칸과 동그라미 중심이 변 가운데에서 카드 안쪽 DOT_INSET 자리에 있다", () => {
    const a = memo("a", 100);
    const { container } = wrap(<ConnectionHandles card={a} />);
    const center = (side: string) => {
      const el = container.querySelector<HTMLElement>(`[data-connection-handle="${side}"]`)!;
      const dot = el.querySelector<HTMLElement>("[data-connection-dot]")!;
      return { x: parseFloat(el.style.left) + parseFloat(dot.style.left) + 6, y: parseFloat(el.style.top) + parseFloat(dot.style.top) + 6 };
    };
    expect(center("top")).toEqual({ x: a.x + 100, y: a.y + DOT_INSET });
    expect(center("bottom")).toEqual({ x: a.x + 100, y: a.y + 120 - DOT_INSET });
    expect(center("left")).toEqual({ x: a.x + DOT_INSET, y: a.y + 60 });
    expect(center("right")).toEqual({ x: a.x + 200 - DOT_INSET, y: a.y + 60 });
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const el = container.querySelector<HTMLElement>(`[data-connection-handle="${side}"]`)!;
      const b = dotHitBox(side, 200, 120);
      expect({ left: parseFloat(el.style.left), top: parseFloat(el.style.top) }).toEqual({ left: a.x + b.left, top: a.y + b.top });
    }
  });

  it("카드를 골라도 동그라미 자리는 그대로다", () => {
    const a = memo("a", 100);
    const left = () => {
      const { container, unmount } = wrap(<ConnectionHandles card={a} />);
      const v = parseFloat(container.querySelector<HTMLElement>('[data-connection-handle="right"]')!.style.left);
      unmount();
      return v;
    };
    const free = left();
    useWorkspace.setState({ selectedIds: ["a"], editingId: null });
    const picked = left();
    useWorkspace.setState({ selectedIds: [] });
    expect(picked).toBe(free);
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

describe("커서 가까이의 연결점 하나만 보인다", () => {
  it("멀면 하나도 안 보이고, 가까이 가면 가장 가까운 하나만 보인다", () => {
    const { container } = wrap(<ConnectionHandles card={memo("a", 100)} />);
    const centers = { top: [200, 110], right: [290, 160], bottom: [200, 210], left: [110, 160] } as const;
    for (const [side, [x, y]] of Object.entries(centers)) {
      const el = container.querySelector<HTMLElement>(`[data-connection-handle="${side}"]`)!;
      el.getBoundingClientRect = () => ({ left: x - 10, top: y - 10, width: 20, height: 20 }) as DOMRect;
    }
    const visible = () => Array.from(container.querySelectorAll<HTMLElement>("[data-dot-visible]"), (el) => el.dataset.connectionHandle);
    expect(visible()).toEqual([]);
    act(() => { fireEvent.mouseMove(window, { clientX: 280, clientY: 150 }); });
    expect(visible()).toEqual(["right"]);
    act(() => { fireEvent.mouseMove(window, { clientX: 200, clientY: 160 }); });
    expect(visible()).toEqual([]);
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

describe("할 일 카드는 체크 상자를 가리지 않는다", () => {
  const todo = (items: number): Card =>
    ({ ...memo("t", 100), content: Array.from({ length: items }, (_, i) => `- [ ] ${i}`).join("\n") }) as Card;

  it.each([1, 2, 3, 4, 5, 6])("항목 %i개: 왼쪽 연결점 칸이 카드 밖에 있고 나머지 셋은 그대로다", (n) => {
    const c = todo(n);
    const { container } = wrap(<ConnectionHandles card={c} />);
    const style = (side: string) => container.querySelector<HTMLElement>(`[data-connection-handle="${side}"]`)!.style;
    expect(parseFloat(style("left").left) + parseFloat(style("left").width)).toBeLessThanOrEqual(c.x);
    for (const side of ["top", "right", "bottom"] as const) {
      expect(parseFloat(style(side).left)).toBe(c.x + dotHitBox(side, 200, 120).left);
    }
  });

  it("카드 밖으로 낸 왼쪽 연결점에서도 연결선을 뽑는다", () => {
    const a = todo(2);
    useWorkspace.setState({ cards: [a] });
    const { container } = wrap(<ConnectionHandles card={a} />);
    fireEvent.mouseDown(container.querySelector('[data-connection-handle="left"]')!, { button: 0, clientX: 80, clientY: 160 });
    expect(useWorkspace.getState().connectionDraft?.sourceSide).toBe("left");
    fireEvent.mouseUp(window, { clientX: 80, clientY: 160 });
  });
});
