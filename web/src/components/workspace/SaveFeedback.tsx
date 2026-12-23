"use client";

import { useT } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { useCollab } from "@/state/collab";
import { normalizeBoardId } from "@/state/boardIds";
import { boardSavePhase, retryBoardSave, useSaveFeedback } from "@/state/saveFeedback";

/** Shared by the board and expanded memo. Connectivity is never a durable server acknowledgement. */
export function SaveFeedback({ problemsOnly = false, compactSaved = false }: { problemsOnly?: boolean; compactSaved?: boolean }) {
  const t = useT();
  const boardId = useWorkspace((s) => s.currentBoardId);
  const board = useSaveFeedback((s) => s.boards[normalizeBoardId(boardId)]);
  const phase = boardSavePhase(board);
  const collabBoard = useCollab((s) => s.boardId);
  const status = useCollab((s) => s.status);
  const error = useCollab((s) => s.error);
  const shared = collabBoard !== null && collabBoard === boardId;
  const localLabel = {
    unknown: t("saveFeedback.unknown"), saving: t("saveFeedback.saving"),
    saved: t("saveFeedback.saved"), error: t("saveFeedback.error"),
  }[phase];
  const sharingLabel = error ? t("saveFeedback.syncError") : status === "connected"
    ? t("saveFeedback.syncConnected") : status === "connecting"
      ? t("saveFeedback.syncConnecting") : t("saveFeedback.syncDisconnected");
  const documentFailed = !!board?.document?.failed.length;
  const mirrorFailed = Object.entries(board ?? {}).some(
    ([key, resource]) => key !== "document" && resource.failed.length > 0,
  );
  // 펼친 메모는 저장이 잘못됐을 때만 띄운다 — 평소의 "저장됨" 줄은 글 위를 가린다.
  if (problemsOnly && phase !== "error" && !documentFailed && !mirrorFailed) return null;
  const inlineSaved = compactSaved && phase !== "error";
  const isQuiet =
    compactSaved &&
    (phase === "saved" || phase === "unknown") &&
    (!shared || (!error && status === "connected"));
  return (
    <div
      data-save-feedback
      data-quiet={isQuiet ? "true" : "false"}
      className={
        inlineSaved
          ? "flex min-w-0 items-center gap-1.5 bg-transparent px-0.5 py-0 text-[11px] tracking-[-0.01em] text-[var(--color-text-muted)]"
          : `flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-white/90 px-2 py-1 text-[11px] ${
              phase === "error" ? "text-[#c0392b]" : "text-text-soft"
            }`
      }
    >
      <span role="status" aria-live="polite" aria-atomic="true">
        {compactSaved && phase === "saved" && <span aria-hidden="true" className="sm:hidden">✓</span>}
        <span className={compactSaved && phase === "saved" ? "sr-only sm:not-sr-only" : undefined}>{localLabel}</span>
      </span>
      {documentFailed && <span>{t("saveFeedback.documentError")}</span>}
      {mirrorFailed && <span>{t("saveFeedback.mirrorError")}</span>}
      {phase === "error" && <button type="button" className="min-h-11 shrink-0 cursor-pointer rounded px-2 underline"
        onClick={() => void retryBoardSave(boardId)}>{t("saveFeedback.retry")}</button>}
      {shared && (
        <>
          {inlineSaved ? (
            <span aria-hidden="true" className="text-black/20">
              ·
            </span>
          ) : null}
          <span title={t("saveFeedback.serverUnconfirmed")}>{sharingLabel}</span>
        </>
      )}
    </div>
  );
}
