/** 화면 잠금(바탕화면 호환): 줌·이동을 막고 카드를 보이는 화면 안에 붙잡는다. */

export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PositionedCard {
  id: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height?: number;
  frameId?: string;
}

/** 높이를 저장하지 않는 카드(글상자 등)의 근사 높이 — fitToCards의 DEFAULT_H와 같다. */
const FALLBACK_HEIGHT = 160;

function clampAxis(pos: number, size: number, start: number, span: number): number {
  const max = start + Math.max(0, span - size);
  return Math.min(Math.max(pos, start), max);
}

/**
 * 화면 밖으로 나간 카드의 새 좌표를 돌려준다. 바뀌는 카드만 담는다.
 * 판(frame)이 밀리면 속한 메모도 같은 만큼 밀고, 그 뒤 메모도 각자 화면 안에 붙잡는다.
 */
export function clampCardsToScreen(
  cards: readonly PositionedCard[],
  rect: ScreenRect,
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  if (!(rect.width > 0 && rect.height > 0)) return out;
  const frameShift = new Map<string, { dx: number; dy: number }>();
  for (const c of cards) {
    if (c.kind !== "frame") continue;
    const x = clampAxis(c.x, c.width, rect.left, rect.width);
    const y = clampAxis(c.y, c.height ?? FALLBACK_HEIGHT, rect.top, rect.height);
    if (x !== c.x || y !== c.y) {
      out.set(c.id, { x, y });
      frameShift.set(c.id, { dx: x - c.x, dy: y - c.y });
    }
  }
  for (const c of cards) {
    if (c.kind === "frame") continue;
    const shift = c.frameId ? frameShift.get(c.frameId) : undefined;
    const sx = c.x + (shift?.dx ?? 0);
    const sy = c.y + (shift?.dy ?? 0);
    const x = clampAxis(sx, c.width, rect.left, rect.width);
    const y = clampAxis(sy, c.height ?? FALLBACK_HEIGHT, rect.top, rect.height);
    if (x !== c.x || y !== c.y) out.set(c.id, { x, y });
  }
  return out;
}

/** 바탕화면 영역(area)이 캔버스 안에 통째로 들어가게 축소하고 가운데에 둔다. 확대는 하지 않는다. */
export function fitAreaViewport(
  canvas: { width: number; height: number },
  area: { width: number; height: number },
): { x: number; y: number; scale: number } {
  if (!(canvas.width > 0 && canvas.height > 0 && area.width > 0 && area.height > 0)) {
    return { x: 0, y: 0, scale: 1 };
  }
  const scale = Math.min(1, canvas.width / area.width, canvas.height / area.height);
  return {
    x: Math.round((canvas.width - area.width * scale) / 2),
    y: Math.round((canvas.height - area.height * scale) / 2),
    scale,
  };
}
