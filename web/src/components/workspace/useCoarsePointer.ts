"use client";

import { useSyncExternalStore } from "react";

const coarseQuery = () => window.matchMedia?.("(pointer: coarse)");
const subscribe = (listener: () => void) => {
  const query = coarseQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
};

/** 주 입력이 손가락인 화면(아이패드·폰). 하이드레이션 첫 렌더는 마우스로 본다. */
export function useCoarsePointer() {
  return useSyncExternalStore(subscribe, () => coarseQuery()?.matches ?? false, () => false);
}
