import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { resetCollabStore } from "@/state/collab";

vi.mock("next/navigation", () => ({ usePathname: () => "/b/b1" }));

beforeEach(() => {
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    viewport: { x: 0, y: 0, scale: 1 },
    currentBoardId: "b1",
    simpleMode: false,
  });
});

afterEach(() => {
  resetCollabStore();
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    currentBoardId: SYSTEM_BOARD_ID,
    simpleMode: false,
  });
});

async function canvas() {
  const utils = render(
    <I18nProvider locale="ko">
      <Canvas />
    </I18nProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return utils;
}

describe("Canvas · 간편모드 (spec/simple-mode AC-1)", () => {
  it("평소에는 줌바가 있다", async () => {
    const { container } = await canvas();
    expect(container.querySelector('[data-canvas-control="zoom"]')).toBeTruthy();
  });

  it("간편모드에서는 줌바가 DOM에 없다", async () => {
    useWorkspace.setState({ simpleMode: true });
    const { container } = await canvas();
    expect(container.querySelector('[data-canvas-control="zoom"]')).toBeNull();
    expect(container.querySelector('[data-canvas-root="true"]')).toBeTruthy();
  });
});
