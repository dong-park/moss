"use client";

import type { ConnectionSide } from "@/state/db/schema";
import { useEffect, useRef, useState } from "react";
import { useWorkspace, type Card } from "@/state/workspace";
import { useT } from "@/i18n/Provider";
import { isConnectableCard } from "./geometry";
import { beginConnectionDrag } from "./dragSession";
import { dotHitBox } from "../handleGeometry";
import { memoFace } from "@/state/memoFace";

const SIDES: ConnectionSide[] = ["top", "right", "bottom", "left"];
const DOT = 12;
/** 카드에서 연결점으로 건너가는 동안 연결점이 사라지지 않게 잠깐 남긴다. */
export const HOVER_LINGER_MS = 300;
/** 커서가 연결점 중심에서 이 화면 px 안에 들어오면 가장 가까운 하나만 보인다. */
export const DOT_REVEAL_PX = 44;
/** 사진 캡션 여백 높이(text-xs 16px + py-1 8px). 여백은 카드 상자 밖 아래로 흘러넘친다(photo/Content). */
export const PHOTO_CAPTION_HEIGHT = 24;

/** 아래 연결점을 캡션 여백 밑으로 내릴 만큼. 캡션이 없으면 0. */
function bottomOverflow(card: Card): number {
  return card.kind === "photo" && card.attachmentRef && card.content ? PHOTO_CAPTION_HEIGHT : 0;
}

/**
 * 연결점 4개 — hover 중인 카드 하나에만 렌더된다(ConnectionHandlesLayer가 고른다).
 * 동그라미는 변 가운데에서 카드 안쪽에 놓인다(할 일 카드의 왼쪽만 카드 밖). 크기 조절 칸보다 안쪽이라 두 칸이 겹치지 않는다(spec 020, handleGeometry).
 * 네 칸 모두 잡을 수 있지만 눈에는 커서와 가장 가까운 하나만 보인다.
 */
export function ConnectionHandles({ card }: { card: Card }) {
  const t = useT();
  const draftTargetSide = useWorkspace((s) =>
    s.connectionDraft?.targetId === card.id ? s.connectionDraft.targetSide : null,
  );
  const draftSourceSide = useWorkspace((s) =>
    s.connectionDraft?.sourceId === card.id ? s.connectionDraft.sourceSide : null,
  );
  const handles = useRef<Partial<Record<ConnectionSide, HTMLDivElement | null>>>({});
  const near = useNearestSide(handles);
  // 할 일의 체크 상자는 왼쪽 가장자리에 줄지어 있다.
  const leftOutside = card.kind === "text" && memoFace(card.content).t === "todo";
  return (
    <>
      {SIDES.map((side) => {
        const h = (card.height ?? card.width) + (side === "bottom" ? bottomOverflow(card) : 0);
        const box = dotHitBox(side, card.width, h, leftOutside);
        const emphasized = draftTargetSide === side;
        const visible = emphasized || draftSourceSide === side || near === side;
        return (
          <div
            key={side}
            ref={(el) => { handles.current[side] = el; }}
            data-dot-visible={visible ? "true" : undefined}
            data-connection-handle={side}
            role="button"
            aria-label={t("workspace.connectors.handle.aria", { side })}
            className="group/dot absolute"
            style={{
              left: card.x + box.left,
              top: card.y + box.top,
              width: box.width,
              height: box.height,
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
            <span
              aria-hidden="true"
              data-connection-dot={side}
              className={`absolute rounded-full border border-accent-blue/50 transition-[opacity,transform,background-color] duration-150 ${
                visible ? "opacity-100" : "opacity-0"
              } ${emphasized ? "bg-accent-blue/70" : "bg-accent-blue/15 group-hover/dot:scale-125 group-hover/dot:bg-accent-blue/40"}`}
              style={{
                left: (box.width - DOT) / 2,
                top: (box.height - DOT) / 2,
                width: DOT,
                height: DOT,
                transform: emphasized ? "scale(1.4)" : undefined,
              }}
            />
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

/** 커서와 가장 가까운 연결점. DOT_REVEAL_PX 밖이면 null. */
function useNearestSide(handles: React.RefObject<Partial<Record<ConnectionSide, HTMLDivElement | null>>>): ConnectionSide | null {
  const [near, setNear] = useState<ConnectionSide | null>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      let best: ConnectionSide | null = null;
      let bestDist = DOT_REVEAL_PX;
      for (const side of SIDES) {
        const r = handles.current?.[side]?.getBoundingClientRect();
        if (!r) continue;
        const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
        if (d < bestDist) { bestDist = d; best = side; }
      }
      setNear(best);
    };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, [handles]);
  return near;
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
