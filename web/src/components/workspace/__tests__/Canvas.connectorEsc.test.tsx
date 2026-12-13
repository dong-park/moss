import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";

/* FEAT-connectors 회귀: 연결 드래그 중 Esc는 드래프트 취소만 한다. 보드를 바꾸지 않는다.
 * finder-folders N9: 캔버스 밑 캔버스가 없어져 선택 없는 Esc도 보드를 바꾸지 않는다. */

const CANVAS_W = 800;
const CANVAS_H = 600;

let originalGBCR: typeof Element.prototype.getBoundingClientRect;

beforeAll(() => {
  originalGBCR = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: CANVAS_W,
      bottom: CANVAS_H,
      width: CANVAS_W,
      height: CANVAS_H,
      toJSON() {
        return {};
      },
    } as DOMRect;
  };
});

afterAll(() => {
  Element.prototype.getBoundingClientRect = originalGBCR;
});

afterEach(() => {
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    connectionDraft: null,
    currentBoardId: SYSTEM_BOARD_ID,
  });
});

describe("FEAT-connectors · Canvas Esc 우선순위", () => {
  it("연결 드래프트가 있으면 Esc가 보드를 바꾸지 않는다", () => {
    useWorkspace.setState({
      currentBoardId: "child",
      connectionDraft: {
        sourceId: "a",
        sourceSide: "right",
        pointer: { x: 0, y: 0 },
        targetId: null,
        targetSide: null,
      },
    });

    render(
      <I18nProvider locale="ko">
        <Canvas />
      </I18nProvider>,
    );

    fireEvent.keyDown(window, { key: "Escape" });

    expect(useWorkspace.getState().currentBoardId).toBe("child");
  });

  it("선택이 없을 때 Esc는 보드를 바꾸지 않는다(위 캔버스로 올라가기가 없다)", () => {
    useWorkspace.setState({ currentBoardId: "child", connectionDraft: null, selectedIds: [] });

    render(
      <I18nProvider locale="ko">
        <Canvas />
      </I18nProvider>,
    );

    fireEvent.keyDown(window, { key: "Escape" });

    expect(useWorkspace.getState().currentBoardId).toBe("child");
  });
});
