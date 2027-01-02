import { useEffect, type RefObject } from "react";
import { MIN_SCALE, MAX_SCALE, useWorkspace, type Card } from "@/state/workspace";
import { isPhoneViewport } from "@/state/marker/heldTool";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";

import { isAfterPenTouch, isPenDevice, isPalmTouch, muteFollowingMouse } from "@/state/marker/penInput";
import { strokeOwnerOf } from "@/state/marker/strokeOwner";
import { applyCardResize, finishCardResize, resizeFromPinch } from "./cardSizing";
import { activeResizePointerId, cancelActiveResize } from "./resizeSession";
import { finishMobileConnection, useMobileCanvas } from "./mobileCanvas";
import { markZoomGesture } from "./zoomGesture";

type WorkspaceState = ReturnType<typeof useWorkspace.getState>;
type Point = { clientX: number; clientY: number };
export type TouchDrag = { move: (point: Point) => void; end: () => void; /** restore면 끌기 전 자리로 되돌린다(손바닥이 끈 것). */ cancel: (restore?: boolean) => void };
// DOM registration keeps touch on the same drag/drop implementation as mouse input.
export const touchCardDrags = new WeakMap<HTMLElement, (point: Point) => TouchDrag | undefined>();
const INTERACTIVE = "input, textarea, button, a, select, [contenteditable='true'], [data-textbox-toolbar], [data-canvas-control]";

/** 벌리는지 미는지 가르는 거리(화면 px). */
const PINCH_SLOP_PX = 10;

/**
 * 두 손가락이 함께 짚으면 크기를 바꿀 카드인가. 판은 바탕처럼 넓고 폰에서는 카드가 화면을 채우므로,
 * 고르지 않았으면 화면 확대로 남긴다. 도구를 든 동안도 같다 — 쓰던 사진을 키워 보려다 사진 크기가 바뀌면 안 된다.
 */
function pinchTarget(el: HTMLElement | null): Card | undefined {
  const ws = useWorkspace.getState();
  const card = el ? ws.cards.find((c) => c.id === el.dataset.cardId) : undefined;
  if (!card || ws.editingId === card.id) return;
  return ws.selectedIds.includes(card.id) || (card.kind !== "frame" && !isPhoneViewport() && !ws.heldTool) ? card : undefined;
}

type CardPinch = { origin: Card; height: number; start: { x: number; y: number; distance: number }; token?: ReturnType<typeof beginUndoGroup> };

