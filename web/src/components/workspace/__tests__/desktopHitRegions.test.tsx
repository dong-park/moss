import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import {
  collectDesktopHitRegions,
  hitRegionsEqual,
  sendDesktopHitRegions,
  type DesktopHitRegionsPayload,
} from "@/components/workspace/desktopHitRegions";
import { MOSS_OPEN_PALETTE_EVENT } from "@/components/workspace/desktopMode";
import { SYSTEM_BOARD_ID, useWorkspace, type Card } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

function stubRect(
  el: Element,
  rect: { left: number; top: number; width: number; height: number },
) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  });
}

async function flushAnimationFrames() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

describe("desktopHitRegions · 순수 함수 & IPC 전송", () => {
  afterEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("collectDesktopHitRegions는 보이는 카드·컨텍스트 메뉴 rect를 정수로 수집하고 오버레이 포털 시 captureAll을 켠다", () => {
    const card = document.createElement("div");
    card.dataset.cardId = "c1";
    stubRect(card, { left: 100.4, top: 200.6, width: 240.2, height: 180.7 });

    const hiddenCard = document.createElement("div");
    hiddenCard.dataset.cardId = "c2";
    stubRect(hiddenCard, { left: 0, top: 0, width: 0, height: 0 });

    document.body.append(card, hiddenCard);

    const basic = collectDesktopHitRegions(document, false);
    expect(basic.captureAll).toBe(false);
    expect(basic.rects).toEqual([{ x: 100, y: 201, width: 240, height: 181 }]);

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    stubRect(dialog, { left: 400, top: 150, width: 320, height: 220 });
    document.body.append(dialog);

    const withDialog = collectDesktopHitRegions(document, false);
    expect(withDialog.captureAll).toBe(true);
    expect(withDialog.rects).toHaveLength(2);
  });

  it("hitRegionsEqual은 동일한 payload와 변경된 payload를 정확히 구분한다", () => {
    const a: DesktopHitRegionsPayload = {
      rects: [{ x: 10, y: 20, width: 100, height: 80 }],
      captureAll: false,
    };
    const same: DesktopHitRegionsPayload = {
      rects: [{ x: 10, y: 20, width: 100, height: 80 }],
      captureAll: false,
    };
    const diffRect: DesktopHitRegionsPayload = {
      rects: [{ x: 11, y: 20, width: 100, height: 80 }],
      captureAll: false,
    };
    const diffCapture: DesktopHitRegionsPayload = {
      rects: [{ x: 10, y: 20, width: 100, height: 80 }],
      captureAll: true,
    };

    expect(hitRegionsEqual(null, a)).toBe(false);
    expect(hitRegionsEqual(a, same)).toBe(true);
    expect(hitRegionsEqual(a, diffRect)).toBe(false);
    expect(hitRegionsEqual(a, diffCapture)).toBe(false);
  });

  it("sendDesktopHitRegions는 __TAURI_INTERNALS__.invoke가 있을 때만 update_desktop_hit_regions를 호출한다", () => {
    const payload: DesktopHitRegionsPayload = { rects: [], captureAll: false };
    expect(() => sendDesktopHitRegions(payload)).not.toThrow();

    const invoke = vi.fn().mockResolvedValue(undefined);
    (window as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = {
      invoke,
    };
    sendDesktopHitRegions(payload);
    expect(invoke).toHaveBeenCalledWith("update_desktop_hit_regions", { payload });
  });
});

describe("Canvas · 데스크톱 히트 영역 동기화 및 moss:open-palette", () => {
  beforeEach(() => {
    resetCollabStore();
    useWorkspace.setState({
      cards: [],
      selectedIds: [],
      editingId: null,
      draggingId: null,
      connectionDraft: null,
      expandedCardId: null,
      templatePickerOpen: false,
      deleteDialogBoardId: null,
      trashOpen: false,
      viewport: { x: 0, y: 0, scale: 1 },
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
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    useWorkspace.setState({
      cards: [],
      selectedIds: [],
      editingId: null,
      draggingId: null,
      currentBoardId: SYSTEM_BOARD_ID,
      simpleMode: false,
      desktopMode: false,
      heldTool: null,
    });
    vi.restoreAllMocks();
  });

  it("desktopMode에서 update_desktop_hit_regions 동기화·드래그/팔레트 captureAll·언마운트 복원을 수행하고 moss:open-palette로 팔레트를 연다", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    (window as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = {
      invoke,
    };

    const card: Card = {
      id: "card-sync-1",
      kind: "text",
      x: 120,
      y: 140,
      width: 240,
      height: 180,
      content: "데스크톱 메모",
      lastVisitedAt: 1,
    };
    useWorkspace.setState({
      desktopMode: true,
      simpleMode: true,
      cards: [card],
    });

    const originalGetBCR = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset?.cardId === "card-sync-1") {
        return {
          left: 120,
          top: 140,
          width: 240,
          height: 180,
          right: 360,
          bottom: 320,
          x: 120,
          y: 140,
          toJSON: () => ({}),
        };
      }
      if (this.dataset?.canvasRoot === "true") {
        return {
          left: 0,
          top: 0,
          width: 1200,
          height: 800,
          right: 1200,
          bottom: 800,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      }
      return originalGetBCR.call(this);
    });

    const { unmount } = render(
      <TooltipProvider>
        <I18nProvider locale="ko">
          <Canvas />
        </I18nProvider>
      </TooltipProvider>,
    );

    await flushAnimationFrames();

    expect(invoke).toHaveBeenCalled();
    const firstCall = invoke.mock.calls.at(-1);
    expect(firstCall?.[0]).toBe("update_desktop_hit_regions");
    expect(firstCall?.[1]).toEqual({
      payload: {
        rects: [{ x: 120, y: 140, width: 240, height: 180 }],
        captureAll: false,
      },
    });

    // 드래그 시작 시 captureAll: true
    act(() => {
      useWorkspace.setState({ draggingId: "card-sync-1" });
    });
    await flushAnimationFrames();
    const dragCall = invoke.mock.calls.at(-1);
    expect(dragCall?.[1].payload.captureAll).toBe(true);

    // 드래그 종료 시 captureAll: false 복귀
    act(() => {
      useWorkspace.setState({ draggingId: null });
    });
    await flushAnimationFrames();
    const afterDragCall = invoke.mock.calls.at(-1);
    expect(afterDragCall?.[1].payload.captureAll).toBe(false);

    // 편집 중(editingId)에도 빈 바탕화면 통과가 유지되도록 captureAll: false 유지
    act(() => {
      useWorkspace.setState({ editingId: "card-sync-1" });
    });
    await flushAnimationFrames();
    const editCall = invoke.mock.calls.at(-1);
    expect(editCall?.[1].payload.captureAll).toBe(false);

    // moss:open-palette 이벤트로 팔레트 열림 + captureAll: true
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MOSS_OPEN_PALETTE_EVENT, {
          detail: { clientX: 500, clientY: 360 },
        }),
      );
    });
    expect(screen.getByTestId("canvas-context-menu")).toBeTruthy();
    await flushAnimationFrames();
    const paletteCall = invoke.mock.calls.at(-1);
    expect(paletteCall?.[1].payload.captureAll).toBe(true);

    // ESC로 닫힘
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("canvas-context-menu")).toBeNull();

    // 언마운트 시 안전 폴백({ rects: [], captureAll: true }) 복원
    unmount();
    const unmountCall = invoke.mock.calls.at(-1);
    expect(unmountCall?.[1]).toEqual({
      payload: {
        rects: [],
        captureAll: true,
      },
    });
  });
});
