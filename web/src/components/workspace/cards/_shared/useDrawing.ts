"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { HandwritingPoint } from "@/state/cardContent";
import { registerBoardLeave } from "@/state/editFlush";
import { canPointerDraw, isPalmTouch, startPenWriting } from "@/state/marker/penInput";
import {
  DEFAULT_MARKER_COLOR,
  DEFAULT_MARKER_WIDTH,
  type MarkerColor,
  type MarkerWidth,
} from "@/state/marker/tokens";
import { InkCurve, inkPointAt } from "./inkCurve";

/* ─────────────────────────────────────────────────────────────
 * FEAT-pen-drawing-engine / wall-marker n3 — 단일 드로잉 코어 엔진 (hook).
 *
 * 메모 overlay(DrawingLayer)·handwriting 카드·벽(보드 좌표)·기운 포스트잇(자기 좌표)이
 * 모두 이 엔진 하나를 쓴다. 갈래별로 복제하지 않는다 — 펜 버그는 여기 한 곳만 고친다.
 *
 * 책임:
 *  - 포인터 → draft 누적, 끝나면 확정 획(onCommit) 또는 지우기 결과(onErase)를 밖에 알린다.
 *  - 좌표 변환(toLocal)은 밖에서 받는다. 기본값은 SVG 박스 기준 1:1 상대 픽셀이다.
 *  - 천(eraser)은 문지른 부분만 지운다 — 획을 잘라 남은 조각을 새 획으로 낸다([[eraseArea]]).
 *  - 두 번째 포인터가 닿으면 그리던 획을 버리고 onCancel을 부른다(줌·팬으로 넘기기 위해
 *    그 이벤트는 가로채지 않는다).
 * 비책임(호출측 소유): 색·굵기 선택, 저장, undo/redo, 키보드, 렌더.
 *
 * A1: 호출측 콜백은 setState 업데이터 "밖"(이벤트 핸들러 본문)에서 부른다 — render 단계
 *     cross-component setState("Cannot update a component while rendering") 경고를 피한다.
 * D2: 탭(점 1개)도 저장한다. 둥근 linecap이 점으로 보이도록 같은 점 2개(0-길이 세그먼트)로 낸다.
 * ───────────────────────────────────────────────────────────── */

export type DrawingTool = "pen" | "eraser";

/** 펜 굵기 한계·기본값 — 메모 overlay·handwriting 공통 단일 소스. */
export const PEN_MIN_WIDTH = 1;
export const PEN_MAX_WIDTH = 12;
export const PEN_DEFAULT_WIDTH = 1.5;

/** 지우개 근접 판정 임계 (px). */
export const ERASER_THRESHOLD = 8;

/**
 * 확정할 때 이전 점과 이 거리(저장 좌표 단위) 미만인 점은 건너뛴다 — 보이는 모양은 같고
 * 저장·동기화되는 점이 줄어든다. 가장 작은 마카 굵기(2)의 절반보다 작아 눈에 안 띈다.
 */
export const MIN_POINT_DISTANCE = 0.75;

