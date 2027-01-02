import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { MARKER_COLORS, MARKER_COLOR_VALUE } from "@/state/marker/tokens";
import { MarkerTray } from "@/components/workspace/MarkerTray";

/** 독의 펜 그림이 든 상태와 색을 말한다. */
const button = () => screen.getByRole("button", { name: "펜" });
const icon = () => decodeURIComponent(button().querySelector("img")!.getAttribute("src")!);
const frame = () => button().querySelector<HTMLElement>("[data-marker-frame]");
const mount = () => render(<I18nProvider locale="ko"><MarkerTray /></I18nProvider>);

/** jsdom 은 hex 를 rgb() 로 바꿔 돌려준다. */
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  useWorkspace.setState({ heldTool: null, editingId: null, lastMarkerColor: "black" });
});
afterEach(() => {
  useWorkspace.setState({ heldTool: null, lastMarkerColor: "black" });
  vi.unstubAllGlobals();
});

describe("펜 표시", () => {
  it.each(MARKER_COLORS)("%s 펜을 들면 그 색 테두리, 내려놓으면 테두리만 사라진다", (color) => {
    mount();
    act(() => useWorkspace.getState().holdMarker(color));
    expect(frame()!.style.borderColor).toBe(rgb(MARKER_COLOR_VALUE[color]));
    expect(icon()).toContain(MARKER_COLOR_VALUE[color]);
    expect(button().getAttribute("aria-pressed")).toBe("true");

    act(() => useWorkspace.getState().releaseTool());
    expect(frame()).toBeNull();
    // 띠와 펜촉은 다음에 쓸 색이다.
    expect(icon().match(new RegExp(`fill="${MARKER_COLOR_VALUE[color]}"`, "g"))).toHaveLength(2);
    expect(button().getAttribute("aria-pressed")).toBe("false");
  });

  it("지우개를 들면 지우개 그림과 회색 테두리, 화면 읽기 프로그램에도 알린다", () => {
    mount();
    act(() => useWorkspace.getState().holdCloth());
    expect(frame()!.style.borderColor).toBe(rgb("#6a686b"));
    expect(icon()).toContain("data-glyph=\"cloth\"");
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(button().getAttribute("aria-description")).toBe("지우개");
  });

  it("든 펜의 색 이름을 알리고, 내려놓으면 설명이 없다", () => {
    mount();
    act(() => useWorkspace.getState().holdMarker("blue"));
    expect(button().getAttribute("aria-description")).toBe("파랑");
    act(() => useWorkspace.getState().releaseTool());
    expect(button().hasAttribute("aria-description")).toBe(false);
  });
});
