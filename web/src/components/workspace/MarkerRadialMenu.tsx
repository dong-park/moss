"use client";

import { useWorkspace } from "@/state/workspace";
import { isClothHeld, isMarkerHeld } from "@/state/marker/heldTool";
import {
  MARKER_COLORS,
  MARKER_COLOR_VALUE,
  MARKER_WIDTHS,
  type MarkerColor,
  type MarkerWidth,
} from "@/state/marker/tokens";
import { useT } from "@/i18n/Provider";
import { CanvasContextMenu, type RadialMenuEntry } from "./CanvasContextMenu";

const WIDTH_DOT_PX: Record<MarkerWidth, number> = { thin: 6, mid: 10, thick: 15 };
const TILE_PX = 40;
const ORBIT_PX = 74;

/**
 * 마카·천을 든 채 오른쪽 클릭하면 커서 자리에 펼쳐지는 원형 팔레트.
 * 12시에 「마우스」(내려놓기), 시계 방향으로 색 4개, 굵기 3개, 천이 놓인다.
 */
export function MarkerRadialMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const t = useT();
  const heldTool = useWorkspace((s) => s.heldTool);
  const markerWidth = useWorkspace((s) => s.markerWidth);
  const lastMarkerColor = useWorkspace((s) => s.lastMarkerColor);
  const heldColor = isMarkerHeld(heldTool) ? heldTool.color : null;
  const clothHeld = isClothHeld(heldTool);
  const dotColor = MARKER_COLOR_VALUE[heldColor ?? lastMarkerColor];

  const entries: RadialMenuEntry[] = [
    {
      id: "release",
      label: t("workspace.marker.release"),
      visual: (
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="pointer-events-none text-text">
          <path d="M6 3.5l12.5 7.2-5.6 1.4-2.9 5.4z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      ),
    },
    ...MARKER_COLORS.map((c: MarkerColor) => ({
      id: `color:${c}`,
      label: t(`workspace.marker.color.${c}`),
      selected: heldColor === c,
      visual: (
        <span aria-hidden="true" className="pointer-events-none h-[18px] w-[18px] rounded-full" style={{ background: MARKER_COLOR_VALUE[c] }} />
      ),
    })),
    ...MARKER_WIDTHS.map((w: MarkerWidth) => ({
      id: `width:${w}`,
      label: t(`workspace.marker.width.${w}`),
      selected: markerWidth === w,
      visual: (
        <span className="pointer-events-none flex h-[18px] w-[18px] items-center justify-center" aria-hidden="true">
          <span className="rounded-full" style={{ width: WIDTH_DOT_PX[w], height: WIDTH_DOT_PX[w], background: dotColor }} />
        </span>
      ),
    })),
    {
      id: "cloth",
      label: t("workspace.marker.cloth"),
      selected: clothHeld,
      visual: (
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="pointer-events-none text-text">
          <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      ),
    },
  ];

  const onSelect = (id: string) => {
    const ws = useWorkspace.getState();
    onClose();
    if (id === "release") ws.releaseTool();
    else if (id === "cloth") ws.holdCloth();
    else if (id.startsWith("color:")) ws.holdMarker(id.slice(6) as MarkerColor);
    else if (id.startsWith("width:")) ws.setMarkerWidth(id.slice(6) as MarkerWidth);
  };

  return (
    <CanvasContextMenu
      x={x}
      y={y}
      entries={entries}
      ariaLabel={t("workspace.marker.panel.title")}
      tileSize={TILE_PX}
      variant="minimal"
      orbitRadius={ORBIT_PX}
      onSelect={onSelect}
      onClose={onClose}
    />
  );
}