/** 직전에 남긴 점에서 `minDistance` 미만인 점을 건너뛴다. 첫 점과 끝 점은 반드시 남는다. */
export function dropNearPoints(
  points: readonly HandwritingPoint[],
  minDistance: number = MIN_POINT_DISTANCE,
): HandwritingPoint[] {
  if (points.length <= 2) return [...points];
  const min2 = minDistance * minDistance;
  const out: HandwritingPoint[] = [points[0]];
  let last = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const dx = p.x - last.x;
    const dy = p.y - last.y;
    if (dx * dx + dy * dy >= min2) {
      out.push(p);
      last = p;
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

/** 확정할 때 점을 빼도 되는 어긋남 — 그은 화면의 px. 저장 좌표로는 배율에 따라 달라진다. */
const SHAPE_TOLERANCE_PX = 0.35;
/** 좌표를 정수로만 주는 기기의 기준 — 반올림으로 생긴 계단을 모양으로 남기지 않는다. */
const COARSE_TOLERANCE_PX = 0.8;
/** 저장 좌표는 0.1 단위로 반올림된다 — 어긋남 기준을 이보다 작게 잡아도 얻는 게 없다. */
const MIN_SHAPE_TOLERANCE = 0.15;
/** 점을 빼더라도 남은 점 사이는 이보다 벌어지지 않는다 — 곧은 획을 잘라도 모양이 남게 한다. */
const MAX_THIN_GAP = 10;
/** 정수 좌표는 점이 가까울수록 반올림에 흔들린다 — 더 성기게 남긴다. */
const MAX_COARSE_GAP = 16;

function distToSegmentSq(p: HandwritingPoint, a: HandwritingPoint, b: HandwritingPoint): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  const dx = p.x - (a.x + abx * t);
  const dy = p.y - (a.y + aby * t);
  return dx * dx + dy * dy;
}

/**
 * 저장할 점을 고른다. 가까운 점을 뺀 뒤([[dropNearPoints]]), 앞뒤로 남은 점을 잇는 선에서 거의
 * 벗어나지 않는 점을 더 뺀다. 이미 `MAX_THIN_GAP`보다 성긴 점은 그대로 둔다. 쓰는 중인 선도
 * 이 점으로 그리므로 펜을 떼는 순간 모양이 바뀌지 않는다.
 *
 * @param unitsPerPx 그리는 화면의 1px이 저장 좌표로 얼마인가(줌 50%면 2).
 * @param coarse 화면 좌표가 모두 정수로 왔는가.
 */
export function thinStroke(
  points: readonly HandwritingPoint[],
  unitsPerPx = 1,
  coarse = false,
): HandwritingPoint[] {
  const src = dropNearPoints(points);
  if (src.length <= 2) return src;
  const tol = Math.max(MIN_SHAPE_TOLERANCE, (coarse ? COARSE_TOLERANCE_PX : SHAPE_TOLERANCE_PX) * unitsPerPx);
  const tol2 = tol * tol;
  const gap = (coarse ? MAX_COARSE_GAP : MAX_THIN_GAP) * Math.max(1, unitsPerPx);
  const out: HandwritingPoint[] = [src[0]];
  let anchor = 0;
  for (let i = 2; i < src.length; i++) {
    const a = src[anchor];
    let keep = Math.hypot(src[i].x - a.x, src[i].y - a.y) > gap;
    for (let j = anchor + 1; j < i && !keep; j++) keep = distToSegmentSq(src[j], a, src[i]) > tol2;
    if (keep) {
      anchor = i - 1;
      out.push(src[anchor]);
    }
  }
  out.push(src[src.length - 1]);
  return out;
}

/** 엔진이 다루는 확정 획. 벽 획(WallStroke)·포스트잇 획 모두 이 모양으로 맞춰 넘긴다. */
export interface DrawingStroke {
  id: string;
  points: HandwritingPoint[];
  color: MarkerColor;
  width: MarkerWidth;
}

/** 방금 그은 획 — id는 저장하는 쪽이 정한다. */
export interface NewDrawingStroke {
  points: HandwritingPoint[];
  color: MarkerColor;
  width: MarkerWidth;
}

/** 지우개가 남긴 조각 — 어느 획에서 나왔는지(`sourceId`) 안다. 쌓임 순서를 이어받는 데 쓴다. */
export interface ErasePiece extends DrawingStroke {
  sourceId: string;
}

export interface EraseResult {
  /** 문지른 자리에 닿은 획의 id. 통째로 지워졌든 잘렸든 원본은 여기 든다. */
  removedIds: string[];
  /** 잘리고 남은 조각 — 원본 색·굵기를 이어받고 새 id를 받는다. */
  added: ErasePiece[];
}

/** path A·B가 시각적으로 교차하는지 간이 판정 — 점 단위 근접 검사. */
export function pathsIntersect(
  a: HandwritingPoint[],
  b: HandwritingPoint[],
  threshold: number = ERASER_THRESHOLD,
): boolean {
  const t2 = threshold * threshold;
  for (const pa of a) {
    for (const pb of b) {
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      if (dx * dx + dy * dy <= t2) return true;
    }
  }
  return false;
}

let pieceSeq = 0;
/** 새 획·조각의 id — 엔진 호출측(포스트잇 overlay)이 새 획에 싣는다. */
export function newPieceId(): string {
  pieceSeq += 1;
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `piece-${rand}-${pieceSeq}`;
}

/**
 * 선분 하나에서 만드는 판정용 표본 수의 상한. 점이 아주 성긴 직선(또는 원격이 넣은 거대 좌표)이
 * 표본을 수십만 개 만들어 탭을 멈추게 하지 못하게 한다. 보드 좌표 한계(BOARD_COORD_MAX)
 * 안의 정상 획은 이 상한에 걸리지 않는다.
 */
const MAX_SAMPLES_PER_SEGMENT = 2048;

/** 이 상자 안의 점이 닦은 경로에 닿을 수도 있나. */
type Reachable = (minX: number, minY: number, maxX: number, maxY: number) => boolean;

/** 경계 상자(닦은 경로 + 반경). 이 상자와 겹치지 않는 선분은 닿을 수 없다. */
interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * 획을 보이는 곡선([[InkCurve]])을 따라 radius/2 안팎의 간격으로 짚어 가며, 닿지 않은 구간만
 * 점 배열로 돌려준다. 어디에도 안 닿으면 null이다. 점이 성긴 획도 문지른 만큼만 잘린다.
 *
 * 유한하지 않은 좌표의 점은 버린다(원격 입력). 마디당 짚는 수에는 상한이 있다. 곡선은 닿을 수
 * 있는 마디에서만 구한다.
 */
function cutStroke(
  points: readonly HandwritingPoint[],
  radius: number,
  { touches, reachable }: ReturnType<typeof buildWipeIndex>,
): HandwritingPoint[][] | null {
  const curve = new InkCurve(points);
  const p = curve.points;
  if (p.length === 0) return null;
  const at = inkPointAt;
  const step = Math.max(radius / 2, 0.5);
  const step2 = step * step;
  const pieces: HandwritingPoint[][] = [];
  let hit = false;
  // 지금 구간 — 획의 점 from..to와, 그 앞뒤에서 마디 중간을 짚은 자리(조각의 끝이 된다).
  let from = 0;
  let to = -1;
  let head: HandwritingPoint | null = null;
  let tail: HandwritingPoint | null = null;
  let count = 0;
  const flush = () => {
    if (count >= 2) {
      const piece: HandwritingPoint[] = head ? [head] : [];
      for (let k = from; k <= to; k++) piece.push({ x: p[k].x, y: p[k].y });
      if (tail) piece.push(tail);
      pieces.push(piece);
    }
    count = 0;
    head = null;
    tail = null;
  };
  for (let i = 0; i < p.length; i++) {
    const b = p[i];
    if (i > 0) {
      const a = p[i - 1];
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.y - a.y);
      const len2 = dx * dx + dy * dy;
      // 곡선은 이은 선에서 옆으로 마디 길이의 절반, 앞뒤로 15%까지만 벗어난다. 그래도 못 닿으면 안쪽은
      // 볼 필요가 없다.
      const bx = dy * 0.5 + dx * 0.15;
      const by = dx * 0.5 + dy * 0.15;
      if (
        len2 > step2 &&
        reachable(
          Math.min(a.x, b.x) - bx,
          Math.min(a.y, b.y) - by,
          Math.max(a.x, b.x) + bx,
          Math.max(a.y, b.y) + by,
        )
      ) {
        const s = curve.segment(i - 1);
        const n = Math.min(Math.ceil(Math.sqrt(len2) / step), MAX_SAMPLES_PER_SEGMENT);
        for (let k = 1; k < n; k++) {
          const q = at(s, k / n);
          if (touches(q.x, q.y)) {
            hit = true;
            flush();
          } else {
            if (count === 0) {
              head = q;
              from = i;
              to = i - 1;
            } else tail = q;
            count++;
          }
        }
      }
    }
    if (touches(b.x, b.y)) {
      hit = true;
      flush();
    } else {
      if (count === 0) from = i;
      to = i;
      tail = null;
      count++;
    }
  }
  if (!hit) return null;
  flush();
  return pieces;
}

