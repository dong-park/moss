"use client";

import { useEffect, useState } from "react";
import { useT } from "@/i18n/Provider";
import { BOARD_UNDO_MS, useWorkspace } from "@/state/workspace";

/**
 * FEAT-boards §8: 보드 삭제 후 5초 동안 노출되는 undo toast.
 * pendingBoardUndo가 set되어 있을 때만 렌더되고, 만료 시 store가 자동으로 null로 비운다.
 */
export function BoardUndoToast() {
  const t = useT();
  const pending = useWorkspace((s) => s.pendingBoardUndo);
  const undo = useWorkspace((s) => s.undoBoardRemove);
  const clear = useWorkspace((s) => s.clearBoardUndo);
  const [remaining, setRemaining] = useState(BOARD_UNDO_MS);

  // 카운트다운(시각적) — 100ms 단위로 갱신, 만료 시 0으로
  useEffect(() => {
    if (!pending) return;
    const tick = () => {
      const left = Math.max(0, pending.expiresAt - Date.now());
      setRemaining(left);
    };
    tick();
    const handle = setInterval(tick, 100);
    return () => clearInterval(handle);
  }, [pending]);

  if (!pending) return null;

  const secondsLeft = Math.ceil(remaining / 1000);

  return (
    <div
      role="status"
      data-board-undo-toast
      className="fixed bottom-6 left-1/2 z-[var(--z-toast)] -translate-x-1/2 flex max-w-[calc(100vw-16px)] items-center gap-3 whitespace-nowrap rounded-lg border border-border bg-bg px-4 py-2.5 text-sm text-text shadow-card-lift"
    >
      <span className="text-text-muted">
        {t("workspace.boardPicker.deletedToast")} · {secondsLeft}s
      </span>
      <button
        type="button"
        onClick={() => void undo()}
        disabled={!pending.ready}
        className="cursor-pointer rounded-md px-2 py-1 text-sm font-medium pointer-coarse:min-h-[44px] pointer-coarse:px-3 text-accent-lime transition-colors hover:bg-panel disabled:cursor-default disabled:opacity-50"
        data-board-undo-button
      >
        {t("workspace.boardPicker.undo")}
      </button>
      <button
        type="button"
        onClick={clear}
        disabled={!pending.ready}
        aria-label="dismiss"
        className="cursor-pointer rounded-md px-2 py-1 text-xs pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] text-text-soft transition-colors hover:bg-panel disabled:cursor-default disabled:opacity-50"
      >
        ×
      </button>
    </div>
  );
}
