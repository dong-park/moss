"use client";

import { useEffect, useState } from "react";
import { useT } from "@/i18n/Provider";
import { BOARD_UNDO_MS, useWorkspace } from "@/state/workspace";

/**
 * finder-folders N6: Finder 에서 폴더를 지운 뒤 5초 동안 보이는 되돌리기 알림.
 * 보드 삭제 알림(BoardUndoToast)과 같은 모양이다. 만료되면 스토어가 pendingFolderUndo 를 비운다.
 */
export function FolderUndoToast() {
  const t = useT();
  const pending = useWorkspace((s) => s.pendingFolderUndo);
  const undo = useWorkspace((s) => s.undoFolderRemove);
  const clear = useWorkspace((s) => s.clearFolderUndo);
  const [remaining, setRemaining] = useState(BOARD_UNDO_MS);

  useEffect(() => {
    if (!pending) return;
    const tick = () => setRemaining(Math.max(0, pending.expiresAt - Date.now()));
    tick();
    const handle = setInterval(tick, 100);
    return () => clearInterval(handle);
  }, [pending]);

  if (!pending) return null;

  return (
    <div
      role="status"
      data-folder-undo-toast
      className="fixed bottom-6 left-1/2 z-[var(--z-toast)] -translate-x-1/2 flex items-center gap-3 rounded-lg border border-border bg-bg px-4 py-2.5 text-sm text-text shadow-card-lift"
    >
      <span className="text-text-muted">
        {t("finder.folderDeleted")} · {Math.ceil(remaining / 1000)}s
      </span>
      <button
        type="button"
        onClick={() => void undo()}
        disabled={pending.undoing}
        className="cursor-pointer rounded-md px-2 py-1 text-sm font-medium text-accent-lime transition-colors hover:bg-panel"
        data-folder-undo-button
      >
        {t("finder.undo")}
      </button>
      <button
        type="button"
        onClick={clear}
        disabled={pending.undoing}
        aria-label="dismiss"
        className="cursor-pointer rounded-md px-2 py-1 text-xs text-text-soft transition-colors hover:bg-panel"
      >
        ×
      </button>
    </div>
  );
}