/**
 * 닦은 경로를 솎는다 — 직전에 남긴 점에서 radius/2 이상 움직인 점만 남긴다(끝 점은 반드시).
 * 포인터 이동 이벤트는 점이 촘촘해서, 그대로 두면 선분 수만 늘고 지우는 범위는 같다.
 * 유한하지 않은 점은 버린다.
 */
function thinWipe(path: readonly HandwritingPoint[], radius: number): HandwritingPoint[] {
  const minStep = Math.max(radius / 2, 0.5);
  const minStep2 = minStep * minStep;
  const out: HandwritingPoint[] = [];
  let last: HandwritingPoint | null = null;
  let tail: HandwritingPoint | null = null;
  for (const p of path) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const pt = { x: p.x, y: p.y };
    tail = pt;
    if (last === null) {
      out.push(pt);
      last = pt;
      continue;
    }
    const dx = pt.x - last.x;
    const dy = pt.y - last.y;
    if (dx * dx + dy * dy >= minStep2) {
      out.push(pt);
      last = pt;
    }
  }
  if (tail !== null && last !== tail) out.push(tail);
  return out;
}

/** 한 선분의 경계 상자가 이만큼 넘는 칸을 덮으면 격자에 넣지 않고 매번 검사한다. */
const MAX_CELLS_PER_WIPE_SEGMENT = 256;
/** 격자 칸 수 상한 — 경로가 아주 넓으면 칸을 키운다(후보가 늘 뿐 결과는 같다). */
const MAX_GRID_CELLS = 250_000;

