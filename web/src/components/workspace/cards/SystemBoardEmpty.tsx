"use client";

import { useT } from "@/i18n/Provider";
import { MoleNotice } from "../MoleNotice";

/**
 * 빈 보드 안내 — 화면 가운데의 두더지. 카드도 펜 선도 없을 때만 뜬다.
 * 누름을 가로채지 않는다(pointer-events: none): 그 자리에 두 번 눌러 메모를 만들 수 있다.
 */
export function SystemBoardEmpty() {
  const t = useT();
  return (
    <div
      data-testid="system-board-empty"
      className="pointer-events-none absolute left-1/2 top-[44%] w-[min(360px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2"
      style={{ pointerEvents: "none" }}
    >
      <MoleNotice pose="empty" line={t("workspace.emptyBoard.title")} body={t("workspace.emptyBoard.body")} />
    </div>
  );
}
