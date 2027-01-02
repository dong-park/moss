import {
  CARD_MAX_HEIGHT, CARD_MAX_WIDTH, CARD_MIN_HEIGHT, CARD_MIN_WIDTH,
  FRAME_MIN_HEIGHT, aspectForKind, clampFrameWidth, photoSize, runAsUserAction,
  useWorkspace, type Card,
} from "@/state/workspace";
import { normalizeFrameBg, readFrameContent } from "@/state/frameContent";
import { memoFace } from "./cards/text/face";
import { stickerResizeFromCorner, stickerSize, type StickerCorner } from "@/state/sticker";

export type ResizeDirection = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type Dimensions = { width: number; height?: number };
/** fixHeight: 손잡이로 바꾼 크기 — 메모·텍스트가 폭과 높이를 따로 갖는다. */
type Resize = Dimensions & { x?: number; y?: number; fixHeight?: boolean };
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function isAutoHeightCard(card: Card): boolean {
  if (card.fixedHeight) return false;
  return card.kind === "textbox" || (card.kind === "text" && memoFace(card.content).t !== "paper");
}

/** 손잡이로 폭과 높이를 따로 바꾸는 카드 — 메모와 텍스트. 인덱스 메모는 책갈피 높이라 뺀다. */
export function isFreeSizeCard(card: Card): boolean {
  return card.kind === "textbox" || (card.kind === "text" && memoFace(card.content).t !== "index");
}

/** 비율을 지키는 모서리 넷만 쓰는 카드 — 스티커와, ±10°를 넘게 돌린 사진. */
export function isCornerResizeCard(card: Card): boolean {
  return card.kind === "sticker" || (card.kind === "photo" && Math.abs(card.rotation ?? 0) > 10);
}

/** The same finite, clamp and shape rules serve pointer drags and discrete controls. */
function dimensions(card: Card, next: Resize): Dimensions | undefined {
  if (!Number.isFinite(next.width) || (next.height !== undefined && !Number.isFinite(next.height))) return;
  // spec 210: 스티커는 32~480, 처음 비율 그대로.
  if (card.kind === "sticker") return stickerSize(next.width, card.width / (card.height ?? card.width));
  if (card.kind === "frame") {
    const width = clampFrameWidth(next.width);
    const bg = card.attachmentRef ? normalizeFrameBg(readFrameContent(card.content).bg) : undefined;
    return {
      width,
      height: Math.max(FRAME_MIN_HEIGHT, bg ? Math.round(width * bg.h / bg.w) : next.height ?? card.height ?? FRAME_MIN_HEIGHT),
    };
  }
  if ((next.fixHeight || card.fixedHeight) && isFreeSizeCard(card)) {
    const height = next.height ?? card.height;
    if (height === undefined) return;
    return { width: clamp(next.width, CARD_MIN_WIDTH, CARD_MAX_WIDTH), height: clamp(height, CARD_MIN_HEIGHT, CARD_MAX_HEIGHT) };
  }
  if (isAutoHeightCard(card)) return { width: clamp(next.width, CARD_MIN_WIDTH, CARD_MAX_WIDTH) };
  if (card.kind === "photo") return photoSize(next.width, card.height ? card.width / card.height : 1);
  const ratio = aspectForKind(card.kind);
  if (!Number.isFinite(ratio) || ratio <= 0) return;
  const min = Math.max(CARD_MIN_WIDTH, CARD_MIN_HEIGHT * ratio);
  const max = Math.min(CARD_MAX_WIDTH, CARD_MAX_HEIGHT * ratio);
  if (min > max) return;
  const width = clamp(next.width, min, max);
  return { width, height: width / ratio };
}

/** Read limits from the same calculation used by handles and numeric controls. */
export function cardWidthLimits(card: Card): { min: number; max: number } | undefined {
  const min = dimensions(card, { width: 1 });
  const max = dimensions(card, { width: Number.MAX_SAFE_INTEGER });
  return min && max ? { min: Math.ceil(min.width), max: Math.floor(max.width) } : undefined;
}

export function frameHasAspect(card: Card): boolean {
  return card.kind === "frame" && !!card.attachmentRef && !!normalizeFrameBg(readFrameContent(card.content).bg);
}

/** Apply inside an existing drag group or runAsUserAction; never opens a drag group. */
export function applyCardResize(id: string, next: Resize): boolean {
  const state = useWorkspace.getState();
  const card = state.cards.find((c) => c.id === id);
  if (!card || (next.x !== undefined && !Number.isFinite(next.x)) || (next.y !== undefined && !Number.isFinite(next.y))) return false;
  const size = dimensions(card, next);
  if (!size) return false;
  const x = next.x ?? card.x;
  const y = next.y ?? card.y;
  if (size.width === card.width && (size.height === undefined || size.height === card.height) && x === card.x && y === card.y) return false;
  if (card.kind === "frame") {
    state.resizeFrame(id, { ...size, height: size.height!, x, y });
  } else if (card.kind === "textbox" && !next.fixHeight && !card.fixedHeight) {
    if (size.width !== card.width) state.setTextWidth(id, size.width);
    if (x !== card.x || y !== card.y) {
      state.moveCard(id, x, y);
      state.commitMove([id]);
    }
  } else {
    // Auto-height faces keep the current measured height; their content measures again after width changes.
    state.resizeCard(id, { width: size.width, height: size.height ?? card.height ?? CARD_MIN_HEIGHT, x, y, fixHeight: next.fixHeight });
  }
  return true;
}