/**
 * 닦은 경로의 선분을 격자에 넣어 둔다. 표본 하나는 자기 칸의 선분만 검사하면 된다 — 선분은
 * 반경만큼 부풀린 상자가 닿는 모든 칸에 들어 있기 때문이다. 격자 밖의 점은 경로에서 반경
 * 넘게 떨어져 있어 닿을 수 없다.
 */
function buildWipeIndex(wipe: readonly HandwritingPoint[], radius: number) {
  const r2 = radius * radius;
  const segs: number[] = []; // ax, ay, bx, by를 이어 붙인다
  if (wipe.length === 1) segs.push(wipe[0].x, wipe[0].y, wipe[0].x, wipe[0].y);
  for (let i = 0; i + 1 < wipe.length; i++) {
    segs.push(wipe[i].x, wipe[i].y, wipe[i + 1].x, wipe[i + 1].y);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of wipe) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const originX = minX - radius;
  const originY = minY - radius;
  const width = maxX - minX + radius * 2;
  const height = maxY - minY + radius * 2;
  let cell = Math.max(radius, 1);
  if ((width / cell + 1) * (height / cell + 1) > MAX_GRID_CELLS) {
    cell = Math.max(cell, Math.sqrt((width * height) / MAX_GRID_CELLS) * 1.05);
  }
  const cols = Math.floor(width / cell) + 1;
  const rows = Math.floor(height / cell) + 1;

  const cells: Array<number[] | undefined> = new Array(cols * rows);
  const wide: number[] = [];
  for (let i = 0; i < segs.length; i += 4) {
    const cx0 = Math.floor((Math.min(segs[i], segs[i + 2]) - radius - originX) / cell);
    const cx1 = Math.floor((Math.max(segs[i], segs[i + 2]) + radius - originX) / cell);
    const cy0 = Math.floor((Math.min(segs[i + 1], segs[i + 3]) - radius - originY) / cell);
    const cy1 = Math.floor((Math.max(segs[i + 1], segs[i + 3]) + radius - originY) / cell);
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_CELLS_PER_WIPE_SEGMENT) {
      wide.push(i);
      continue;
    }
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const k = cy * cols + cx;
        const list = cells[k];
        if (list) list.push(i);
        else cells[k] = [i];
      }
    }
  }
  const segHit = (i: number, px: number, py: number): boolean => {
    const ax = segs[i];
    const ay = segs[i + 1];
    const abx = segs[i + 2] - ax;
    const aby = segs[i + 3] - ay;
    const len2 = abx * abx + aby * aby;
    let t = len2 === 0 ? 0 : ((px - ax) * abx + (py - ay) * aby) / len2;
    t = Math.max(0, Math.min(1, t));
    const dx = px - (ax + abx * t);
    const dy = py - (ay + aby * t);
    return dx * dx + dy * dy <= r2;
  };
  // 상자가 덮는 칸에 선분이 하나라도 있으면 닿을 수도 있다.
  const reachable: Reachable = (minX, minY, maxX, maxY) => {
    if (wide.length > 0) return true;
    const cx0 = Math.max(0, Math.floor((minX - originX) / cell));
    const cx1 = Math.min(cols - 1, Math.floor((maxX - originX) / cell));
    const cy0 = Math.max(0, Math.floor((minY - originY) / cell));
    const cy1 = Math.min(rows - 1, Math.floor((maxY - originY) / cell));
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) if (cells[cy * cols + cx]) return true;
    }
    return false;
  };
  const touches = (px: number, py: number): boolean => {
    const cx = Math.floor((px - originX) / cell);
    const cy = Math.floor((py - originY) / cell);
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return false;
    const list = cells[cy * cols + cx];
    if (list) for (const i of list) if (segHit(i, px, py)) return true;
    for (const i of wide) if (segHit(i, px, py)) return true;
    return false;
  };
  return { touches, reachable };
}

