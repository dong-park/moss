/* ─ 확대·축소가 멈추면 world 레이어를 한 번 다시 래스터하게 한다 ─
 * will-change: transform 인 층은 배율이 바뀌어도 크롬이 예전 배율로 그린 조각을 늘려 써 글씨가 흐려질 수 있다.
 * 힌트를 두 프레임만 opacity 로 바꿨다 되돌리면 지금 배율로 다시 그린다. 층은 계속 합성된 채라 깜빡이지 않는다.
 * 배율이 바뀔 때만 돌고, 판 밀기에는 돌지 않는다. WebKit 은 연결선·벽 획 층을 나누지 않으므로 필요 없다. */

import { useEffect, useRef, type RefObject } from "react";
import { isWebKit } from "./webkit";

/** world 레이어의 평소 will-change. */
export const WORLD_WILL_CHANGE = "transform, opacity";
/** 마지막 배율 변화 뒤 이만큼 조용하면 다시 그린다. 확대 손짓의 값 맞춤(150ms)보다 뒤다. */
export const RERASTER_DELAY_MS = 200;

export function useRerasterAfterZoom(ref: RefObject<HTMLElement | null>, scale: number): void {
  const mounted = useRef(scale);
  const changed = useRef(false);
  useEffect(() => {
    if (!changed.current && mounted.current === scale) return; // 처음 그릴 때
    changed.current = true;
    const el = ref.current;
    if (!el || isWebKit()) return;
    let frame = 0;
    const timer = setTimeout(() => {
      el.style.willChange = "opacity";
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          el.style.willChange = WORLD_WILL_CHANGE;
        });
      });
    }, RERASTER_DELAY_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      el.style.willChange = WORLD_WILL_CHANGE;
    };
  }, [ref, scale]);
}