export function finishCardResize(id: string): void {
  const state = useWorkspace.getState();
  if (state.cards.find((c) => c.id === id)?.kind === "frame") {
    state.resolveMembership(state.cards.filter((c) => c.kind !== "frame").map((c) => c.id), []);
  }
}

/** One numeric/stepper action = one undo step. Invalid and clamped no-ops never open a step. */
export function resizeCardDimensions(id: string, next: Dimensions): Dimensions | undefined {
  const card = useWorkspace.getState().cards.find((c) => c.id === id);
  if (!card) return;
  const size = dimensions(card, next);
  if (!size) return;
  if (size.width === card.width && (size.height === undefined || size.height === card.height)) return size;
  runAsUserAction(() => {
    if (applyCardResize(id, size)) finishCardResize(id);
  });
  const updated = useWorkspace.getState().cards.find((c) => c.id === id);
  return updated ? { width: updated.width, height: updated.height } : undefined;
}

/** 두 손가락으로 벌리고 오므린 크기. 가운데는 제자리고, 폭과 높이는 같은 배율로 바뀐다. */
export function resizeFromPinch(card: Card, measuredHeight: number, factor: number): Resize {
  const height = card.height ?? measuredHeight;
  const free = isFreeSizeCard(card);
  // 메모·텍스트는 폭과 높이를 따로 자른다 — 배율을 먼저 잘라 모양이 찌그러지지 않게 한다.
  const k = free
    ? clamp(factor,
        Math.min(1, Math.max(CARD_MIN_WIDTH / card.width, CARD_MIN_HEIGHT / height)),
        Math.max(1, Math.min(CARD_MAX_WIDTH / card.width, CARD_MAX_HEIGHT / height)))
    : factor;
  const size = dimensions(card, { width: card.width * k, height: height * k, fixHeight: free });
  if (!size) return { width: NaN };
  return {
    ...size,
    x: card.x + (card.width - size.width) / 2,
    y: card.y + (size.height === undefined ? 0 : (height - size.height) / 2),
    ...(free ? { fixHeight: true } : {}),
  };
}

/** Opposite edges stay anchored to the drag-start geometry, including at clamp limits. */
export function resizeFromHandle(card: Card, measuredHeight: number, dir: ResizeDirection, dx: number, dy: number): Resize {
  if (isCornerResizeCard(card)) {
    // 스티커는 모서리만 잡는다(ResizeHandles). 변을 받으면 가까운 모서리로 친다.
    const corner = (dir.length === 2 ? dir : dir === "n" || dir === "w" ? "nw" : "se") as StickerCorner;
    return stickerResizeFromCorner({ x: card.x, y: card.y, width: card.width, height: card.height ?? card.width }, corner, dx, dy,
      card.kind === "photo" ? (width) => dimensions(card, { width }) : undefined)
      ?? { width: NaN };
  }
  if (isFreeSizeCard(card)) return freeResize(card, measuredHeight, dir, dx, dy);
  const autoHeight = isAutoHeightCard(card);
  const height = card.kind === "text" && !autoHeight ? card.width : (card.height ?? measuredHeight);
  let width = dir.includes("w") ? card.width - dx : card.width + dx;
  let nextHeight = height;
  if (card.kind === "frame") {
    if (!dir.includes("e") && !dir.includes("w")) width = card.width;
    if (dir.includes("s")) nextHeight += dy;
    if (dir.includes("n")) nextHeight -= dy;
  } else if (!autoHeight && (dir === "n" || dir === "s")) {
    const ratio = card.kind === "photo" && card.height ? card.width / card.height : aspectForKind(card.kind);
    width = (height + (dir === "s" ? dy : -dy)) * ratio;
  }
  const size = dimensions(card, { width, height: nextHeight });
  if (!size) return { width: NaN };
  return {
    ...size,
    x: card.x + (dir.includes("w") ? card.width - size.width : 0),
    y: card.y + (!autoHeight && dir.includes("n") ? height - size.height! : 0),
  };
}

/** 메모·텍스트: 변마다 그 축만 바꾸고, 어느 변을 끌어도 높이를 고정한다. */
function freeResize(card: Card, measuredHeight: number, dir: ResizeDirection, dx: number, dy: number): Resize {
  const height = card.fixedHeight && card.height !== undefined ? card.height
    : isAutoHeightCard(card) ? measuredHeight : card.width;
  const width = card.width + (dir.includes("e") ? dx : dir.includes("w") ? -dx : 0);
  const nextHeight = height + (dir.includes("s") ? dy : dir.includes("n") ? -dy : 0);
  const size = dimensions(card, { width, height: nextHeight, fixHeight: true });
  if (!size) return { width: NaN };
  return {
    ...size,
    x: card.x + (dir.includes("w") ? card.width - size.width : 0),
    y: card.y + (dir.includes("n") ? height - size.height! : 0),
    fixHeight: true,
  };
}
