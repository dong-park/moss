"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useWorkspace } from "@/state/workspace";
import { canUndoBoard, subscribeBoardUndoStacks, undoBoard } from "@/state/ydoc/undo";
import { useT } from "@/i18n/Provider";
import { canvasControls } from "@/design/canvasControls";
import { layout } from "@/design/tokens";
import { useCompactControls } from "./useCompactControls";
import { undoKeyStateFrom } from "./undoKeys";

/** 보드 기록이 바뀐 뒤 되돌리기 단추가 떠 있는 시간. */
export const UNDO_BUTTON_VISIBLE_MS = 5000;

/**
 * moss/200: 폰에는 cmd+z 가 없다 — 보드 기록을 되돌리는 화면 단추.
 * 화면을 비우려고 무엇을 바꾼 직후(기록이 바뀐 뒤 5초)에만 + 단추 줄 왼쪽에 뜬다.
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
  const [recent, setRecent] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeBoardUndoStacks(() => {
      setRecent(true);
      clearTimeout(timer);
      timer = setTimeout(() => setRecent(false), UNDO_BUTTON_VISIBLE_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);
  if (!compact || hidden || !recent || !canUndo) return null;
  const label = t("workspace.undo");
  return (
    <button
      type="button"
      data-canvas-control="undo"
      aria-label={label}
      title={label}
      onClick={() => undoBoard()}
      className="pointer-events-auto absolute left-3 z-[var(--z-panel)] flex items-center justify-center rounded-md text-xl text-text-muted"
      style={{
        bottom: `calc(${layout.dock.bottomMargin + (layout.dock.height - canvasControls.touchTarget) / 2}px + env(safe-area-inset-bottom, 0px))`,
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
