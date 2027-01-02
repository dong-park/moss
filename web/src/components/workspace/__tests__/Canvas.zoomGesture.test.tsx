import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace, zoomTier } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

/** 확대 손짓(휠·핀치) 동안 --zoom-inv 와 data-zoom-tier 는 배율이 1.15배 넘게 벗어날 때만 맞추고, 멈추면 최종 배율로 맞는다. */

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

async function mount() {
  const { container } = render(
    <TooltipProvider>
      <I18nProvider locale="ko">
        <Canvas />
      </I18nProvider>
    </TooltipProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const root = container.querySelector<HTMLElement>('[data-canvas-root="true"]')!;
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, x: 0, y: 0,
    toJSON: () => ({}),
  });
  const world = container.querySelector<HTMLElement>("[data-canvas-world]")!;
  return {
    root,
    inv: () => Number(world.style.getPropertyValue("--zoom-inv")),
    tier: () => world.dataset.zoomTier,
  };
}

const scale = () => useWorkspace.getState().viewport.scale;
/** 붙들고 있는 배율(1/--zoom-inv)이 지금 배율에서 몇 배 벗어났나. */
const drift = (inv: number) => Math.max(scale() * inv, 1 / (scale() * inv));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

function pointer(el: Element | Window, type: string, id: number, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: "touch" } });
  fireEvent(el, event);
}

beforeEach(() => {
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    viewport: { x: 0, y: 0, scale: 1 },
    currentBoardId: "b1",
    simpleMode: false,
    desktopMode: false,
    heldTool: null,
    penMode: false,
    canvasHasFitted: true,
    viewSettledBoardIds: ["b1"],
  });
});

afterEach(() => {
  // 남은 손짓 타이머가 다음 시험으로 새지 않게 끝까지 돌린다.
  if (vi.isFakeTimers()) act(() => vi.runOnlyPendingTimers());
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  resetCollabStore();
  useWorkspace.setState({ cards: [], heldTool: null, currentBoardId: SYSTEM_BOARD_ID, viewport: { x: 0, y: 0, scale: 1 } });
});

describe("확대 손짓 중의 --zoom-inv", () => {
  it.each([["ctrlKey"], ["metaKey"]])("%s 휠: 가끔만 맞추고, 멈추면 최종 값", async (mod) => {
    vi.useFakeTimers();
    const c = await mount();
    const seen = [c.inv()];
    for (let i = 0; i < 20; i++) {
      act(() => {
        fireEvent.wheel(c.root, { [mod]: true, deltaY: 10, clientX: 400, clientY: 300 });
      });
      wait(16);
      expect(drift(c.inv())).toBeLessThan(1.15);
      // 줌 단계는 --zoom-inv 와 같은 배율에서 나온다.
      expect(c.tier()).toBe(zoomTier(1 / c.inv()));
      if (c.inv() !== seen.at(-1)) seen.push(c.inv());
    }
    expect(scale()).toBeLessThan(0.4);
    const most = Math.ceil(Math.log(1 / scale()) / Math.log(1.15));
    expect(seen.length - 1).toBeLessThanOrEqual(most);
    expect(seen.length - 1).toBeLessThan(20);
    wait(200);
    expect(c.inv()).toBeCloseTo(1 / scale(), 10);
    expect(c.tier()).toBe("far");
  });

  it("조금만 바뀌는 손짓은 멈출 때까지 그대로다", async () => {
    vi.useFakeTimers();
    const c = await mount();
    act(() => {
      fireEvent.wheel(c.root, { ctrlKey: true, deltaY: 5, clientX: 400, clientY: 300 });
    });
    expect(scale()).toBeLessThan(1);
    expect(c.inv()).toBe(1);
    wait(200);
    expect(c.inv()).toBeCloseTo(1 / scale(), 10);
  });

  it("두 손가락 핀치: 확대하는 동안은 그대로, 멈추면 최종 값", async () => {
    vi.useFakeTimers();
    const c = await mount();
    pointer(c.root, "pointerdown", 1, 100, 100);
    pointer(c.root, "pointerdown", 2, 200, 100);
    for (let x = 210; x <= 300; x += 10) {
      pointer(window, "pointermove", 2, x, 100);
      wait(16);
      expect(drift(c.inv())).toBeLessThan(1.15);
    }
    pointer(window, "pointerup", 2, 300, 100);
    pointer(window, "pointerup", 1, 100, 100);
    expect(scale()).toBeCloseTo(2);
    wait(200);
    expect(c.inv()).toBeCloseTo(0.5);
  });

  it("마카를 든 두 손가락 핀치도 같다", async () => {
    vi.useFakeTimers();
    useWorkspace.setState({ heldTool: { kind: "marker", color: "black" } });
    const c = await mount();
    pointer(c.root, "pointerdown", 1, 100, 100);
    pointer(c.root, "pointerdown", 2, 200, 100);
    for (let x = 210; x <= 300; x += 10) {
      pointer(c.root, "pointermove", 2, x, 100);
      wait(16);
      expect(drift(c.inv())).toBeLessThan(1.15);
    }
    expect(scale()).toBeCloseTo(2);
    wait(200);
    expect(c.inv()).toBeCloseTo(0.5);
  });

  it("손짓 없이 한 번에 바뀌는 배율(단추·전체 보기·보드 전환)은 바로 따라간다", async () => {
    const c = await mount();
    act(() => useWorkspace.getState().setScale(0.25));
    expect(c.inv()).toBe(4);
    expect(c.tier()).toBe("far");
    act(() => useWorkspace.getState().resetViewport());
    expect(c.inv()).toBe(1);
    act(() => useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 0.5 } }));
    expect(c.inv()).toBe(2);
    expect(c.tier()).toBe("mid");
  });
});