/**
 * 천으로 문지른 부분만 지운다(D8=A). 문지른 경로(wipePath)에서 radius 안에 든 구간을 잘라
 * 내고, 남은 양쪽을 새 획으로 낸다. 순수 함수 — 저장은 호출측이 한다.
 *
 * - 닿지 않은 획은 결과에 들지 않는다.
 * - 조각이 점 1개 이하면 버린다.
 * - 조각 끝은 판정용 표본 점에 떨어지므로 자르는 위치 오차는 radius/2 이내다.
 * - 닦은 경로는 radius/2 간격으로 솎고 격자로 후보 선분을 좁힌다 — 손을 뗄 때의 비용이
 *   (경로 점 수 × 획 표본 수)가 아니라 (표본 수 × 이웃 선분 몇 개)다.
 */
export function eraseArea(
  strokes: readonly DrawingStroke[],
  wipePath: readonly HandwritingPoint[],
  radius: number,
  newId: () => string = newPieceId,
): EraseResult {
  const result: EraseResult = { removedIds: [], added: [] };
  if (wipePath.length === 0 || strokes.length === 0) return result;

  const wipe = thinWipe(wipePath, radius);
  if (wipe.length === 0) return result;
  const index = buildWipeIndex(wipe, radius);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of wipe) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const near: Bounds = {
    minX: minX - radius,
    minY: minY - radius,
    maxX: maxX + radius,
    maxY: maxY + radius,
  };

  for (const stroke of strokes) {
    const pts = stroke.points;
    if (pts.length === 0) continue;

    // 박스가 겹치지 않으면 닿을 수 없다 — 판정용 점을 만들기 전에 거른다.
    let sMinX = Infinity;
    let sMinY = Infinity;
    let sMaxX = -Infinity;
    let sMaxY = -Infinity;
    let longest = 0;
    let prev = pts[0];
    for (const p of pts) {
      const chord = Math.max(Math.abs(p.x - prev.x), Math.abs(p.y - prev.y)) * Math.SQRT2;
      if (chord > longest) longest = chord;
      prev = p;
      if (p.x < sMinX) sMinX = p.x;
      if (p.y < sMinY) sMinY = p.y;
      if (p.x > sMaxX) sMaxX = p.x;
      if (p.y > sMaxY) sMaxY = p.y;
    }
    // 곡선은 점 상자 밖으로 마디 길이의 절반까지만 나갈 수 있다.
    const bulge = longest / 2;
    if (
      sMaxX + bulge < near.minX ||
      sMinX - bulge > near.maxX ||
      sMaxY + bulge < near.minY ||
      sMinY - bulge > near.maxY
    ) {
      continue;
    }

    const pieces = cutStroke(pts, radius, index);
    if (!pieces) continue;
    result.removedIds.push(stroke.id);
    for (const points of pieces) {
      result.added.push({
        id: newId(),
        sourceId: stroke.id,
        points,
        color: stroke.color,
        width: stroke.width,
      });
    }
  }
  return result;
}