export function useTouchCanvas(ref: RefObject<HTMLDivElement | null>, boardId: string) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const points = new Map<number, Point>();
    // A second finger cancels resize; consume that entire gesture until all fingers lift.
    const resizeBlocked = new Set<number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let drag: TouchDrag | undefined;
    let beforeDrag: Pick<WorkspaceState, "selectedIds" | "selectedWallStrokeIds" | "selectedConnectionId"> | undefined;
    let card: HTMLElement | null = null;
    let origin: Point | undefined;
    let pending = false;
    // 빈 곳을 한 손가락으로 8px 안에서 떼면 탭이다. 데스크톱 빈 곳 클릭처럼 선택을 푼다.
    let blankTap = false;
    let suppressUntil = 0;
    let connectionClickUntil = 0;
    let pinchMin = MIN_SCALE;
    let cardPinch: CardPinch | undefined;
    // 카드 크기를 바꾼 손가락은 다 뗄 때까지 화면을 밀지 않는다.
    let pinchSpent = false;
    const endCardPinch = () => {
      const p = cardPinch;
      cardPinch = undefined;
      if (!p?.token) return;
      pinchSpent = true;
      try { finishCardResize(p.origin.id); }
      finally { endUndoGroup(p.token); }
    };
    const clearTimer = () => { clearTimeout(timer); timer = undefined; };
    // 도구를 든 채 옮겼으면 고르기를 푼다. 아래 막대 대신 독이 돌아와 든 도구가 보이고 바로 바꿔 집는다.
    const settleDrag = (settle: () => void) => {
      const { heldTool, draggingId, selectOne } = useWorkspace.getState();
      settle();
      if (drag && heldTool && draggingId) selectOne(null);
    };
    const cancelDrag = (restore = false) => {
      clearTimer();
      settleDrag(() => drag?.cancel(restore));
      if (drag && restore && beforeDrag) useWorkspace.setState(beforeDrag);
      drag = undefined;
      pending = false;
      card = null;
    };
    const geometry = () => {
      const [a, b] = [...points.values()];
      return { x: b ? (a.clientX + b.clientX) / 2 : a.clientX, y: b ? (a.clientY + b.clientY) / 2 : a.clientY, distance: b ? Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) : 0 };
    };
    const track = (e: PointerEvent) => {
      points.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
      suppressUntil = Date.now() + 800;
      e.preventDefault();
      e.stopPropagation();
      root.setPointerCapture?.(e.pointerId);
    };
    const down = (e: PointerEvent) => {
      const { heldTool, selectedIds: picked, selectOne } = useWorkspace.getState();
      // 도구를 든 채 톡 쳐서 고른 카드는 펜이 쓰기 시작하면 푼다. 그래야 독이 돌아와 든 도구가 보인다.
      const writes = strokeOwnerOf(e.target, root).kind !== "none" && !(e.target as Element).closest("[data-resize-handle]");
      if (heldTool && e.pointerType === "pen" && picked.length > 0 && writes) selectOne(null);
      // 든 도구로는 펜과 마우스가 그린다. 펜이 닿은 적 없는 기기에서는 손가락도 그린다 — 획 레이어가 받는다.
      // 펜을 쓰는 기기의 손가락은 무엇을 들었든 안 들었을 때와 같다: 고르고, 옮기고, 화면을 민다.
      if (heldTool && (e.pointerType !== "touch" || !isPenDevice())) return;
      const connecting = useMobileCanvas.getState().operation.kind === "connect";
      if (e.pointerType !== "touch" && !connecting) return;
      if (!connecting) connectionClickUntil = 0;
      const resizePointer = activeResizePointerId();
      const target = e.target as HTMLElement;
      const resizeHandle = target.closest("[data-resize-handle]");
      if (resizeBlocked.size || (resizePointer !== null && resizePointer !== e.pointerId) || (points.size > 0 && resizeHandle)) {
        if (resizePointer !== null) resizeBlocked.add(resizePointer);
        resizeBlocked.add(e.pointerId);
        for (const id of points.keys()) resizeBlocked.add(id);
        cancelDrag();
        points.clear();
        cancelActiveResize();
        suppressUntil = Date.now() + 800;
        e.preventDefault();
        e.stopPropagation();
        root.setPointerCapture?.(e.pointerId);
        return;
      }
      if (useWorkspace.getState().penMode) return;
      // Let the handle receive its native pointerdown. Never start pan/hold or capture it here.
      if (resizeHandle) {
        suppressUntil = Date.now() + 800;
        return;
      }
      const blankLink = target.closest('[data-memo-face="linkEmpty"]');
      if (!connecting && !blankLink && target.closest(INTERACTIVE)) return;
      const host = target.closest<HTMLElement>("[data-card-id]");
      if (!host && target !== root && !points.size) return;
      track(e);
      if (points.size > 1) {
        // 첫 손가락이 아직 밀거나 끌지 않았고 둘 다 같은 카드를 짚었을 때만 그 카드의 크기를 바꾼다.
        const pinched = points.size === 2 && pending && !connecting && card === host ? pinchTarget(host) : undefined;
        blankTap = false;
        cancelDrag();
        endCardPinch();
        if (pinched && host) cardPinch = { origin: pinched, height: host.offsetHeight, start: geometry() };
        return;
      }
      pinchSpent = false;
      pinchMin = Math.min(useWorkspace.getState().viewport.scale, MIN_SCALE);
      const afterPen = !connecting && isAfterPenTouch(e.pointerId);
      if (afterPen) muteFollowingMouse();
      card = afterPen ? null : host;
      origin = { clientX: e.clientX, clientY: e.clientY };
      pending = !!card;
      blankTap = !card && !connecting;
      if (card && !connecting) {
        const pressedCard = card;
        const start = origin;
        timer = setTimeout(() => {
          pending = false;
          const { selectedIds, selectedWallStrokeIds, selectedConnectionId } = useWorkspace.getState();
          beforeDrag = { selectedIds, selectedWallStrokeIds, selectedConnectionId };
          drag = touchCardDrags.get(pressedCard)?.(start);
        }, 400);
      }
    };
    const move = (e: PointerEvent) => {
      if (resizeBlocked.has(e.pointerId)) { e.preventDefault(); e.stopPropagation(); return; }
      if (!points.has(e.pointerId)) return;
      e.preventDefault();
      e.stopPropagation();
      const before = geometry();
      points.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
      if (blankTap && origin && Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) > 8) blankTap = false;
      if (points.size === 1 && card) {
        if (pending && origin && Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) > 8) {
          // Scrolling before the hold deadline pans; it never moves a card.
          cancelDrag();
        } else { drag?.move(e); return; }
      }
      const after = geometry();
      if (cardPinch) {
        const { start, origin: from, height } = cardPinch;
        if (!cardPinch.token) {
          const spread = Math.abs(after.distance - start.distance);
          const slide = Math.hypot(after.x - start.x, after.y - start.y);
          if (Math.max(spread, slide) < PINCH_SLOP_PX) return;
          if (spread >= slide && start.distance > 0) cardPinch.token = beginUndoGroup();
          else cardPinch = undefined; // 나란히 민다 — 여느 두 손가락 이동이다.
        }
        if (cardPinch) {
          applyCardResize(from.id, resizeFromPinch(from, height, after.distance / start.distance));
          return;
        }
      }
      if (pinchSpent) return;
      if (useWorkspace.getState().desktopMode) return;
      const rect = root.getBoundingClientRect();
      const v = useWorkspace.getState().viewport;
      const scale = before.distance > 0 && after.distance > 0
        ? Math.max(pinchMin, Math.min(MAX_SCALE, v.scale * after.distance / before.distance)) : v.scale;
      if (scale !== v.scale) markZoomGesture();
      useWorkspace.setState({ viewport: {
        scale,
        x: after.x - rect.left - (before.x - rect.left - v.x) * scale / v.scale,
        y: after.y - rect.top - (before.y - rect.top - v.y) * scale / v.scale,
      } });
    };
    const finish = (e: PointerEvent) => {
      if (resizeBlocked.has(e.pointerId)) {
        e.preventDefault();
        e.stopPropagation();
        // Releasing resize capture on cancellation is not a physical finger lift.
        if (e.type !== "lostpointercapture") {
          resizeBlocked.delete(e.pointerId);
          if (root.hasPointerCapture?.(e.pointerId)) root.releasePointerCapture(e.pointerId);
        }
        suppressUntil = Date.now() + 800;
        return;
      }
      if (e.pointerId === activeResizePointerId()) {
        suppressUntil = Date.now() + 800;
        return; // ResizeHandles must receive the terminal event and close its group.
      }
      if (!points.has(e.pointerId)) return;
      e.preventDefault();
      e.stopPropagation();
      suppressUntil = Date.now() + 800;
      if (e.type === "pointerup") {
        if (pending && card?.dataset.cardId) {
          if (useMobileCanvas.getState().operation.kind === "connect") {
            connectionClickUntil = Date.now() + 800;
            finishMobileConnection(card.dataset.cardId);
          } else useWorkspace.getState().selectOne(card.dataset.cardId);
        } else if (blankTap && points.size === 1) {
          useWorkspace.getState().clearSelection();
          useWorkspace.getState().selectWallStrokes([]);
        }
        settleDrag(() => drag?.end());
        drag = undefined;
      }
      endCardPinch();
      cancelDrag(isPalmTouch(e.pointerId));
      blankTap = false;
      points.delete(e.pointerId);
      if (root.hasPointerCapture?.(e.pointerId)) root.releasePointerCapture(e.pointerId);
    };
    const suppressMouse = (e: Event) => {
      if (Date.now() < connectionClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
      if ((e.target as HTMLElement).closest(INTERACTIVE)) return;
      if (points.size || resizeBlocked.size || Date.now() < suppressUntil) { e.preventDefault(); e.stopPropagation(); }
    };
    root.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, { capture: true, passive: false });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) window.addEventListener(type, finish as EventListener, true);
    for (const type of ["mousedown", "click", "dblclick", "contextmenu"]) root.addEventListener(type, suppressMouse, true);
    return () => {
      endCardPinch();
      cancelActiveResize(root);
      cancelDrag();
      for (const id of resizeBlocked) if (root.hasPointerCapture?.(id)) root.releasePointerCapture(id);
      resizeBlocked.clear();
      for (const id of points.keys()) if (root.hasPointerCapture?.(id)) root.releasePointerCapture(id);
      points.clear();
      root.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) window.removeEventListener(type, finish as EventListener, true);
      for (const type of ["mousedown", "click", "dblclick", "contextmenu"]) root.removeEventListener(type, suppressMouse, true);
    };
  }, [ref, boardId]);
}
