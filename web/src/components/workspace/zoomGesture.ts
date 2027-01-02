/* ─ 확대 손짓(휠·핀치) 동안에는 줌에서 나온 스타일 값을 붙들어 둔다 ─
 * world 레이어의 --zoom-inv 가 바뀌면 하위 전체의 스타일을 다시 계산한다. 손짓 중에는 매 프레임이라
 * 카드가 많으면 끊긴다. 손짓을 보내는 쪽이 markZoomGesture() 를 부르고, 손짓 중에는 배율이 크게 벗어날 때만,
 * 멈추면 최종 배율로 한 번 맞춘다.
 * 부르지 않는 길(줌 막대·전체 보기·보드 전환)은 같은 렌더에서 바로 따라간다. */

import { useState } from "react";
import { create } from "zustand";

/** 마지막 손짓 뒤 이만큼 조용하면 멈춘 것으로 본다. */
export const ZOOM_SETTLE_MS = 150;
/** 손짓 중에도 붙든 배율에서 이만큼 벗어나면 맞춘다 — 제목·이름표가 이 비율 넘게 커져 잘리지 않게. */
export const ZOOM_RESYNC_RATIO = 1.15;

const useZoomGesture = create(() => ({ active: false }));
let timer: ReturnType<typeof setTimeout> | undefined;

/** 배율을 바꾸기 **전에** 부른다. */
export function markZoomGesture(): void {
  clearTimeout(timer);
  timer = setTimeout(() => useZoomGesture.setState({ active: false }), ZOOM_SETTLE_MS);
  if (!useZoomGesture.getState().active) useZoomGesture.setState({ active: true });
}

/** 손짓 중이면 마지막으로 맞춘 배율을(크게 벗어나면 지금 배율로 맞춘다), 아니면 지금 배율을 돌려준다. */
export function useSettledScale(scale: number): number {
  const active = useZoomGesture((s) => s.active);
  const [settled, setSettled] = useState(scale);
  if (active && Math.max(scale / settled, settled / scale) < ZOOM_RESYNC_RATIO) return settled;
  if (settled !== scale) setSettled(scale);
  return scale;
}
