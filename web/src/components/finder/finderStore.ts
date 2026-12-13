/**
 * finder-folders N6: Finder 창의 열림·자리. 도크 폴더 도구와 B 키가 연다.
 * 창 안의 고른 폴더·항목은 창 컴포넌트가 들고 있다 — 닫으면 처음부터 다시 연다.
 */
import { create } from "zustand";

interface FinderState {
  open: boolean;
  /** 창 왼쪽 위(px). null 이면 화면 가운데에 놓는다. */
  position: { x: number; y: number } | null;
  /** N11: 열 때 먼저 보일 폴더(폴더 초대 수락 뒤). 창이 읽고 비운다. */
  startFolder: string | null;
  /** N11: openFinderAt 이 올린다. 창이 이 값을 key 로 다시 그려 startFolder 를 읽는다. */
  openSeq: number;
  openFinder: () => void;
  /** N11: 그 폴더를 고른 채로 연다. 아직 이 기기에 없으면 받아 온 뒤 그 폴더로 간다. */
  openFinderAt: (folderId: string) => void;
  closeFinder: () => void;
  toggleFinder: () => void;
  setPosition: (position: { x: number; y: number }) => void;
}

export const useFinder = create<FinderState>((set, get) => ({
  open: false,
  position: null,
  startFolder: null,
  openSeq: 0,
  openFinderAt: (folderId) => {
    set({ startFolder: folderId, openSeq: get().openSeq + 1 });
    get().openFinder();
  },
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

/**
 * N11: 폴더 초대 수락은 `/b/[id]` 가 아니라 홈으로 가서 Finder 를 그 폴더에서 연다.
 * 주소가 바뀌어도(`/` → 마지막 보드) 남게 sessionStorage 에 한 번 쓴다.
 */
const FINDER_OPEN_KEY = "moss.finder.openAt";

export function requestFinderOpen(folderId: string): void {
  try {
    sessionStorage.setItem(FINDER_OPEN_KEY, folderId);
  } catch {
    /* 저장소를 못 쓰면 Finder 를 손으로 연다 */
  }
}

/** 남긴 요청을 꺼내고 지운다. 없으면 null. */
export function takeFinderOpenRequest(): string | null {
  try {
    const id = sessionStorage.getItem(FINDER_OPEN_KEY);
    sessionStorage.removeItem(FINDER_OPEN_KEY);
    return id;
  } catch {
    return null;
  }
}
