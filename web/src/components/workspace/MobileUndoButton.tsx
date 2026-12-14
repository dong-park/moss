"use client";

import { useSyncExternalStore } from "react";
import { useWorkspace } from "@/state/workspace";
import { canUndoBoard, subscribeBoardUndoStacks, undoBoard } from "@/state/ydoc/undo";
import { useT } from "@/i18n/Provider";
import { canvasControls, zoomBottom } from "@/design/canvasControls";
import { useCompactControls } from "./useCompactControls";
import { undoKeyStateFrom } from "./undoKeys";

/**
 * moss/200: 폰에는 cmd+z 가 없다 — 보드 기록을 되돌리는 화면 단추.
 * 카드를 고른 동안에는 도크·줌 바가 숨으므로, 둘과 따로 왼쪽 아래에 늘 둔다.
 * 줌 바 줄 왼쪽 끝은 간편모드 단추(SimpleModeToggle) 자리라, 그 한 줄 위(줌 바 높이 + 간격)에 둔다.
 * 펜 모드(펜 획 기록이 따로 있다)·편집 중·펼친 메모 창에서는 숨는다 — 키 경로와 같은 규칙.
 */
export function MobileUndoButton() {
  const t = useT();
  const compact = useCompactControls();
  // 키 경로와 같은 판정(undoKeyStateFrom) — 편집 중·펼친 창 id는 그 카드가 아직 있을 때만 센다.
  // 다른 기기가 그 카드를 지우면 남은 id가 단추를 계속 숨기게 된다(웨이브 2 F2).
  const hidden = useWorkspace((s) => {
    const k = undoKeyStateFrom(s, null);
    return k.penMode || k.editingId !== null || k.expandedCardId !== null;
  });
  const canUndo = useSyncExternalStore(subscribeBoardUndoStacks, canUndoBoard, () => false);
  if (!compact || hidden) return null;
  const label = t("workspace.undo");
  return (
    <button
      type="button"
      data-canvas-control="undo"
      aria-label={label}
      title={label}
      disabled={!canUndo}
      onClick={() => undoBoard()}
      className="pointer-events-auto absolute left-3 z-[var(--z-panel)] flex items-center justify-center rounded-md text-xl text-text-muted disabled:opacity-30"
      style={{
        bottom: `calc(${zoomBottom + canvasControls.zoomHeight + canvasControls.gap}px + env(safe-area-inset-bottom, 0px))`,
        width: canvasControls.touchTarget,
        height: canvasControls.touchTarget,
        background: "var(--gradient-paper)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      ↶
    </button>
  );
}
