import { parseStrokes } from "@/state/cardContent";
import { markerColorValue, markerWidthUnits } from "@/state/marker/tokens";
import type { Card } from "@/state/workspace";
import { savedInkPath } from "../_shared/inkCurve";

/** 사진 위 획의 저장 좌표에서 사진의 폭. 사진 크기를 바꿔도 저장된 획은 그대로다. */
export const PHOTO_INK_WIDTH = 1000;

/**
 * 크게 본 사진 위의 획. 카드는 사진을 꽉 채워 자르고(cover) 여기는 사진 전체를 보이므로,
 * 카드 상자를 사진 안에 맞추면(meet) 획이 같은 자리에 온다.
 */
export function PhotoInk({ card }: { card: Card }) {
  const strokes = parseStrokes(card.overlay ?? "");
  if (strokes.length === 0) return null;
  const unitPx = card.width / PHOTO_INK_WIDTH;
  return (
    <svg
      aria-hidden="true"
      data-photo-ink
      viewBox={`0 0 ${PHOTO_INK_WIDTH} ${(card.height ?? card.width) / unitPx}`}
      preserveAspectRatio="xMidYMid meet"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {strokes.map((s, i) => (
        <path
          key={i}
          d={savedInkPath(s.points)}
          fill="none"
          stroke={markerColorValue(s.color)}
          strokeWidth={markerWidthUnits(s.width) / unitPx}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
