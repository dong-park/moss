"use client";

import { useEffect, useState } from "react";
import type { Note } from "@/state/db/schema";
import { useStorage } from "@/state/storage";
import { wallMaterialFor } from "@/state/wallMaterials";
import { useWorkspace } from "@/state/workspace";
import { CanvasGlyph } from "./glyphs";

type Shape = Pick<Note, "id" | "kind" | "x" | "y" | "width" | "height">;

const FILL: Partial<Record<Note["kind"], string>> = {
  frame: "#c79a62",
  text: "#f3d36b",
  photo: "#9aa4b2",
  image: "#9aa4b2",
  textbox: "#4a4a46",
  highlight: "#f7e08a",
};

const BACKDROP = { glass: "#eff0f2", whiteboard: "#fbfbf8", cork: "#c79a62" } as const;

/** 카드 상자들을 감싸는 영역. 카드가 없으면 null. */
export function thumbBounds(shapes: readonly Shape[]): { x: number; y: number; w: number; h: number } | null {
  if (shapes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    const h = s.height ?? s.width;
    minX = Math.min(minX, s.x);
    minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.width);
    maxY = Math.max(maxY, s.y + h);
  }
  const pad = Math.max(maxX - minX, maxY - minY) * 0.08;
  return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
}

/**
 * Finder 카드의 캔버스 미리보기 — 이 기기에 저장된 카드 자리를 색 상자로 그린다.
 * 지금 연 캔버스는 화면의 카드를 그대로 쓴다. 이 기기에 카드가 없으면 캔버스 아이콘만 보인다.
 */
export function BoardThumb({ boardId, wallMaterial, system }: { boardId: string; wallMaterial?: string; system: boolean }) {
  const isCurrent = useWorkspace((s) => s.currentBoardId === boardId);
  const liveCards = useWorkspace((s) => (s.currentBoardId === boardId ? s.cards : null));
  const [stored, setStored] = useState<Shape[] | null>(null);
  useEffect(() => {
    if (isCurrent) return;
    let alive = true;
    void useStorage
      .getState()
      .loadCards(boardId)
      .then((notes) => alive && setStored(notes))
      .catch(() => alive && setStored([]));
    return () => {
      alive = false;
    };
  }, [boardId, isCurrent]);
  const shapes = (liveCards ?? stored ?? []).filter((c) => c.kind !== "board");
  const material = wallMaterialFor(wallMaterial).id;
  const bounds = thumbBounds(shapes);
  return (
    <div
      data-finder-thumb={boardId}
      className="relative h-full w-full overflow-hidden"
      style={{
        background: BACKDROP[material],
        backgroundImage: material === "cork" ? "radial-gradient(#a9773f 1px, transparent 1.3px)" : undefined,
        backgroundSize: material === "cork" ? "10px 10px" : undefined,
      }}
    >
      {bounds ? (
        <svg
          aria-hidden="true"
          className="absolute inset-0 h-full w-full"
          viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`}
          preserveAspectRatio="xMidYMid meet"
        >
          {shapes
            .slice()
            .sort((a, b) => (a.kind === "frame" ? -1 : 0) - (b.kind === "frame" ? -1 : 0))
            .map((s) => {
              const h = s.height ?? s.width;
              const fill = FILL[s.kind] ?? "#ffffff";
              return s.kind === "textbox" ? (
                <rect key={s.id} x={s.x} y={s.y + h * 0.35} width={s.width * 0.8} height={Math.max(h * 0.2, bounds.h * 0.012)} rx={bounds.w * 0.004} fill={fill} />
              ) : (
                <rect
                  key={s.id}
                  x={s.x}
                  y={s.y}
                  width={s.width}
                  height={h}
                  rx={bounds.w * 0.006}
                  fill={fill}
                  stroke={s.kind === "frame" ? "#a9773f" : "rgba(0,0,0,0.12)"}
                  strokeWidth={bounds.w * 0.002}
                />
              );
            })}
        </svg>
      ) : (
        <div className="flex h-full w-full items-center justify-center opacity-70">
          <CanvasGlyph system={system} />
        </div>
      )}
    </div>
  );
}
