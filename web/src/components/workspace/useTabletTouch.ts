"use client";

import { useSyncExternalStore } from "react";
import { isPhoneViewport } from "@/state/marker/heldTool";
import { useCoarsePointer } from "./useCoarsePointer";

const subscribe = (listener: () => void) => {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
};

/** 아이패드 — 손가락이 주 입력이고 짧은 변이 휴대폰보다 긴 화면. */
export function useTabletTouch() {
  const coarse = useCoarsePointer();
  const phone = useSyncExternalStore(subscribe, isPhoneViewport, () => false);
  return coarse && !phone;
}
