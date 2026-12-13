"use client";

/**
 * moss/140 — 카드를 다른 캔버스로 옮길 때의 편집 권한과 안내.
 *
 * spec/finder-folders.md 「옮기는 사람은 출발 쪽과 도착 쪽 모두 편집 권한이 있어야 한다」.
 * 쓸 수 없는 캔버스에 쓰면 도착 쓰기는 sync 에서 거부되고 출발에서는 지워져 카드를 잃는다.
 *
 * 쓸 수 없다고 보는 것:
 * - 공유가 끊긴 캔버스(status "revoked").
 * - 공유 역할을 알고, 그 역할이 owner·editor 가 아닌 캔버스(보기 권한).
 * 역할을 아직 모르는 공유 캔버스(서버 목록 확인 전)는 지금처럼 막지 않는다. 지금 멤버는 모두
 * owner 나 editor 라, 모른다고 막으면 멀쩡한 옮기기가 막힌다.
 */
import { t } from "@/i18n";
import { useToasts } from "@/state/notifications";
import { useShare } from "@/state/share/store";

const EDIT_ROLES: ReadonlySet<string> = new Set(["owner", "editor"]);

/** 이 캔버스에 카드를 쓰고 지울 수 있는가. 로컬 캔버스는 언제나 쓸 수 있다. */
export function canEditCanvas(boardId: string | null | undefined): boolean {
  if (!boardId) return false;
  const info = useShare.getState().byBoard[boardId];
  if (!info) return true;
  if (info.status === "revoked") return false;
  const role: string | undefined = info.role;
  if (role !== undefined && !EDIT_ROLES.has(role)) return false;
  return true;
}

const VIEW_ONLY_TOAST = "canvas-move-view-only";
const FAILED_TOAST = "canvas-move-failed";

function pushOnce(id: string, title: string): void {
  const toasts = useToasts.getState();
  if (toasts.toasts.some((x) => x.id === id)) toasts.dismiss(id);
  toasts.push({ id, tone: "warn", title });
}

/** 「보기 권한만 있는 캔버스예요」 */
export function notifyCanvasViewOnly(): void {
  pushOnce(VIEW_ONLY_TOAST, t("workspace.canvasMove.viewOnly"));
}

/** 옮기기 실패 — 카드는 출발 캔버스에 그대로 있다. */
export function notifyCanvasMoveFailed(): void {
  pushOnce(FAILED_TOAST, t("workspace.canvasMove.failed"));
}
