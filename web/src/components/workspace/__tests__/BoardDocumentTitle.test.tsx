import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { I18nProvider } from "@/i18n/Provider";
import type { Board } from "@/state/db/schema";
import { useWorkspace } from "@/state/workspace";
import { BoardDocumentTitle } from "../BoardDocumentTitle";

const ui = (boardId: string) => (
  <I18nProvider locale="ko">
    <BoardDocumentTitle boardId={boardId} />
  </I18nProvider>
);
const board = (id: string, name: string) => ({ id, name }) as Board;

afterEach(() => {
  cleanup();
  useWorkspace.setState({ boards: [] });
});

describe("BoardDocumentTitle", () => {
  it("보드 이름과 앱 이름을 함께 쓰고, 이름을 바꾸면 따라간다", () => {
    useWorkspace.setState({ boards: [board("b1", "결혼 준비")] });
    render(ui("b1"));
    expect(document.title).toBe("결혼 준비 · 두다 메모");
    act(() => useWorkspace.setState({ boards: [board("b1", "여행")] }));
    expect(document.title).toBe("여행 · 두다 메모");
  });

  it("기본 보드는 기본 이름을, 모르는 보드는 앱 이름만 쓴다", () => {
    const { rerender, unmount } = render(ui(SYSTEM_BOARD_ID));
    expect(document.title).toBe("기본 보드 · 두다 메모");
    rerender(ui("없는 보드"));
    expect(document.title).toBe("두다 메모");
    unmount();
    expect(document.title).toBe("두다 메모");
  });
});
