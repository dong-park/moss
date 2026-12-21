"use client";

import { useT } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { systemBoardName, useAccountName } from "@/state/systemBoardName";
import { useFinder } from "./finderStore";
import { CanvasGlyph } from "./glyphs";
import { glassBar } from "@/design/canvasControls";

/**
 * 좁은 화면 왼쪽 위의 캔버스 이름. 누르면 화면 전체 Finder 가 열린다.
 * 탭 줄과 폴더 단추를 대신한다 — 캔버스를 오가는 일은 Finder 에서 한다.
 */
export function MobileFinderButton() {
  const t = useT();
  const open = useFinder((s) => s.open);
  const boards = useWorkspace((s) => s.boards);
  const currentBoardId = useWorkspace((s) => s.currentBoardId);
  const accountName = useAccountName();
  const board = boards.find((b) => b.id === currentBoardId);
  const label = !board
    ? ""
    : board.id === SYSTEM_BOARD_ID
      ? systemBoardName(boards, t, accountName)
      : board.name.trim() || t("workspace.boardPicker.unnamed");
  return (
    <button
      type="button"
      aria-label={t("workspace.canvasTabs.openFinder")}
      aria-pressed={open}
      onClick={() => useFinder.getState().openFinder()}
      data-mobile-finder-button
      // 데스크톱 탭 줄과 같은 유리 칸·글꼴.
      className="flex h-11 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-[14px] pl-3 pr-2.5 text-sm font-semibold text-text"
      style={glassBar}
    >
      <CanvasGlyph small system={board?.id === SYSTEM_BOARD_ID || !!board?.isSystem} />
      <span className="truncate">{label}</span>
      <span aria-hidden className="text-[12px] font-normal text-text-soft">⌄</span>
    </button>
  );
}
