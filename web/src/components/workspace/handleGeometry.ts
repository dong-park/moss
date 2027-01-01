import type { ConnectionSide } from "@/state/db/schema";
import type { ResizeDirection } from "./cardSizing";

/**
 * 카드 둘레의 잡는 칸 좌표 — 크기 조절 칸(ResizeHandles)과 연결점 칸(ConnectionHandles)이
 * 같은 숫자를 쓴다. 연결점 칸은 크기 조절 칸 안쪽에 둬서 두 칸이 겹치지 않는다(spec 020).
 * 단위는 월드 px(카드 좌표)다.
 */
export const CORNER_HIT = 20;
export const EDGE_HIT_THICKNESS = 16;
export const CORNER_OUTSET = CORNER_HIT / 2;
export const EDGE_OUTSET = EDGE_HIT_THICKNESS / 2;

/** 연결점 칸 한 변의 길이(정사각). */
export const DOT_HIT = 20;
/** 변에서 카드 안쪽으로 연결점 동그라미 중심까지 거리. 크기 조절 칸(변에서 안쪽 EDGE_OUTSET)과 겹치지 않는다. */
export const DOT_INSET = EDGE_OUTSET + DOT_HIT / 2;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 카드 안 절대 위치 스타일(카드 왼쪽 위 기준). right/bottom 은 카드 변에서 잰다. */
export interface HitStyle {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  width?: number;
  height?: number;
}

const EDGE: Record<"n" | "s" | "e" | "w", HitStyle> = {
  n: { left: 0, right: 0, top: -EDGE_OUTSET, height: EDGE_HIT_THICKNESS },
  s: { left: 0, right: 0, bottom: -EDGE_OUTSET, height: EDGE_HIT_THICKNESS },
  e: { top: 0, bottom: 0, right: -EDGE_OUTSET, width: EDGE_HIT_THICKNESS },
  w: { top: 0, bottom: 0, left: -EDGE_OUTSET, width: EDGE_HIT_THICKNESS },
};

const CORNER: Record<"nw" | "ne" | "se" | "sw", HitStyle> = {
  nw: { left: -CORNER_OUTSET, top: -CORNER_OUTSET, width: CORNER_HIT, height: CORNER_HIT },
  ne: { right: -CORNER_OUTSET, top: -CORNER_OUTSET, width: CORNER_HIT, height: CORNER_HIT },
  se: { right: -CORNER_OUTSET, bottom: -CORNER_OUTSET, width: CORNER_HIT, height: CORNER_HIT },
  sw: { left: -CORNER_OUTSET, bottom: -CORNER_OUTSET, width: CORNER_HIT, height: CORNER_HIT },
};

/** 데스크톱 크기 조절 칸 스타일. 변은 길이 전체, 모서리는 정사각. */
export function resizeHitStyle(dir: ResizeDirection): HitStyle {
  return dir.length === 1 ? EDGE[dir as keyof typeof EDGE] : CORNER[dir as keyof typeof CORNER];
}

/** HitStyle 을 카드 크기 w×h 에서 카드 기준 상자로 푼다. */
export function resolveHitStyle(s: HitStyle, w: number, h: number): Box {
  const width = s.width ?? w - (s.left ?? 0) - (s.right ?? 0);
  const height = s.height ?? h - (s.top ?? 0) - (s.bottom ?? 0);
  const left = s.left ?? w - (s.right ?? 0) - width;
  const top = s.top ?? h - (s.bottom ?? 0) - height;
  return { left, top, width, height };
}

/**
 * 변 가운데에서 카드 안쪽으로 DOT_INSET 들어온 연결점 칸 — 카드 기준 상자.
 * leftOutside 면 왼쪽 칸만 카드 밖(모서리 크기 조절 칸 바깥)에 둔다 — 할 일의 체크 상자를 덮지 않는다.
 */
export function dotHitBox(side: ConnectionSide, w: number, h: number, leftOutside = false): Box {
  const half = DOT_HIT / 2;
  const leftCx = leftOutside ? -(CORNER_OUTSET + half) : DOT_INSET;
  const cx = side === "left" ? leftCx : side === "right" ? w - DOT_INSET : w / 2;
  const cy = side === "top" ? DOT_INSET : side === "bottom" ? h - DOT_INSET : h / 2;
  return { left: cx - half, top: cy - half, width: DOT_HIT, height: DOT_HIT };
}

/** 두 상자가 넓이를 갖고 겹치는가(변만 닿으면 겹침이 아니다). */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}
