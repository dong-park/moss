"use client";

import type { ConnectionSide } from "@/state/db/schema";
import { useEffect, useRef, useState } from "react";
import { useWorkspace, type Card } from "@/state/workspace";
import { useT } from "@/i18n/Provider";
import { isConnectableCard } from "./geometry";
import { beginConnectionDrag } from "./dragSession";
import { ARROW_HIT, arrowHitBox } from "../handleGeometry";

const SIDES: ConnectionSide[] = ["top", "right", "bottom", "left"];
/** 위를 가리키는 삼각형. 변마다 돌려서 바깥을 가리킨다. */
const ARROW_POINTS = "6,1.5 11,10 1,10";
const ARROW_ROTATE: Record<ConnectionSide, number> = { top: 0, right: 90, bottom: 180, left: 270 };
/** 카드에서 화살표로 건너가는 틈(크기 조절 칸 바깥)에서도 화살표가 사라지지 않게 잠깐 남긴다. */
export const HOVER_LINGER_MS = 300;
/** 사진 캡션 여백 높이(text-xs 16px + py-1 8px). 여백은 카드 상자 밖 아래로 흘러넘친다(photo/Content). */
export const PHOTO_CAPTION_HEIGHT = 24;

/** 아래 화살표를 캡션 여백 밑으로 내릴 만큼. 캡션이 없으면 0. */
function bottomOverflow(card: Card): number {
  return card.kind === "photo" && card.attachmentRef && card.content ? PHOTO_CAPTION_HEIGHT : 0;
}

/**
 * 연결 화살표 4개 — hover 중인 카드 하나에만 렌더된다(ConnectionHandlesLayer가 고른다).
 * 크기 조절 칸 바깥에 놓아 두 칸이 겹치지 않는다(spec 020, handleGeometry).
 */
export function ConnectionHandles({ card }: { card: Card }) {
  const t = useT();
  const draftTargetSide = useWorkspace((s) =>
    s.connectionDraft?.targetId === card.id ? s.connectionDraft.targetSide : null,
  );

  return (
    <>
      {SIDES.map((side) => {
        const h = (card.height ?? card.width) + (side === "bottom" ? bottomOverflow(card) : 0);
        const box = arrowHitBox(side, card.width, h);
        const emphasized = draftTargetSide === side;
        return (
          <div
            key={side}
            data-connection-handle={side}
            role="button"
            aria-label={t("workspace.connectors.handle.aria", { side })}
            className="group/arrow absolute flex items-center justify-center"
            style={{
              left: card.x + box.left,
              top: card.y + box.top,
              width: ARROW_HIT,
              height: ARROW_HIT,
              cursor: "crosshair",
              pointerEvents: "auto",
            }}
            onMouseEnter={() => useWorkspace.getState().setHoveredCard(card.id)}
            onMouseLeave={() => useWorkspace.getState().setHoveredCard(null)}
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.preventDefault();
              beginConnectionDrag(card, side, e.clientX, e.clientY);
            }}
          >
            <svg
              aria-hidden="true"
              data-arrow-direction={side}
              width={12}
              height={12}
              viewBox="0 0 12 12"
              className={`transition-transform ${emphasized ? "" : "opacity-70 group-hover/arrow:scale-125 group-hover/arrow:opacity-100"}`}
              style={{
                transform: `rotate(${ARROW_ROTATE[side]}deg)`,
                overflow: "visible",
              }}
            >
              <polygon
                points={ARROW_POINTS}
                fill="var(--color-accent-blue)"
                stroke="var(--color-bg)"
                strokeWidth={1.5}
                strokeLinejoin="round"
                style={{ transform: emphasized ? "scale(1.3)" : undefined, transformOrigin: "6px 6px" }}
              />
            </svg>
          </div>
        );
      })}
    </>
  );
}

/**
 * hover 중이거나 연결 드래그의 source/target인 연결 가능 카드에만 연결점을 렌더한다.
 * 카드 DOM은 overflow:hidden이라 카드 안에서 변 바깥으로 못 그린다 — 월드 좌표
 * 오버레이로 카드 위에 얹는다. 마카·천을 든 동안과 카드 드래그 중에는 숨긴다(AC-1).
 */
export function ConnectionHandlesLayer({ cards }: { cards: Card[] }) {
  const hoveredCardId = useWorkspace((s) => s.hoveredCardId);
  const draft = useWorkspace((s) => s.connectionDraft);
  const toolHeld = useWorkspace((s) => s.heldTool !== null);
  const dragging = useWorkspace((s) => s.draggingId !== null);
  const desktopMode = useWorkspace((s) => s.desktopMode);
  const lingerId = useLingeringHover(hoveredCardId);

  if (toolHeld || dragging || desktopMode) return null;

  const ids = new Set<string>();
  if (hoveredCardId) ids.add(hoveredCardId);
  if (lingerId) ids.add(lingerId);
  if (draft?.sourceId) ids.add(draft.sourceId);
  if (draft?.targetId) ids.add(draft.targetId);

  const shown = cards.filter((c) => ids.has(c.id) && isConnectableCard(c));
  if (shown.length === 0) return null;

  return (
    <div
      className="absolute left-0 top-0"
      style={{ zIndex: 50, pointerEvents: "none" }}
      data-connection-handles-layer="true"
    >
      {shown.map((c) => (
        <ConnectionHandles key={c.id} card={c} />
      ))}
    </div>
  );
}

/** hover 가 풀린 카드를 HOVER_LINGER_MS 동안 더 돌려준다. 다른 카드로 옮기면 바로 넘어간다. */
function useLingeringHover(hoveredCardId: string | null): string | null {
  const [lingerId, setLingerId] = useState<string | null>(null);
  const prev = useRef(hoveredCardId);
  useEffect(() => {
    const left = prev.current;
    prev.current = hoveredCardId;
    if (hoveredCardId || !left) {
      setLingerId(null);
      return;
    }
    setLingerId(left);
    const timer = setTimeout(() => setLingerId(null), HOVER_LINGER_MS);
    return () => clearTimeout(timer);
  }, [hoveredCardId]);
  return lingerId;
}
