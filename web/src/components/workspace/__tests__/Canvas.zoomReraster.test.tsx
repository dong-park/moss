import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

/** 배율이 바뀌고 멈추면 world 레이어의 transform 래스터 힌트를 두 프레임 뺐다가 되돌린다. */

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

const RESTING = "transform, opacity";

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
  const world = container.querySelector<HTMLElement>("[data-canvas-world]")!;
  return () => world.style.willChange;
}

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const zoom = (scale: number) => act(() => useWorkspace.getState().setScale(scale));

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
    canvasHasFitted: true,
    viewSettledBoardIds: ["b1"],
  });
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => vi.runOnlyPendingTimers());
  vi.useRealTimers();
  cleanup();
  resetCollabStore();
  useWorkspace.setState({ cards: [], currentBoardId: SYSTEM_BOARD_ID, viewport: { x: 0, y: 0, scale: 1 } });
});

describe("확대 뒤 다시 래스터", () => {
  it("배율이 멈추면 힌트를 잠깐 뺐다가 되돌린다", async () => {
    const hint = await mount();
    zoom(2);
    expect(hint()).toBe(RESTING);
    wait(200);
    expect(hint()).toBe("opacity");
    wait(100);
    expect(hint()).toBe(RESTING);
  });

  it("배율이 계속 바뀌는 동안에는 빼지 않는다", async () => {
    const hint = await mount();
    for (let i = 1; i <= 10; i++) {
      zoom(1 + i / 10);
      wait(100);
      expect(hint()).toBe(RESTING);
    }
  });

  it("WebKit 에서는 돌지 않는다", async () => {
    vi.stubGlobal("CSS", { supports: () => true });
    const hint = await mount();
    zoom(2);
    wait(200);
    expect(hint()).toBe(RESTING);
    vi.unstubAllGlobals();
  });

  it("처음 그릴 때와 판 밀기에는 빼지 않는다", async () => {
    const hint = await mount();
    wait(300);
    expect(hint()).toBe(RESTING);
    act(() => useWorkspace.getState().panBy(40, 20));
    wait(200);
    expect(hint()).toBe(RESTING);
  });
});
