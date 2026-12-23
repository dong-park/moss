"use client";

import { useEffect } from "react";
import { useT } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { systemBoardName, useAccountName } from "@/state/systemBoardName";
import { useWorkspace } from "@/state/workspace";

/** 브라우저 탭 제목: "보드 이름 · 두다 메모". 보드를 떠나면 앱 이름만 남긴다. */
export function BoardDocumentTitle({ boardId }: { boardId: string }) {
  const t = useT();
  const boards = useWorkspace((s) => s.boards);
  const accountName = useAccountName();
  const app = t("meta.title");
  const board = boards.find((b) => b.id === boardId);
  const name =
    boardId === SYSTEM_BOARD_ID
      ? systemBoardName(boards, t, accountName)
      : board
        ? board.name.trim() || t("workspace.boardPicker.unnamed")
        : "";
  const title = name ? `${name} · ${app}` : app;

  useEffect(() => {
    document.title = title;
    return () => {
      document.title = app;
    };
  }, [title, app]);

  return null;
}
