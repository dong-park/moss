"use client";

import { useEffect } from "react";
import { useWorkspace } from "@/state/workspace";
import { createToolAtCenter, SHORTCUT_TOOLS } from "./dockTools";
import { isExpandable } from "./cards/_shared/expandable";

/** 단일 선택된 카드가 제목 편집 대상(확장 가능)이면 T를 양보한다(P1-2). */
function hasTitleEditTarget(
  store: ReturnType<typeof useWorkspace.getState>,
): boolean {
  if (store.selectedIds.length !== 1) return false;
  const card = store.cards.find((c) => c.id === store.selectedIds[0]);
  return !!card && isExpandable(card);
}

/** 펼치기 모달·템플릿 피커·삭제 다이얼로그가 열려 있으면 배치 모드를 켜지 않는다(P1-2). */
function isModalOpen(store: ReturnType<typeof useWorkspace.getState>): boolean {
  return (
    store.expandedCardId !== null ||
    store.templatePickerOpen ||
    store.deleteDialogBoardId !== null
  );
}

/**
 * 글로벌 단축키 — FEAT-capture AC-1.
 *
 * - Cmd/Ctrl + Shift + N : 마지막 사용한 도구로 화면 중앙에 카드 생성
 * - Cmd/Ctrl + 1 ~ 8     : 메모·할 일·링크·사진·텍스트·메모판·파일함·인덱스를 화면 중앙에 생성
 *                          (spec 030·moss/070 — 도크 버튼을 누른 것과 같다. SHORTCUT_TOOLS 순서)
 *
 * 텍스트 입력 중에는 발동하지 않는다 (예외: Cmd+Shift+N은 작성 흐름을 끊지 않게 항상 작동).
 * Cmd+1~8은 입력 중에 비활성 — 사용자가 숫자 입력하는 동안 카드가 튀어나오면 안 됨.
 */
export function useShortcuts(): void {
  useEffect(() => {
    const isTyping = () => {
      const el = document.activeElement as HTMLElement | null;
      return !!el?.matches("input, textarea, [contenteditable='true']");
    };

    const onDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const store = useWorkspace.getState();

      // FEAT-text-tool AC-2: T = 텍스트 배치 모드(1회성). 입력·편집·마카 든 동안엔 무시.
      // 선택된 제목 편집 대상(메모)이 있으면 T를 양보한다 — useCardFlowShortcuts의
      // "글자 키 → 제목 편집"이 이 키를 가져가야 하기 때문. 확대 모달·다이얼로그가
      // 열려 있을 때도 캔버스 배치 모드로 새지 않게 무시한다.
      if (!mod && !e.altKey && !e.shiftKey && (e.key === "t" || e.key === "T")) {
        if (isTyping() || store.editingId || store.heldTool) return;
        if (hasTitleEditTarget(store)) return;
        if (isModalOpen(store)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        store.armTextPlacement();
        return;
      }
      // 배치 모드 취소 — 캔버스의 Esc(선택 해제·상위 이동)보다 먼저 소비한다.
      if (e.key === "Escape" && store.textPlacementArmed) {
        if (isTyping()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        store.disarmTextPlacement();
        return;
      }

      if (!mod) return;

      // Cmd+Shift+N — 마지막 도구
      if (e.shiftKey && (e.key === "N" || e.key === "n")) {
        e.preventDefault();
        store.addCardAtViewportCenter(store.lastToolId);
        return;
      }

      // Cmd+1 ~ Cmd+8  ('1'=SHORTCUT_TOOLS[0] … '8'=[7] 인덱스). 9·0은 그대로 브라우저에 둔다.
      if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        if (isTyping() || store.editingId) return;
        const idx = Number(e.key) - 1;
        if (idx >= SHORTCUT_TOOLS.length) return;
        e.preventDefault();
        createToolAtCenter(SHORTCUT_TOOLS[idx]);
      }
    };

    window.addEventListener("keydown", onDown);
    return () => window.removeEventListener("keydown", onDown);
  }, []);
}