/**
 * 이 이동 이벤트에 담긴 지점들 — 한 프레임에 합쳐진 중간 점까지 순서대로. 중간 점을 안 주는
 * 브라우저(구형 사파리)나 빈 목록이면 이벤트 자신이다.
 */
function movePositions(e: React.PointerEvent<SVGSVGElement>): readonly { clientX: number; clientY: number }[] {
  const merged = e.nativeEvent?.getCoalescedEvents?.();
  return merged && merged.length > 0 ? merged : [e];
}

/** 저장 좌표는 0.1로 반올림되므로 넓게 재야 배율이 정확하다. */
const UNIT_PROBE_PX = 1000;

export interface UseDrawing {
  /** 그리는 중 획의 점(펜·천 공통). 렌더 쪽이 도구에 맞게 그린다. 그리는 중이 아니면 빈 배열. */
  draft: HandwritingPoint[];
  /** 지금 떼면 저장될 점 — 펜 미리보기는 이걸 그린다. */
  inkDraft: () => HandwritingPoint[];
  onPointerDown: (e: React.PointerEvent<SVGSVGElement>) => void;
  onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => void;
  onPointerUp: (e: React.PointerEvent<SVGSVGElement>) => void;
  onPointerCancel: (e: React.PointerEvent<SVGSVGElement>) => void;
  /** 놓친 pointerup 뒤 다음 획이 둘째 손가락으로 오인되지 않게 포인터 상태를 비운다. */
  endGesture: () => void;
}

