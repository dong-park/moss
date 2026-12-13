/**
 * finder-folders N6: Finder 창의 열림·자리. 도크 폴더 도구와 B 키가 연다.
 * 창 안의 고른 폴더·항목은 창 컴포넌트가 들고 있다 — 닫으면 처음부터 다시 연다.
 */
import { create } from "zustand";

interface FinderState {
  open: boolean;
  /** 창 왼쪽 위(px). null 이면 화면 가운데에 놓는다. */
  position: { x: number; y: number } | null;
  openFinder: () => void;
  closeFinder: () => void;
  toggleFinder: () => void;
  setPosition: (position: { x: number; y: number }) => void;
}

export const useFinder = create<FinderState>((set, get) => ({
  open: false,
  position: null,
  openFinder: () => {
    if (get().open) return;
    set({ open: true });
    // 설계 「목록 받기」: 다른 멤버가 공유 폴더를 정리한 결과는 Finder 를 열 때 다시 받는다(N5).
    void import("@/state/membership")
      .then((m) => m.syncMyBoards())
      .catch(() => {
        /* 로그인 안 함·오프라인 — 이 기기 목록으로 연다 */
      });
  },
  closeFinder: () => set({ open: false }),
  toggleFinder: () => (get().open ? get().closeFinder() : get().openFinder()),
  setPosition: (position) => set({ position }),
}));
