import type { BoardRect } from "./wallStrokeHit";

/* 고른 벽 획 늘이기 — 손잡이를 끈 만큼 점의 가로·세로 배율을 정한다.
 * 굵기는 바꾸지 않는다(2026-12-17 사용자 결정). 반대편 변이 기준점이라 그 변은 제자리다. */

export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** 늘이고 줄여도 이보다 좁아지지 않는다(보드 단위) — 뒤집히거나 한 점으로 뭉개지지 않는다. */
export const MIN_RESIZE_SPAN = 4;

/** 이보다 납작한 축은 늘릴 수 없다 — 곧은 가로선의 세로처럼 배율이 정해지지 않는다. */
const FLAT_SPAN = 0.5;

export interface StrokeScale {
  sx: number;
  sy: number;
  /** 기준점(보드 좌표) — 배율을 곱해도 이 점은 움직이지 않는다. */
  ox: number;
  oy: number;
}

/** 점만으로 잰 경계(굵기 제외). 배율은 이 경계로 잰다. */
export function pointBounds(strokes: readonly { points: readonly { x: number; y: number }[] }[]): BoardRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const s of strokes) {
    for (const p of s.points) {
      if (p.x < left) left = p.x;
      if (p.x > right) right = p.x;
      if (p.y < top) top = p.y;
      if (p.y > bottom) bottom = p.y;
    }
  }
  return left === Infinity ? null : { left, top, right, bottom };
}

function axis(lo: number, hi: number, moveLo: boolean, moveHi: boolean, d: number): { s: number; o: number } {
  const span = hi - lo;
  if ((!moveLo && !moveHi) || span < FLAT_SPAN) return { s: 1, o: lo };
  const next = Math.max(MIN_RESIZE_SPAN, moveHi ? span + d : span - d);
  return { s: next / span, o: moveHi ? lo : hi };
}

/** 손잡이를 (dx, dy) 보드 단위만큼 끌었을 때의 배율. keepRatio면 모서리는 모양을 지킨다. */
export function resizeScale(bounds: BoardRect, handle: ResizeHandle, dx: number, dy: number, keepRatio = false): StrokeScale {
  const x = axis(bounds.left, bounds.right, handle.includes("w"), handle.includes("e"), dx);
  const y = axis(bounds.top, bounds.bottom, handle.includes("n"), handle.includes("s"), dy);
  let { s: sx } = x;
  let { s: sy } = y;
  const corner = handle.length === 2;
  if (keepRatio && corner && bounds.right - bounds.left >= FLAT_SPAN && bounds.bottom - bounds.top >= FLAT_SPAN) {
    const s = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
    sx = s;
    sy = s;
  }
  return { sx, sy, ox: x.o, oy: y.o };
}

export function scalePoint(p: { x: number; y: number }, k: StrokeScale): { x: number; y: number } {
  return { x: k.ox + (p.x - k.ox) * k.sx, y: k.oy + (p.y - k.oy) * k.sy };
}
