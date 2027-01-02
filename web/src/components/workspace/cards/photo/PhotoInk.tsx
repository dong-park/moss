import { parseStrokes, PHOTO_INK_WIDTH } from "@/state/cardContent";
import { markerColorValue, markerWidthUnits } from "@/state/marker/tokens";
import type { Card } from "@/state/workspace";
import { savedInkPath } from "../_shared/inkCurve";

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
