"use client";

import { useEffect, useRef } from "react";
import { useWorkspace, type Card } from "@/state/workspace";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";
import { applyCardResize, finishCardResize, isAutoHeightCard, isCornerResizeCard, isFreeSizeCard, resizeFromHandle, type ResizeDirection } from "./cardSizing";
import { ownResizePointer } from "./resizeSession";
import { EDGE_OUTSET, resizeHitStyle } from "./handleGeometry";

type HandleDir = ResizeDirection;

// 데스크톱: 변은 길이 전체 × 16px, 모서리는 20×20 잡는 칸. 네모 점 대신 변에 강조 선을 그린다.
// 연결 화살표는 이 칸 바깥에 있어 겹치지 않는다(spec 020, handleGeometry).
const CURSORS: Record<HandleDir, string> = {
  nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
  n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize",
};
const HANDLES: { dir: HandleDir; cursor: string; hitStyle: React.CSSProperties }[] =
  (["nw", "ne", "se", "sw", "n", "s", "e", "w"] as const).map((dir) => ({
    dir,
    cursor: CURSORS[dir],
    hitStyle: { ...resizeHitStyle(dir), zIndex: dir.length === 2 ? 31 : 30 },
  }));

/** 변 강조 선 — 카드 변 바로 안쪽에 붙는다. 평소엔 숨고 그 변에 올렸을 때만 보인다(선택 테두리와 겹쳐 줄이 둘로 보였다). */
function EdgeLine({ dir }: { dir: HandleDir }) {
  const horizontal = dir === "n" || dir === "s";
  const at: React.CSSProperties =
    dir === "n" ? { top: EDGE_OUTSET } : dir === "s" ? { bottom: EDGE_OUTSET }
      : dir === "e" ? { right: EDGE_OUTSET } : { left: EDGE_OUTSET };
  return (
    <span
      aria-hidden
      data-resize-edge-line={dir}
      className={`pointer-events-none absolute rounded-full bg-accent-blue opacity-0 transition-all group-hover/edge:opacity-100 ${
        horizontal ? "left-0 right-0 h-0.5 group-hover/edge:h-1" : "bottom-0 top-0 w-0.5 group-hover/edge:w-1"
      }`}
      style={at}
    />
  );
}

export function ResizeHandles({ card, measuredHeight, mobile = false }: {
  card: Card;
  /** Fallback when no stored height is available. */
  measuredHeight: number;
  /** Parent opts in only while mobile resize mode is active. */
  mobile?: boolean;
}) {
  const scale = useWorkspace((s) => s.viewport.scale);
  const desktopMode = useWorkspace((s) => s.desktopMode);
  const widthOnly = isAutoHeightCard(card) && !isFreeSizeCard(card);
  const visibleHandles = mobile
    ? HANDLES.filter((h) => h.dir === (widthOnly ? "e" : "se"))
    : widthOnly ? HANDLES.filter((h) => h.dir === "e" || h.dir === "w")
      // spec 210: 스티커(와 크게 돌린 사진)는 비율을 지키는 모서리 넷만.
      : isCornerResizeCard(card) ? HANDLES.filter((h) => h.dir.length === 2) : HANDLES;
  const finishRef = useRef<(() => void) | null>(null);
  const suppressMouseUntil = useRef(0);
  useEffect(() => () => { finishRef.current?.(); }, []);

  const start = (dir: HandleDir, clientX: number, clientY: number, pointer?: { id: number; owner: HTMLElement }) => {
    finishRef.current?.();
    const origin = useWorkspace.getState().cards.find((c) => c.id === card.id) ?? card;
    const token = beginUndoGroup();
    let changed = false;
    let finished = false;
    let releaseOwnership: (() => void) | undefined;
    const move = (e: MouseEvent | PointerEvent) => {
      if (pointer && (e as PointerEvent).pointerId !== pointer.id) return;
      e.preventDefault();
      e.stopPropagation();
      const zoom = useWorkspace.getState().viewport.scale;
      if (!Number.isFinite(zoom) || zoom <= 0) return;
      changed = applyCardResize(card.id, resizeFromHandle(origin, measuredHeight, dir, (e.clientX - clientX) / zoom, (e.clientY - clientY) / zoom)) || changed;
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      finishRef.current = null;
      window.removeEventListener(pointer ? "pointermove" : "mousemove", move);
      window.removeEventListener(pointer ? "pointerup" : "mouseup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("lostpointercapture", up);
      window.removeEventListener("pointerdown", secondPointer);
      releaseOwnership?.();
      if (pointer) {
        suppressMouseUntil.current = Date.now() + 800;
        if (pointer.owner.hasPointerCapture?.(pointer.id)) pointer.owner.releasePointerCapture(pointer.id);
      }
      try { if (changed) finishCardResize(card.id); }
      finally { endUndoGroup(token); }
    };
    const up = (e: MouseEvent | PointerEvent) => {
      if (pointer && (e as PointerEvent).pointerId !== pointer.id) return;
      e.stopPropagation();
      finish();
    };
    // Canvas capture arbitration handles a second finger first. Standalone handles also clean up.
    const secondPointer = (e: PointerEvent) => {
      if (pointer && e.pointerType === "touch" && e.pointerId !== pointer.id) finish();
    };
    finishRef.current = finish;
    window.addEventListener(pointer ? "pointermove" : "mousemove", move, { passive: false });
    window.addEventListener(pointer ? "pointerup" : "mouseup", up);
    if (pointer) {
      releaseOwnership = ownResizePointer(pointer.id, pointer.owner, finish);
      window.addEventListener("pointercancel", up);
      window.addEventListener("lostpointercapture", up);
      window.addEventListener("pointerdown", secondPointer);
      pointer.owner.setPointerCapture?.(pointer.id);
    }
  };

  return <>{visibleHandles.map(({ dir, cursor, hitStyle }) => {
    const hit = 48 / (Number.isFinite(scale) && scale > 0 ? scale : 1);
    // Connection arrows sit outside these zones, so width-only cards use the full side edges too.
    const desktopStyle = hitStyle;
    const mobileStyle: React.CSSProperties = {
      right: -hit / 2, width: hit, height: hit, zIndex: 31,
      ...(dir === "e" ? { top: "50%", marginTop: -hit / 2 } : { bottom: -hit / 2 }),
    };
    return <span
      key={dir}
      data-resize-handle={dir}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.pointerType !== "touch" && e.currentTarget.closest("[data-canvas-root]")?.getAttribute("data-space-pan") === "true")) return;
        e.preventDefault();
        e.stopPropagation();
        suppressMouseUntil.current = Date.now() + 800;
        start(dir, e.clientX, e.clientY, { id: e.pointerId, owner: e.currentTarget });
      }}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (finishRef.current || Date.now() < suppressMouseUntil.current) return;
        start(dir, e.clientX, e.clientY);
      }}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
      className="group/edge absolute"
      style={{ ...(mobile ? mobileStyle : desktopStyle), cursor, touchAction: "none" }}
    >
      {mobile && !desktopMode && (
        <span aria-hidden className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-border bg-bg shadow-card" />
      )}
      {!mobile && !desktopMode && dir.length === 1 && <EdgeLine dir={dir} />}
    </span>;
  })}</>;
}
