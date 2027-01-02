import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { MAX_SCALE, MIN_SCALE, useWorkspace } from "@/state/workspace";
import { ZoomBar } from "@/components/workspace/ZoomBar";
import { useDockSlot } from "@/components/workspace/dockSlot";

/** 터치 화면(pointer: coarse)에서는 줌 막대 대신 배율 숫자 하나와 메뉴다. */
function stubPointer(coarse: boolean) {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: coarse && query.includes("coarse"),
    addEventListener() {},
    removeEventListener() {},
  })));
}
const wrap = () => render(<I18nProvider locale="ko"><ZoomBar /></I18nProvider>);
const chip = () => screen.getByRole("button", { name: /보기 배율/ });
const openMenu = () => fireEvent.pointerDown(chip(), { button: 0, ctrlKey: false });
const items = () => screen.queryAllByRole("menuitem").map((el) => el.textContent);
const originalWidth = window.innerWidth;
const originalHeight = window.innerHeight;

beforeEach(() => {
  window.innerWidth = 1180;
  window.innerHeight = 820;
  useWorkspace.setState({ viewport: { x: 20, y: 30, scale: 0.5 } });
  stubPointer(true);
});
afterEach(() => {
  act(() => useDockSlot.setState({ el: null }));
  window.innerWidth = originalWidth;
  window.innerHeight = originalHeight;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("터치 화면 배율 숫자", () => {
  it("숫자 하나만 두고 −·+·내용·⛶·▦ 단추는 없다", () => {
    wrap();
    expect(chip().textContent).toBe("50%");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(items()).toEqual([]);
  });

  it.each([[MIN_SCALE, "2%"], [MAX_SCALE, "25600%"]])("배율 %s → %s, 줄 바꿈 없음", (scale, text) => {
    useWorkspace.setState({ viewport: { x: 0, y: 0, scale } });
    wrap();
    expect(chip().textContent).toBe(text);
    expect(chip().className).toContain("whitespace-nowrap");
  });

  it("누르면 네 가지가 차례로 보이고 Esc 로 닫힌다", () => {
    wrap();
    openMenu();
    expect(items()).toEqual(["전체 보기", "내용 보기", "100%로 맞추기", "원점 복귀"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(items()).toEqual([]);
  });

  it("바깥을 누르면 닫힌다", async () => {
    wrap();
    openMenu();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.pointerDown(document.body);
    expect(items()).toEqual([]);
  });

  it.each([
    ["전체 보기", {}],
    ["내용 보기", { contentOnly: true }],
  ])("%s → 화면에 담고 닫힌다", (name, extra) => {
    const root = document.createElement("div");
    root.dataset.canvasRoot = "true";
    document.body.append(root);
    const fit = vi.spyOn(useWorkspace.getState(), "fitAllCards").mockImplementation(() => {});
    try {
      wrap();
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name }));
      expect(fit).toHaveBeenCalledWith(expect.objectContaining(extra));
      expect("contentOnly" in fit.mock.calls[0][0]).toBe("contentOnly" in extra);
      expect(items()).toEqual([]);
    } finally {
      root.remove();
    }
  });

  it("100%로 맞추기·원점 복귀는 지금 단추와 같다", () => {
    wrap();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "100%로 맞추기" }));
    expect(useWorkspace.getState().viewport.scale).toBe(1);
    const reset = vi.spyOn(useWorkspace.getState(), "resetViewport");
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "원점 복귀" }));
    expect(reset).toHaveBeenCalled();
    expect(items()).toEqual([]);
  });

  const dock = (left: number, width: number) => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () =>
      ({ left, right: left + width, top: 744, bottom: 800, width, height: 56 }) as DOMRect;
    return el;
  };

  it("독바 오른쪽 옆 같은 줄에 두고, 독바가 카드 도구로 바뀌면 따라간다", () => {
    wrap();
    act(() => useDockSlot.setState({ el: dock(310, 560) }));
    const box = () => chip().closest<HTMLElement>('[data-canvas-control="zoom"]')!;
    expect(box().style.left).toBe("882px");
    expect(box().style.top).toBe("750px");
    act(() => useDockSlot.setState({ el: dock(400, 380) }));
    expect(box().style.left).toBe("792px");
  });

  it("옆자리가 없으면 겹치지 않게 독바 위로 올린다", () => {
    wrap();
    act(() => useDockSlot.setState({ el: dock(20, 1140) }));
    const box = chip().closest<HTMLElement>('[data-canvas-control="zoom"]')!;
    expect(box.style.top).toBe("692px");
    expect(parseFloat(box.style.left)).toBeLessThanOrEqual(1180 - 64 - 12);
  });

  it("마우스 화면은 줌 막대 그대로다", () => {
    stubPointer(false);
    wrap();
    expect(screen.getByRole("button", { name: "축소" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /보기 배율/ })).toBeNull();
  });

  it("폰은 터치여도 아무것도 두지 않는다", () => {
    window.innerWidth = 390;
    window.innerHeight = 844;
    const { container } = wrap();
    expect(container.querySelector('[data-canvas-control="zoom"]')).toBeNull();
  });
});
