import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas, wheelPixels } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

/** spec 030: 두 손가락 쓸기·마우스 휠 = 판 이동, 오므리기(ctrlKey)·⌘+휠 = 확대·축소. */

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

async function renderRoot(): Promise<HTMLElement> {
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
  const root = container.querySelector('[data-canvas-root="true"]') as HTMLElement;
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, x: 0, y: 0,
    toJSON: () => ({}),
  });
  return root;
}

function wheel(root: HTMLElement, init: WheelEventInit): WheelEvent {
  const evt = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 400, clientY: 300, ...init });
  fireEvent(root, evt);
  return evt;
}

beforeEach(() => {
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    viewport: { x: 100, y: 50, scale: 0.5 },
    currentBoardId: "b1",
    simpleMode: false,
    desktopMode: false,
    heldTool: null,
    viewSettledBoardIds: ["b1"],
  });
});

afterEach(() => {
  cleanup();
  resetCollabStore();
  useWorkspace.setState({ cards: [], currentBoardId: SYSTEM_BOARD_ID, desktopMode: false });
});

describe("캔버스 휠 · 이동과 확대", () => {
  it("ctrlKey 없는 휠은 deltaX·deltaY만큼 판을 옮기고 배율은 그대로다", async () => {
    const root = await renderRoot();
    const evt = wheel(root, { deltaX: 30, deltaY: -40 });
    expect(evt.defaultPrevented).toBe(true);
    expect(useWorkspace.getState().viewport).toEqual({ x: 70, y: 90, scale: 0.5 });
  });

  it("마우스 휠(세로만)은 상하로만 옮긴다", async () => {
    const root = await renderRoot();
    wheel(root, { deltaY: 100 });
    expect(useWorkspace.getState().viewport).toEqual({ x: 100, y: -50, scale: 0.5 });
  });

  it("줄 단위 휠(deltaMode=1)도 픽셀로 바꿔 옮긴다", async () => {
    const root = await renderRoot();
    wheel(root, { deltaY: 3, deltaMode: 1 });
    expect(useWorkspace.getState().viewport).toEqual({ x: 100, y: 50 - wheelPixels(3, 1), scale: 0.5 });
    expect(wheelPixels(3, 1)).toBe(48);
  });

  it("오므리기·벌리기(ctrlKey 휠)는 커서 자리를 중심으로 확대·축소한다", async () => {
    const root = await renderRoot();
    wheel(root, { deltaY: -5, ctrlKey: true });
    const zoomedIn = useWorkspace.getState().viewport;
    // 크롬은 핀치 배율 s를 deltaY = -100·ln(s)로 보낸다. 손가락만큼 따라와야 한다.
    expect(zoomedIn.scale).toBeCloseTo(0.5 * Math.exp(5 / 100));
    // 커서(400,300) 아래 월드 점이 그대로 있다.
    expect((400 - zoomedIn.x) / zoomedIn.scale).toBeCloseTo((400 - 100) / 0.5);
    wheel(root, { deltaY: 80, ctrlKey: true });
    expect(useWorkspace.getState().viewport.scale).toBeLessThan(zoomedIn.scale);
  });

  it("⌘ + 마우스 휠은 확대·축소하고 판을 옮기지 않는다", async () => {
    const root = await renderRoot();
    const evt = wheel(root, { deltaY: -120, metaKey: true });
    expect(evt.defaultPrevented).toBe(true);
    const v = useWorkspace.getState().viewport;
    // 마우스 휠 한 칸(120px)은 10px로 잘라 한 번에 튀지 않는다.
    expect(v.scale).toBeCloseTo(0.5 * Math.exp(10 / 100));
    expect((400 - v.x) / v.scale).toBeCloseTo((400 - 100) / 0.5);
  });
});
