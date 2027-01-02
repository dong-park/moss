/* ─────────────────────────────────────────────────────────────
 * 되돌리기 하나 — 글씨든 카드든 내가 가장 나중에 한 일을 돌린다(wall-marker D9 변경).
 *
 * 기록은 둘이다. 카드 위 획은 남의 획을 지키려고 획 id로 되돌리는 markerUndoStack이,
 * 나머지(벽 획 포함)는 보드 기록(ydoc/undo.ts)이 맡는다. 두 기록의 맨 위 번호표를 견줘
 * 되돌리기는 더 나중 것, 다시 하기는 더 앞 것을 고른다.
 * ───────────────────────────────────────────────────────────── */

import { useSyncExternalStore } from "react";
import { isWallInputBlocked } from "./marker/inputGate";
import { useWorkspace } from "./workspace";
import { boardTopSeq, canUndoBoard, redoBoard, subscribeBoardUndoStacks, undoBoard, type UndoDirection } from "./ydoc/undo";

/** 하나를 돌린다. 남이 이미 바꿔 달라질 것이 없는 일은 버리고 그다음 일로 간다. 돌린 것이 있으면 true. */
export function undoLatest(dir: UndoDirection): boolean {
  // 첫 벽을 공유로 옮기는 동안에는 쓰지 않는다 — 기록은 그대로 둔다.
  if (isWallInputBlocked()) return false;
  for (;;) {
    const ws = useWorkspace.getState();
    const board = boardTopSeq(dir) ?? undefined;
    const ink = (dir === "undo" ? ws.markerUndoStack : ws.markerRedoStack).at(-1)?.seq;
    if (board === undefined && ink === undefined) return false;
    const inkFirst = board === undefined || (ink !== undefined && (dir === "undo" ? ink > board : ink < board));
    const done = inkFirst
      ? dir === "undo" ? ws.markerUndo(board) : ws.markerRedo(board)
      : (dir === "undo" ? undoBoard(ink) : redoBoard(ink)).applied;
    if (done) return true;
  }
}

/** 되돌릴 것이 있는가. */
export function useCanUndo(): boolean {
  const board = useSyncExternalStore(subscribeBoardUndoStacks, canUndoBoard, () => false);
  const ink = useWorkspace((s) => s.markerUndoStack.length > 0);
  return board || ink;
}
