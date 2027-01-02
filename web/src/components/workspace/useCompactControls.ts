"use client";

import { useEffect, useState } from "react";
import { compactControls } from "@/design/canvasControls";
import { layout } from "@/design/tokens";
import { isPhoneSize } from "@/state/marker/heldTool";

/** Match the dock and zoom rows without reading window during hydration. */
export function useCompactControls() {
  return useControlLayout(compactControls);
}

/** The full dock and the additional overview button need separate rows on tablets. */
export function useStackedZoomControls() {
  return useControlLayout(stackedZoom);
}

/** moss/180: 손가락 화면은 단추가 44 라 1024~1439px 에서도 줌 막대가 도크 옆에 들어가지 않는다. */
export const zoomNeedsOwnRow = (width: number, coarse: boolean) =>
  width < layout.breakpoint.desktop || (coarse && width < layout.breakpoint.wide);

const stackedZoom = (width: number) =>
  zoomNeedsOwnRow(width, window.matchMedia?.("(pointer: coarse)").matches ?? false);

const tabletTouch = (width: number, height: number) =>
  !isPhoneSize(width, height) && (window.matchMedia?.("(pointer: coarse)").matches ?? false);

/** 아이패드 — 손가락이 주 입력이고 짧은 변이 휴대폰보다 긴 화면. */
export function useTabletTouch() {
  return useControlLayout(tabletTouch);
}

function useControlLayout(matches: (width: number, height: number) => boolean) {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const resize = () => setCompact(matches(window.innerWidth, window.innerHeight));
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [matches]);
  return compact;
}
