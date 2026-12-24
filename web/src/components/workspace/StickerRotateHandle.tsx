"use client";

import { useEffect, useRef } from "react";
import { useWorkspace, type Card } from "@/state/workspace";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";
import { normalizeStickerAngle } from "@/state/sticker";
import { useT } from "@/i18n/Provider";

/** 손잡이가 스티커 윗변에서 떨어진 거리(화면 px). */
const HANDLE_GAP = 22;

/**
 * 포인터가 가운데에서 본 각도 → 스티커 각도. 손잡이는 위(−90°)에 있으므로 +90°.
 * 끄는 동안 처음 각도와 처음 포인터 각도의 차이만큼 더해 손잡이를 잡은 자리가 튀지 않는다.
 */
export function rotationFromPointer(
  center: { x: number; y: number },
  start: { x: number; y: number },
  now: { x: number; y: number },
  startDeg: number,
): number {
  const a0 = Math.atan2(start.y - center.y, start.x - center.x);
  const a1 = Math.atan2(now.y - center.y, now.x - center.x);
  return normalizeStickerAngle(startDeg + ((a1 - a0) * 180) / Math.PI);
}

/**
 * spec 210 — 고른 스티커·사진 위쪽 돌리기 손잡이. 카드 상자 안에 있어 카드와 함께 돈다.
 * 한 번 끌기 = 기록 1단계. 각도는 card.rotation에 저장돼 새로고침·공유 벽에도 남는다.
 */
export function StickerRotateHandle({ card }: { card: Card }) {
  const t = useT();
  const scale = useWorkspace((s) => s.viewport.scale);
  const finishRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { finishRef.current?.(); }, []);
  const z = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const gap = HANDLE_GAP / z;
  const dot = 14 / z;

  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    finishRef.current?.();
    const cardEl = e.currentTarget.closest<HTMLElement>("[data-card-id]") ?? e.currentTarget.parentElement!;
    const r = cardEl.getBoundingClientRect();
    const center = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const start = { x: e.clientX, y: e.clientY };
    const startDeg = useWorkspace.getState().cards.find((c) => c.id === card.id)?.rotation ?? 0;
    const token = beginUndoGroup();
    const owner = e.currentTarget;
    const pointerId = e.pointerId;
    owner.setPointerCapture?.(pointerId);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      ev.preventDefault();
      useWorkspace.getState().setCardRotation(card.id, rotationFromPointer(center, start, { x: ev.clientX, y: ev.clientY }, startDeg));
    };
    const finish = () => {
      finishRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (owner.hasPointerCapture?.(pointerId)) owner.releasePointerCapture(pointerId);
      endUndoGroup(token);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish();
    };
    finishRef.current = finish;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <>
      <span
        aria-hidden
        className="pointer-events-none absolute left-1/2 w-px bg-accent-blue"
        style={{ top: -gap, height: gap, transform: "translateX(-50%)", zIndex: 31 }}
      />
      <span
        role="slider"
        aria-label={card.kind === "photo" ? t("cards.photo.rotate") : t("workspace.sticker.rotate")}
        aria-valuenow={Math.round(card.rotation ?? 0)}
        data-sticker-rotate-handle
        onPointerDown={onPointerDown}
        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
        className="absolute left-1/2 rounded-full border-2 border-accent-blue bg-bg shadow-card"
        style={{
          top: -gap - dot / 2,
          width: dot,
          height: dot,
          marginLeft: -dot / 2,
          cursor: "grab",
          touchAction: "none",
          zIndex: 32,
        }}
      />
    </>
  );
}
