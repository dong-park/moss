import { useEffect, type RefObject } from "react";

/**
 * 손가락 한 개로 상자를 스크롤한다. touch-action으로 브라우저에 넘기면 사파리가 펜 획까지 스크롤로
 * 가져갈 수 있어, touch-action: none을 둔 채 직접 옮긴다. 펜·마우스는 건드리지 않는다.
 */
export function useFingerScroll(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let finger: { id: number; x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      if (e.pointerType === "touch" && !finger) finger = { id: e.pointerId, x: e.clientX, y: e.clientY };
    };
    const move = (e: PointerEvent) => {
      if (finger?.id !== e.pointerId) return;
      el.scrollLeft -= e.clientX - finger.x;
      el.scrollTop -= e.clientY - finger.y;
      finger = { id: e.pointerId, x: e.clientX, y: e.clientY };
    };
    const end = (e: PointerEvent) => { if (finger?.id === e.pointerId) finger = null; };
    el.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [ref, enabled]);
}
