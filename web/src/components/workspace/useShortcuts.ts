"use client";

import { useEffect } from "react";
import { useWorkspace } from "@/state/workspace";
import { createToolAtCenter, toolForCode } from "./dockTools";
import { isExpandable } from "./cards/_shared/expandable";

/** 단일 선택된 카드가 제목 편집 대상(확장 가능)이면 글자 키를 양보한다(P1-2). */
function hasTitleEditTarget(
  store: ReturnType<typeof useWorkspace.getState>,
): boolean {
  if (store.selectedIds.length !== 1) return false;
  const card = store.cards.find((c) => c.id === store.selectedIds[0]);
  return !!card && isExpandable(card);
}

/** 펼치기 모달·템플릿 피커·삭제 다이얼로그가 열려 있으면 도구 키로 카드를 만들지 않는다(P1-2). */
function isModalOpen(store: ReturnType<typeof useWorkspace.getState>): boolean {
  return (
    store.expandedCardId !== null ||
    store.templatePickerOpen ||
    store.deleteDialogBoardId !== null
  );
}

/**
 * 글로벌 단축키 — FEAT-capture AC-1, moss/110.
 *
 * - Cmd/Ctrl + Shift + N : 마지막 사용한 도구로 화면 중앙에 카드 생성
 * - 글자 키 하나(수식키 없음) : 도크 도구를 화면 가운데에 만든다. 도크 버튼을 누른 것과 같다.
 *   M 메모 · D 할 일 · L 링크 · P 사진 · T 텍스트 · F 메모판 · B 파일함 (dockTools.TOOL_KEYS)
 *   `event.code`(자판 위치)로 읽어 한글 자판에서도 같다.
 *
 * ⌘1~7은 받지 않는다 — Chrome 맥이 탭 전환에 써서 페이지에 오지 않는다(moss/110).
 * 글자 키는 입력칸·메모 편집·조합 중·모달·마카를 든 동안·고른 메모가 있을 때(제목 편집 몫) 양보한다.
 * Cmd+Shift+N은 작성 흐름을 끊지 않게 입력 중에도 작동한다.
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

      // moss/110: 도구 글자 키. 수식키가 하나라도 있으면 브라우저·다른 단축키 몫이다.
      if (!mod && !e.altKey && !e.shiftKey) {
        const tool = toolForCode(e.code);
        if (tool) {
          if (e.isComposing || e.repeat) return;
          if (isTyping() || store.editingId || store.heldTool) return;
          // 고른 메모 한 장 — useCardFlowShortcuts 의 「글자 키 → 제목 편집」이 가져간다.
          if (hasTitleEditTarget(store)) return;
          if (isModalOpen(store)) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          if (store.textPlacementArmed) store.disarmTextPlacement();
          createToolAtCenter(tool);
          return;
        }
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
      }
    };

    window.addEventListener("keydown", onDown);
    return () => window.removeEventListener("keydown", onDown);
  }, []);
}
