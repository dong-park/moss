"use client";

import { create } from "zustand";
import { SYSTEM_BOARD_ID } from "./boardIds";

/**
 * finder-folders N7 — 헤더의 캔버스 탭 줄 상태.
 * 열린 탭(캔버스 id)과 순서, 마지막으로 고른 탭을 이 기기의 localStorage에 기억한다.
 * 서버나 다른 기기와 맞추지 않는다(spec/finder-folders.md "탭").
 */
export const CANVAS_TABS_KEY = "moss.canvasTabs.v1";

export interface CanvasTabsState {
  ids: string[];
  active: string | null;
}

const EMPTY: CanvasTabsState = { ids: [], active: null };

/** 탭을 연다. 없으면 끝에 붙이고, 그 탭을 마지막 탭으로 둔다. */
export function openTab(s: CanvasTabsState, id: string): CanvasTabsState {
  const ids = s.ids.includes(id) ? s.ids : [...s.ids, id];
  if (ids === s.ids && s.active === id) return s;
  return { ids, active: id };
}

/**
 * 탭을 닫는다. `next`는 닫은 뒤 열어야 할 캔버스다.
 * - 고른 탭을 닫으면 오른쪽 이웃, 없으면 왼쪽 이웃.
 * - 이웃은 보이는 탭(`isShown`)에서만 고른다. 지웠거나 아직 안 받은 캔버스 id는 저장에
 *   남아 있어도(공유 보드는 늦게 온다) 그리로 가지 않는다.
 * - 보이는 탭이 하나도 안 남으면 기본 캔버스(SYSTEM_BOARD_ID)를 연다.
 */
export function closeTab(
  s: CanvasTabsState,
  id: string,
  isShown: (id: string) => boolean = () => true,
): { state: CanvasTabsState; next: string } {
  const idx = s.ids.indexOf(id);
  const ids = s.ids.filter((x) => x !== id);
  const stay =
    s.active !== null && s.active !== id && ids.includes(s.active) && isShown(s.active)
      ? s.active
      : null;
  if (stay) return { state: { ids, active: stay }, next: stay };
  const from = Math.max(idx, 0);
  const right = ids.slice(from).find(isShown);
  const left = ids.slice(0, from).reverse().find(isShown);
  const next = right ?? left;
  if (next) return { state: { ids, active: next }, next };
  const withDefault = ids.includes(SYSTEM_BOARD_ID) ? ids : [...ids, SYSTEM_BOARD_ID];
  return {
    state: { ids: withDefault, active: SYSTEM_BOARD_ID },
    next: SYSTEM_BOARD_ID,
  };
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 저장된 탭 줄을 읽는다. 없거나 깨졌으면 빈 탭 줄이다. */
export function loadTabs(): CanvasTabsState {
  const raw = storage()?.getItem(CANVAS_TABS_KEY);
  if (!raw) return EMPTY;
  try {
    const parsed = JSON.parse(raw) as { ids?: unknown; active?: unknown };
    const ids = Array.isArray(parsed.ids)
      ? [...new Set(parsed.ids.filter((x): x is string => typeof x === "string" && x !== ""))]
      : [];
    const active =
      typeof parsed.active === "string" && ids.includes(parsed.active)
        ? parsed.active
        : null;
    return { ids, active };
  } catch {
    return EMPTY;
  }
}

function saveTabs(s: CanvasTabsState): void {
  try {
    storage()?.setItem(CANVAS_TABS_KEY, JSON.stringify({ ids: s.ids, active: s.active }));
  } catch {
    // 저장이 막혀도(사생활 보호 모드 등) 탭 줄은 이번 세션 동안 돈다.
  }
}

interface CanvasTabsStore extends CanvasTabsState {
  open: (id: string) => void;
  /** 탭을 닫고 이어서 열 캔버스 id를 돌려준다. 이웃은 `isShown`이 참인 탭에서만 고른다. */
  close: (id: string, isShown?: (id: string) => boolean) => string;
}

export const useCanvasTabs = create<CanvasTabsStore>((set, get) => ({
  ...loadTabs(),
  open: (id) => {
    const cur = { ids: get().ids, active: get().active };
    const next = openTab(cur, id);
    if (next === cur || (next.ids === cur.ids && next.active === cur.active)) return;
    set(next);
    saveTabs(next);
  },
  close: (id, isShown) => {
    const { state, next } = closeTab({ ids: get().ids, active: get().active }, id, isShown);
    set(state);
    saveTabs(state);
    return next;
  },
}));
