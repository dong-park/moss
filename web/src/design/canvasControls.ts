import { layout } from "./tokens";

/** Two separate rows keep all controls reachable on phones, including landscape. */
export const canvasControls = { gap: 8, zoomHeight: 52, clearance: 12, touchTarget: 44 } as const;
export const compactControls = (width: number, height: number) =>
  width < layout.breakpoint.tablet || (width < layout.breakpoint.desktop && height <= 500);
/** 좁은 화면의 위 줄(캔버스 이름·계정)은 top 12px, 높이 44px 다. */
export const compactTopRowBottom = 12 + canvasControls.touchTarget;
/** 독·탭 줄이 쓰는 반투명 유리. 폰의 + 단추·캔버스 이름도 같은 결로 그린다. */
const glassBase = {
  background: "linear-gradient(rgba(255,255,255,0.86), rgba(255,255,255,0.7))",
  backdropFilter: "blur(24px) saturate(180%)",
  WebkitBackdropFilter: "blur(24px) saturate(180%)",
} as const;
const glassEdge = "inset 0 0 0 0.5px rgba(255,255,255,0.8), inset 0 1px 0 rgba(255,255,255,0.9), 0 0 0 0.5px rgba(0,0,0,0.12)";
export const glassDock = { ...glassBase, boxShadow: `${glassEdge}, 0 12px 36px rgba(20,30,60,0.16)` } as const;
export const glassBar = { ...glassBase, boxShadow: `${glassEdge}, 0 8px 24px rgba(20,30,60,0.12)` } as const;

export const zoomBottom = layout.dock.bottomMargin + layout.dock.height + canvasControls.gap;

export function canvasControlInsets(
  width: number,
  height: number,
  canvas?: { bottom: number },
  controls: readonly { top: number; bottom: number }[] = [],
) {
  const compact = compactControls(width, height);
  // 폰은 줌 바 없이 + 단추 한 줄만 아래에 있다.
  let bottom = compact ? layout.dock.bottomMargin + layout.dock.height + canvasControls.clearance : 96;
  // Measured positions include env(safe-area-inset-bottom) and canvas offsets.
  for (const rect of controls) {
    if (canvas && rect.bottom > rect.top && rect.top < canvas.bottom && rect.bottom > canvas.bottom - height) {
      bottom = Math.max(bottom, canvas.bottom - rect.top + canvasControls.clearance);
    }
  }
  return { top: compact ? compactTopRowBottom + canvasControls.clearance : 64, right: 24, bottom, left: 24 };
}
