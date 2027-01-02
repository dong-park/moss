import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { Dock } from "@/components/workspace/Dock";

/**
 * 아이패드(터치, 짧은 변 600px 이상)의 독에는 펜 바로 오른쪽에 지우개 단추가 늘 있다.
 * 펜을 못 쓰는 폰과 마우스 데스크톱의 독은 그대로다.
 */

function stubDevice({ coarse, width, height }: { coarse: boolean; width: number; height: number }) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: coarse && query.includes("coarse"),
      addEventListener() {},
      removeEventListener() {},
    })),
  );
}

const IPAD = { coarse: true, width: 1194, height: 834 };
const mount = () => render(<I18nProvider locale="ko"><Dock /></I18nProvider>);
const pen = () => screen.getByRole("button", { name: "펜" });
const eraser = () => screen.getByRole("button", { name: "지우개" });
const glyphOf = (el: Element) => decodeURIComponent(el.querySelector("img")!.getAttribute("src")!);
const held = () => useWorkspace.getState().heldTool;

beforeEach(() => {
  useWorkspace.setState({ heldTool: null, editingId: null, lastMarkerColor: "black", selectedIds: [] });
});
afterEach(() => {
  cleanup();
  useWorkspace.setState({ heldTool: null, lastMarkerColor: "black" });
  vi.unstubAllGlobals();
});

describe.each([
  ["iPad 가로", IPAD],
  ["iPad mini 세로", { coarse: true, width: 744, height: 1133 }],
  ["좁은 나눈 화면", { coarse: true, width: 600, height: 834 }],
])("%s: 독의 지우개 단추", (_name, device) => {
  beforeEach(() => stubDevice(device));

  it("펜 바로 오른쪽에 있고 지우개 그림이며 처음에는 안 들려 있다", () => {
    mount();
    const ids = [...document.querySelectorAll("[data-dock-id]")].map((el) => el.getAttribute("data-dock-id"));
    expect(ids.slice(0, 2)).toEqual(["marker", "eraser"]);
    expect(glyphOf(eraser())).toContain('data-glyph="cloth"');
    expect(eraser().getAttribute("aria-pressed")).toBe("false");
    expect(eraser().querySelector("[data-marker-frame]")).toBeNull();
  });
});

describe("아이패드: 지우개를 켜고 끈다", () => {
  beforeEach(() => stubDevice(IPAD));

  it("색을 들고 있었으면 그 색으로 돌아가고 메뉴는 열리지 않는다", () => {
    mount();
    act(() => useWorkspace.getState().holdMarker("red"));
    fireEvent.click(eraser());
    expect(held()).toEqual({ kind: "cloth" });
    expect(eraser().getAttribute("aria-pressed")).toBe("true");
    expect(eraser().querySelector("[data-marker-frame]")).toBeTruthy();
    fireEvent.click(eraser());
    expect(held()).toEqual({ kind: "marker", color: "red" });
    expect(document.querySelector("[data-marker-panel]")).toBeNull();
  });

  it("안 들고 있었으면 안 든 상태로 돌아가고 마지막 색은 남는다", () => {
    useWorkspace.setState({ lastMarkerColor: "blue" });
    mount();
    fireEvent.click(eraser());
    fireEvent.click(eraser());
    expect(held()).toBeNull();
    expect(useWorkspace.getState().lastMarkerColor).toBe("blue");
  });

  it("지우개를 든 동안 펜 단추는 펜 그림 그대로이고 테두리가 없다", () => {
    mount();
    fireEvent.click(eraser());
    expect(glyphOf(pen())).not.toContain('data-glyph="cloth"');
    expect(pen().querySelector("[data-marker-frame]")).toBeNull();
    expect(pen().getAttribute("aria-pressed")).toBe("false");
    expect(pen().hasAttribute("aria-description")).toBe(false);
  });

  it("펜 메뉴에는 지우개 줄과 안내가 없고, 색을 고르면 지우개가 꺼진다", () => {
    mount();
    fireEvent.click(eraser());
    fireEvent.click(pen());
    const panel = document.querySelector("[data-marker-panel]")!;
    expect(panel.querySelector("button[aria-pressed]")).toBeNull();
    expect(panel.textContent).not.toContain("지우개");
    fireEvent.click(screen.getByRole("radio", { name: "초록" }));
    expect(held()).toEqual({ kind: "marker", color: "green" });
    expect(eraser().getAttribute("aria-pressed")).toBe("false");
  });

  it("열린 펜 메뉴는 지우개를 누르면 닫힌다", () => {
    mount();
    fireEvent.click(pen());
    fireEvent.pointerDown(eraser());
    fireEvent.click(eraser());
    expect(document.querySelector("[data-marker-panel]")).toBeNull();
    expect(held()).toEqual({ kind: "cloth" });
  });
});

