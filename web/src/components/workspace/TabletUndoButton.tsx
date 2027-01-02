"use client";

import { useRef } from "react";
import { UndoIcon } from "@/components/icons";
import { canvasControls } from "@/design/canvasControls";
import { layout } from "@/design/tokens";
import { useT } from "@/i18n/Provider";
import { isAfterPenTouch } from "@/state/marker/penInput";
import { undoLatest, useCanUndo } from "@/state/undoLatest";
import { useWorkspace } from "@/state/workspace";
import { undoKeyStateFrom } from "./undoKeys";
import { useTabletTouch } from "./useCompactControls";

/**
 * 아이패드의 되돌리기 단추 — 접기 단추(SimpleModeToggle) 바로 위, 같은 모양이다.
 * 되돌릴 것이 있는 동안 도구를 들었든 아니든 떠 있다. 글을 고치는 중과 펼친 메모 창에서는 숨는다.
 * 캔버스 밖에 그린다 — 펜으로 눌러도 벽에 점이 찍히지 않는다.
 */
export function TabletUndoButton() {
  const t = useT();
  const tablet = useTabletTouch();
  const editing = useWorkspace((s) => {
    const k = undoKeyStateFrom(s, null);
    return k.editingId !== null || k.expandedCardId !== null;
  });
  const canUndo = useCanUndo();
  // 펜을 뗀 직후에 닿은 터치는 손바닥일 수 있다. 쓰는 중의 손바닥은 penInput이 이미 삼킨다.
  const palm = useRef(false);
  if (!tablet || editing || !canUndo) return null;
  const label = t("workspace.undo");
  return (
    <button
      type="button"
      data-tablet-undo=""
      aria-label={label}
      title={label}
      onPointerDown={(e) => { palm.current = isAfterPenTouch(e.pointerId); }}
      onClick={(e) => {
        // 키보드로 누르면 detail이 0이다.
        if (palm.current && e.detail !== 0) return;
        undoLatest("undo");
      }}
      className="fixed left-4 z-[var(--z-panel)] grid h-8 w-8 place-items-center rounded-full text-text-muted"
      style={{
        // 독 윗변보다 한 칸 위 — 독이 화면 폭을 채우는 세로 화면에서도 겹치지 않는다.
        bottom: `calc(${layout.dock.bottomMargin + layout.dock.height + canvasControls.gap}px + env(safe-area-inset-bottom, 0px))`,
        background: "var(--gradient-paper)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      <UndoIcon size={16} />
    </button>
  );
}
