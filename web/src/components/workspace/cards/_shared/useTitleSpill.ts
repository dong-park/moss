"use client";

import { useMemo } from "react";
import { useWorkspace } from "@/state/workspace";

/** 제목 칸이 80자를 넘긴 글을 본문으로 넘기는 길. 숫자는 칸에 둘 커서 자리, null 은 「할 일 없음」이다. */
export interface TitleSpill {
  overflows: (raw: string, caret: number) => boolean;
  type: (raw: string, caret: number, bulk: boolean) => number | null;
  step: (redo: boolean) => number | null;
}

export function useTitleSpill(cardId: string): TitleSpill {
  return useMemo(
    () => ({
      overflows: (raw, caret) => useWorkspace.getState().titleOverflows(cardId, raw, caret),
      type: (raw, caret, bulk) => useWorkspace.getState().spillTitle(cardId, raw, { caret, bulk }),
      step: (redo) => useWorkspace.getState().stepTitleSpill(cardId, redo),
    }),
    [cardId],
  );
}
