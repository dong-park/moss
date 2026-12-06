import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { ConnectionHandles, ConnectionHandlesLayer, PHOTO_CAPTION_HEIGHT } from "../ConnectionHandles";
import { ARROW_HIT, arrowHitBox } from "../../handleGeometry";

const memo = (id: string, x: number): Card =>
  ({ id, kind: "text", x, y: 100, width: 200, height: 120, content: "" }) as unknown as Card;

const original = useWorkspace.getState().connectCards;
afterEach(() => {
  vi.useRealTimers();
  useWorkspace.setState({ cards: [], connectionDraft: null, hoveredCardId: null, connectCards: original });
  delete (document as unknown as { elementsFromPoint?: unknown }).elementsFromPoint;
});

const wrap = (ui: React.ReactNode) => render(<I18nProvider locale="ko">{ui}</I18nProvider>);

describe("spec 020 · 연결점은 바깥 방향 삼각형", () => {
  it("변마다 삼각형 하나, 동그라미는 없다", () => {
    const a = memo("a", 100);
    const { container } = wrap(<ConnectionHandles card={a} />);
    const handles = container.querySelectorAll<HTMLElement>("[data-connection-handle]");
    expect(handles).toHaveLength(4);
    for (const h of handles) {
      const side = h.dataset.connectionHandle!;
      expect(h.querySelector("polygon")).not.toBeNull();
      expect(h.querySelector(".rounded-full")).toBeNull();
      expect(h.querySelector("svg")!.getAttribute("data-arrow-direction")).toBe(side);
      expect(h.style.cursor).toBe("crosshair");
    }
  });

  it("삼각형 꼭짓점이 바깥 방향을 가리킨다", () => {
    const { container } = wrap(<ConnectionHandles card={memo("a", 100)} />);
    const rotate = (side: string) =>
      (container.querySelector(`[data-connection-handle="${side}"] svg`) as SVGElement).style.transform;
    expect(rotate("top")).toBe("rotate(0deg)");
    expect(rotate("right")).toBe("rotate(90deg)");
    expect(rotate("bottom")).toBe("rotate(180deg)");
    expect(rotate("left")).toBe("rotate(270deg)");
    // 위쪽을 가리키는 기본 삼각형: 꼭짓점 y가 밑변보다 작다.
    const pts = container.querySelector("polygon")!.getAttribute("points")!.split(" ").map((p) => p.split(",").map(Number));
    const apex = pts.reduce((m, p) => (p[1] < m[1] ? p : m));
    expect(pts.filter((p) => p[1] > apex[1])).toHaveLength(2);
  });

  it("화살표 칸은 handleGeometry 의 바깥 자리에 놓인다", () => {
    const a = memo("a", 100);
    const { container } = wrap(<ConnectionHandles card={a} />);
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const el = container.querySelector<HTMLElement>(`[data-connection-handle="${side}"]`)!;
      const box = arrowHitBox(side, 200, 120);
      expect(el.style.left).toBe(`${a.x + box.left}px`);
      expect(el.style.top).toBe(`${a.y + box.top}px`);
      expect(el.style.width).toBe(`${ARROW_HIT}px`);
    }
  });

  it("화살표를 끌어 다른 카드에 놓으면 연결선이 생긴다", () => {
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

describe("spec 020 · 화살표로 건너가는 동안 화살표가 남는다", () => {
  it("카드에서 마우스가 나가도 잠깐 남고, 화살표에 오르면 유지된다", () => {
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

describe("spec 020 · 사진·메모·보드 같은 규칙", () => {
  it.each(["text", "board", "photo"])("%s 카드에 올리면 화살표 4개", (kind) => {
    const c = { ...memo("k", 100), kind } as Card;
    useWorkspace.setState({ cards: [c], hoveredCardId: "k" });
    const { container } = wrap(<ConnectionHandlesLayer cards={[c]} />);
    expect(container.querySelectorAll("[data-connection-handle] polygon")).toHaveLength(4);
  });
});

describe("spec 020 · 캡션 단 사진", () => {
  it("아래 화살표는 캡션 여백 밑에 놓인다", () => {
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
