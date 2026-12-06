"use client";

import { useT } from "@/i18n/Provider";
import { alignHeight, useWorkspace, type AlignEdge, type Card } from "@/state/workspace";
import { useCompactControls } from "./useCompactControls";

const EDGES: { edge: AlignEdge; icon: string }[] = [
  { edge: "left", icon: "⇤" },
  { edge: "right", icon: "⇥" },
  { edge: "top", icon: "⤒" },
  { edge: "bottom", icon: "⤓" },
];

/** 막대와 선택 묶음 위 끝 사이 간격(px, 화면 좌표). */
const GAP = 8;
const BAR_HEIGHT = 32;

function selectionOf(s: { cards: Card[]; selectedIds: string[] }): Card[] {
  if (s.selectedIds.length < 2) return [];
  const ids = new Set(s.selectedIds);
  return s.cards.filter((c) => ids.has(c.id));
}

/**
 * 040: 카드를 2장 이상 고르면 선택 묶음 위에 정렬 막대를 띄운다. 1장이면 없다.
 * 화면 좌표 레이어라 줌과 상관없이 같은 크기다. 모바일(좁은 화면)은 범위 밖이라 숨긴다.
 */
export function AlignBar() {
  const t = useT();
  const compact = useCompactControls();
  const bounds = useWorkspace((s) => {
    const cards = selectionOf(s);
    if (cards.length < 2) return null;
    const left = Math.min(...cards.map((c) => c.x));
    const top = Math.min(...cards.map((c) => c.y));
    const right = Math.max(...cards.map((c) => c.x + c.width));
    return `${left},${top},${right},${Math.max(...cards.map((c) => c.y + alignHeight(c)))}`;
  });
  const viewport = useWorkspace((s) => s.viewport);
  const hidden = useWorkspace(
    (s) => !!s.editingId || !!s.expandedCardId || s.penMode || s.desktopMode || !!s.draggingId,
  );
  if (!bounds || hidden || compact) return null;
  const [left, top, right] = bounds.split(",").map(Number);
  const sx = viewport.x + ((left + right) / 2) * viewport.scale;
  const sy = viewport.y + top * viewport.scale - GAP - BAR_HEIGHT;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div
      role="toolbar"
      aria-label={t("workspace.align.label")}
      data-align-bar="true"
      onMouseDown={stop}
      onPointerDown={stop}
      onDoubleClick={stop}
      onKeyDown={stop}
      className="pointer-events-auto absolute z-[var(--z-panel)] flex items-center gap-0.5 rounded-md px-1 py-0.5"
      style={{
        left: sx,
        top: Math.max(GAP, sy),
        height: BAR_HEIGHT,
        transform: "translateX(-50%)",
        background: "var(--gradient-paper)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      {EDGES.map(({ edge, icon }) => {
        const label = t(`workspace.align.${edge}`);
        return (
          <button
            key={edge}
            type="button"
            aria-label={label}
            title={label}
            onClick={() => useWorkspace.getState().alignSelected(edge)}
            className="min-w-7 cursor-pointer rounded px-1.5 py-0.5 text-[15px] text-text-muted transition-colors hover:bg-[color:var(--color-hover)] hover:text-text"
          >
            {icon}
          </button>
        );
      })}
    </div>
  );
}
