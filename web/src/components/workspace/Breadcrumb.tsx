"use client";

import { useMemo } from "react";
import {
  useWorkspace,
  computeBreadcrumb,
  SYSTEM_BOARD_ID,
} from "@/state/workspace";
import { useT } from "@/i18n/Provider";
import { useShare } from "@/state/share";
import { systemBoardName, useAccountName } from "@/state/systemBoardName";

/**
 * FEAT-subcanvas — 서브 캔버스 경로 브레드크럼.
 * currentBoardId의 parentBoardId 체인 중 "조상" 조각만 그린다(현재 보드는
 * BoardPicker가 표시). 조각 클릭 → 해당 상위 보드로 전환.
 * 루트(조상 없음)나 시스템 보드에서는 아무것도 렌더하지 않는다.
 */
export function Breadcrumb() {
  const t = useT();
  const boards = useWorkspace((s) => s.boards);
  const accountName = useAccountName();
  const currentBoardId = useWorkspace((s) => s.currentBoardId);
  const navigateToBoard = useWorkspace((s) => s.navigateToBoard);
  // FEAT-eject: 카드를 함 밖으로 드래그할 때 커서가 올라온 조각을 하이라이트.
  const dropTargetCrumbId = useWorkspace((s) => s.dropTargetCrumbId);

  const chain = useMemo(
    () => computeBreadcrumb(boards, currentBoardId),
    [boards, currentBoardId],
  );

  // 로그인한 사용자의 보드는 모두 서버에 있다 — "공유" 표시는 다른 사람이 함께 쓰는 보드에만 단다.
  const shared = useShare((s) => {
    const info = s.byBoard[currentBoardId];
    return info?.status === "shared" && (info.role === "editor" || (info.members?.length ?? 0) > 1);
  });

  // 조상은 클릭 가능한 조각, 마지막 조각은 지금 보드 이름이다.
  // 헤더(BoardPicker)가 마운트되지 않아 이름을 여기서 안 그리면 "홈 ›"에서 끊겨 보인다.
  const ancestors = chain.slice(0, -1);
  const current = chain.at(-1);
  if (ancestors.length === 0 || !current) return null;

  const labelOf = (id: string, name: string) =>
    id === SYSTEM_BOARD_ID
      ? systemBoardName(boards, t, accountName)
      : name.trim() === ""
        ? t("cards.board.unnamed")
        : name;

  return (
    <nav
      aria-label={t("workspace.subcanvas.breadcrumb.label")}
      className="flex min-w-0 max-w-full items-center gap-1 text-sm text-text-muted"
    >
      {ancestors.map((b) => (
        <span key={b.id} className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void navigateToBoard(b.id)}
            data-crumb-board-id={b.id}
            className={[
              "cursor-pointer rounded-md px-1.5 py-1 transition-colors hover:bg-panel hover:text-text",
              // FEAT-eject: 내보내기 드롭 대상으로 hover 중인 조각 강조.
              dropTargetCrumbId === b.id ? "bg-accent-lime/30 text-text" : "",
            ].join(" ")}
          >
            {labelOf(b.id, b.name)}
          </button>
          <span className="text-text-soft">›</span>
        </span>
      ))}
      <span aria-current="page" className="flex min-w-0 items-center gap-1.5 px-1.5 py-1 text-text">
        <span className="truncate">{labelOf(current.id, current.name)}</span>
        {shared ? (
          <span className="rounded-full bg-accent-lime/30 px-1.5 text-[11px] text-text">
            {t("workspace.subcanvas.breadcrumb.shared")}
          </span>
        ) : null}
      </span>
    </nav>
  );
}