export function useDrawing({
  strokes = [],
  active,
  tool,
  color = DEFAULT_MARKER_COLOR,
  width = DEFAULT_MARKER_WIDTH,
  eraserRadius = ERASER_THRESHOLD,
  toLocal: toLocalProp,
  acceptPen = false,
  onCommit,
  onErase,
  onCancel,
  svgRef,
  coordinateWidth,
  paths,
  onPathsChange,
}: {
  /** 확정 획 — 천이 닿았는지 판정하는 대상. */
  strokes?: readonly DrawingStroke[];
  /** 그리기 활성. false면 포인터 무시(호출측이 pointer-events로 통과 처리). */
  active: boolean;
  tool: DrawingTool;
  /** 새 획에 싣는 색·굵기 이름. */
  color?: MarkerColor;
  width?: MarkerWidth;
  /** 천이 닿는 반경 — 호출측 좌표 단위다(벽은 보드 단위). */
  eraserRadius?: number;
  /** 화면 좌표 → 저장 좌표. 없으면 SVG 박스 기준 1:1 상대 픽셀(카드 안 그리기). */
  toLocal?: (clientX: number, clientY: number) => HandwritingPoint;
  coordinateWidth?: number;
  paths?: HandwritingPoint[][];
  onPathsChange?: (paths: HandwritingPoint[][]) => void;
  /**
   * D5: active가 아니어도 태블릿 펜(`pointerType === "pen"`)이 닿으면 이 획은 그린다.
   * 손가락·마우스는 여전히 active일 때만. 닿은 포인터가 이 레이어로 곧바로 오지 않는 자리
   * (pointer-events:none)에서는 호출측이 pointerdown을 넘겨 준다.
   */
  acceptPen?: boolean;
  /** 펜으로 한 획을 끝냈다. paths 모드에서는 쓰지 않는다. */
  onCommit?: (stroke: NewDrawingStroke) => void;
  /** 천으로 문질러 닿은 획이 있다. 닿은 게 없으면 부르지 않는다. */
  onErase?: (result: EraseResult) => void;
  /** 그리던 획을 버렸다(두 번째 포인터가 닿음). */
  onCancel?: () => void;
  /**
   * 호출측이 소유하는 SVG ref(외부 주입). hook이 ref를 반환하면 React 컴파일러가
   * 렌더 중 ref 접근으로 오인하므로(react-hooks/refs), 소유권을 호출부에 둔다.
   */
  svgRef: RefObject<SVGSVGElement | null>;
}): UseDrawing {
  // draft는 그리는 동안 같은 배열에 점을 쌓는다 — 이벤트마다 배열을 통째로 복사하지 않는다.
  // 다시 그리는 신호는 tick이다(렌더 쪽은 매번 draft를 읽는다).
  const [draft, setDraft] = useState<HandwritingPoint[]>([]);
  const [, setTick] = useState(0);
  // draft의 최신 값 — 마지막 move와 up이 같은 렌더에 몰려도 점을 잃지 않는다.
  const draftRef = useRef<HandwritingPoint[]>([]);
  // 화면 1px이 저장 좌표로 얼마인가 — 획을 시작할 때 잰다.
  const [unitsPerPx, setUnitsPerPx] = useState(1);
  // 이 획의 화면 좌표가 지금까지 모두 정수인가.
  const [coarse, setCoarse] = useState(false);
  const drawingPointerRef = useRef<number | null>(null);
  // 이 획이 "안 들고 펜으로" 시작됐는가 — 그리는 동안 active가 아니어도 끝까지 간다.
  const penStrokeRef = useRef(false);
  // 마지막으로 넣은 화면 지점 — 같은 지점이 잇달아 오면 넣지 않는다.
  const lastAtRef = useRef({ x: 0, y: 0 });
  const downPointersRef = useRef<Set<number>>(new Set());

  const toLocal = (clientX: number, clientY: number): HandwritingPoint => {
    if (toLocalProp) return toLocalProp(clientX, clientY);
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const scale = coordinateWidth && rect.width > 0 ? rect.width / coordinateWidth : 1;
    return {
      x: +((clientX - rect.left) / scale).toFixed(1),
      y: +((clientY - rect.top) / scale).toFixed(1),
    };
  };

  const reset = () => {
    drawingPointerRef.current = null;
    draftRef.current = [];
    setDraft([]);
  };
  const endGesture = () => {
    downPointersRef.current.clear();
    reset();
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const viaPen = !active && acceptPen && e.pointerType === "pen";
    if (!active && !viaPen) return;
    if (!canPointerDraw(e.pointerType)) return; // 펜을 쓰는 기기의 손가락은 이동만 한다.
    // 마우스는 포인터가 하나뿐이다 — 놓친 pointerup이 쌓인 흔적은 지운다.
    // 그리던 획이 없으면 새 누름은 새 제스처다. 놓친 pointerup이 둘째 손가락으로 오인되지 않게.
    if (e.pointerType === "mouse" || drawingPointerRef.current === null) downPointersRef.current.clear();
    downPointersRef.current.add(e.pointerId);

    if (downPointersRef.current.size > 1) {
      // 두 번째 손가락: 그리던 획을 버리고 줌·팬으로 넘긴다. 이벤트는 가로채지 않는다.
      if (drawingPointerRef.current !== null) {
        reset();
        onCancel?.();
      }
      return;
    }

    e.stopPropagation();
    e.preventDefault();
    if (e.pointerType === "pen") startPenWriting();
    drawingPointerRef.current = e.pointerId;
    penStrokeRef.current = viaPen;
    svgRef.current?.setPointerCapture?.(e.pointerId);
    draftRef.current = [toLocal(e.clientX, e.clientY)];
    setDraft(draftRef.current);
    lastAtRef.current = { x: e.clientX, y: e.clientY };
    setCoarse(Number.isInteger(e.clientX) && Number.isInteger(e.clientY));
    const a = toLocal(e.clientX, e.clientY);
    const b = toLocal(e.clientX + UNIT_PROBE_PX, e.clientY);
    const unit = Math.hypot(b.x - a.x, b.y - a.y) / UNIT_PROBE_PX;
    setUnitsPerPx(Number.isFinite(unit) && unit > 0 ? unit : 1);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawingPointerRef.current !== e.pointerId) return;
    if (!active && !penStrokeRef.current) {
      // 그리던 중에 도구를 내려놓았다 — 남은 draft는 버린다.
      reset();
      return;
    }
    for (const { clientX: x, clientY: y } of movePositions(e)) {
      if (x === lastAtRef.current.x && y === lastAtRef.current.y) continue;
      lastAtRef.current = { x, y };
      if (!Number.isInteger(x) || !Number.isInteger(y)) setCoarse(false);
      draftRef.current.push(toLocal(x, y));
    }
    setTick((n) => n + 1);
  };

  const finishStroke = () => {
    const points = draftRef.current;
    reset();
    if (points.length === 0) return;
    if (onPathsChange && paths) {
      if (tool === "eraser") {
        const next = paths.filter((path) => !pathsIntersect(path, points));
        if (next.length !== paths.length) onPathsChange(next);
      } else {
        const kept = thinStroke(points, unitsPerPx, coarse);
        const stroke = kept.length === 1 ? [kept[0], kept[0]] : kept;
        onPathsChange([...paths, stroke]);
      }
      return;
    }
    if (tool === "eraser") {
      const result = eraseArea(strokes, points, eraserRadius);
      if (result.removedIds.length > 0) onErase?.(result);
    } else if (onCommit) {
      // 모양에 보탬이 없는 점은 건너뛴다(W11). D2: 점 1개(탭)는 0-길이 세그먼트로 저장 → round linecap이 dot로 렌더.
      const kept = thinStroke(points, unitsPerPx, coarse);
      onCommit({
        points: kept.length === 1 ? [kept[0], kept[0]] : kept,
        color,
        width,
      });
    }
  };

  // 그리는 중에 보드가 바뀌면 거기까지의 획을 떠나는 보드에 남긴다.
  useEffect(() => {
    if (draft.length === 0) return;
    return registerBoardLeave(() => {
      if (drawingPointerRef.current !== null) finishStroke();
    });
  });

  const release = (e: React.PointerEvent<SVGSVGElement>) => {
    downPointersRef.current.delete(e.pointerId);
    if (drawingPointerRef.current !== e.pointerId) return;
    if (!active && !penStrokeRef.current) {
      reset();
      return;
    }
    if (isPalmTouch(e.pointerId)) {
      // 손가락으로 그리던 중에 펜이 닿았다 — 그 터치는 손바닥이니 획으로 남기지 않는다.
      reset();
      onCancel?.();
      return;
    }
    e.stopPropagation();
    finishStroke();
  };

  return {
    draft,
    inkDraft: () => thinStroke(draft, unitsPerPx, coarse),
    onPointerDown,
    onPointerMove,
    onPointerUp: release,
    onPointerCancel: release,
    endGesture,
  };
}