describe.each([
  ["마우스 데스크톱", { coarse: false, width: 1440, height: 900 }],
  ["좁은 마우스 창", { coarse: false, width: 700, height: 900 }],
  ["폰 세로", { coarse: true, width: 393, height: 659 }],
  ["폰 가로", { coarse: true, width: 844, height: 390 }],
])("%s: 독은 그대로다", (_name, device) => {
  it("지우개 단추가 없다", () => {
    stubDevice(device);
    mount();
    expect(screen.queryByRole("button", { name: "지우개" })).toBeNull();
  });
});

describe.each([
  ["iPad mini 세로", 768],
  ["iPad Pro 11 세로", 834],
])("%s: 지우개만큼 넓어진 독", (_name, width) => {
  it("왼쪽 아래 접기 단추와 겹치지 않고 화면 안에 있다", () => {
    stubDevice({ coarse: true, width, height: 1194 });
    // 실측 폭: 지우개를 더한 아이패드 독의 안쪽 폭(바깥 608px).
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 584 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      disconnect() {}
    });
    mount();
    const left = parseFloat(screen.getByRole("toolbar", { name: "독" }).style.left);
    // 접기 단추는 왼쪽 16px 에서 44px 폭이다.
    expect(left).toBeGreaterThanOrEqual(60);
    expect(left + 608).toBeLessThanOrEqual(width);
  });
});

const dock = () => screen.getByRole("toolbar", { name: "독" });
const labels = () => document.querySelectorAll("[data-dock-label]").length;

describe("아이패드: 손가락 터치 뒤의 흉내 마우스 이벤트", () => {
  beforeEach(() => stubDevice(IPAD));

  it.each(["touch", "pen"])("%s 로 톡 친 뒤에 오는 mousemove 는 이름표를 남기지 않는다", (pointerType) => {
    mount();
    const memo = screen.getByRole("button", { name: "메모" });
    fireEvent.pointerDown(memo, { pointerType, pointerId: 5, button: 0 });
    fireEvent.pointerUp(memo, { pointerType, pointerId: 5, button: 0 });
    fireEvent.mouseEnter(dock());
    fireEvent.mouseMove(memo, { clientX: 0 });
    expect(labels()).toBe(0);
  });

  it("톡 친 뒤에도 진짜 마우스를 올리면 이름표가 뜬다", () => {
    mount();
    const memo = screen.getByRole("button", { name: "메모" });
    fireEvent.pointerDown(memo, { pointerType: "touch", pointerId: 5, button: 0 });
    fireEvent.pointerUp(memo, { pointerType: "touch", pointerId: 5, button: 0 });
    fireEvent.pointerMove(memo, { pointerType: "mouse", pointerId: 1 });
    fireEvent.mouseMove(memo, { clientX: 0 });
    expect(labels()).toBe(1);
  });
});

describe("아이패드에 마우스를 연결했을 때", () => {
  it("확대해도 접기 단추를 덮지 않게 독이 왼쪽 자리를 더 남긴다", () => {
    stubDevice({ coarse: true, width: 768, height: 1024 });
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 584 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      disconnect() {}
    });
    mount();
    const rest = parseFloat(dock().style.left);
    fireEvent.pointerMove(window, { pointerType: "touch", pointerId: 5 });
    expect(parseFloat(dock().style.left)).toBe(rest);
    fireEvent.pointerMove(window, { pointerType: "mouse", pointerId: 1 });
    // 확대는 커서 왼쪽으로 최대 32px 가량 자란다(아이콘 하나 반).
    expect(parseFloat(dock().style.left)).toBeGreaterThanOrEqual(rest + 32);
    expect(parseFloat(dock().style.left) + 608).toBeLessThanOrEqual(768);
  });
});
