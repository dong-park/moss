"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  canCreateCards,
  useWorkspace,
  SYSTEM_BOARD_ID,
  widthForKind,
  PHOTO_DEFAULT_WIDTH,
  runAsUserAction,
  zoomTier,
  paintOrder,
} from "@/state/workspace";
import { useToasts } from "@/state/notifications";
import { useT } from "@/i18n/Provider";
import { usePalmGuard } from "@/state/marker/penInput";
import { useTouchCanvas } from "./touchCanvas";
import { markZoomGesture, useSettledScale } from "./zoomGesture";
import { useRerasterAfterZoom, WORLD_WILL_CHANGE } from "./useRerasterAfterZoom";
import { DraggableCard, frameMarqueeStarts } from "./DraggableCard";
import { MobileCardActions } from "./MobileCardActions";
import { MobileUndoButton } from "./MobileUndoButton";
import {
  DragGhostLayer,
  RemoteCursorsLayer,
  RemoteSelectionLayer,
} from "@/components/presence/CollabOverlays";
import { useCollab } from "@/state/collab";
import { memoRotationDeg } from "./memoVariety";
import { SystemBoard } from "./SystemBoard";
import { SystemBoardEmpty } from "./cards/SystemBoardEmpty";
import { isWallEmpty, useWallStrokeCount } from "./wallEmpty";
import { ZoomBar } from "./ZoomBar";
import { AlignBar } from "./AlignBar";
import {
  CanvasContextMenu,
  preloadRadialPaletteIcons,
  type RadialPaletteItemId,
} from "./CanvasContextMenu";
import { MarkerRadialMenu } from "./MarkerRadialMenu";
import {
  clientToWorld,
  isEmptyCanvasTarget,
  MOSS_OPEN_PALETTE_EVENT,
  type CreateNoteOptions,
} from "./desktopMode";
import { useDesktopHitRegionSync } from "./desktopHitRegions";
import { heldToolCursor } from "./markerCursor";
import {
  WALL_DRAW_DBLCLICK_GUARD_MS,
  WallStrokeLayer,
  type WallInput,
} from "./WallStrokeLayer";
import { wallStrokesTouching } from "./wallStrokeHit";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";
import { strokeOwnerOf } from "@/state/marker/strokeOwner";
import { MemoSearchLayer } from "./MemoSearchLayer";
import { TrashPanel } from "./TrashPanel";
import { useVirtualizedCards } from "./useVirtualizedCards";
import { ConnectorLayer } from "./connectors/ConnectorLayer";
import { ConnectionHandlesLayer } from "./connectors/ConnectionHandles";
import { isUrlOnly } from "@/state/cardContent";
import { createLinkMemo, EMPTY_LINK_CONTENT } from "./linkMemo";
import { handleUndoKeyDown, isTypingTarget } from "./undoKeys";
import { windowOwnsKeys } from "./keyOwner";
import { serializeBlock } from "@/state/blocks";
import {
  DROP_STACK_OFFSET_PX,
  MAX_DROP_FILES,
  extractFilesFromDrop,
  extractImageFilesFromClipboard,
  storeFileBlock,
  storePhoto,
  warnDropLimitExceeded,
} from "./canvasCapture";
import {
  appendImagesToMemo,
  handleCardCopy,
  imagePasteTarget,
  pasteCopiedCards,
} from "./canvasClipboard";

/** FEAT-home AC-2: 시스템 보드에서 빈 안내로 전환되는 메모 임계치. */
const SYSTEM_EMPTY_THRESHOLD = 10;

/** FEAT-canvas AC-3: 가상화·성능 안내 토스트 임계치 (PRD §26-1, REQ-16). */
const VIRTUALIZATION_TOAST_THRESHOLD = 200;

/** 크롬은 핀치 배율 s를 deltaY = -100·ln(s)로 보낸다. 100으로 나눠야 손가락만큼 따라온다. */
const WHEEL_ZOOM_DIVISOR = 100;
/** 마우스 휠 한 칸(100px 넘게)이 한 번에 튀지 않게 자른다. tldraw·Excalidraw와 같다. */
const WHEEL_ZOOM_MAX_STEP = 10;
/** 줄 단위(deltaMode=1, Firefox 마우스 휠) 한 줄의 픽셀 — 브라우저 기본 줄 높이 근사. */
const WHEEL_LINE_PX = 16;

/** wheel delta → 픽셀. 줄·쪽 단위로 오는 휠도 픽셀로 맞춘다. */
export function wheelPixels(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * WHEEL_LINE_PX;
  if (deltaMode === 2) return delta * (typeof window === "undefined" ? 800 : window.innerHeight);
  return delta;
}

/** 높이를 정한 카드 안에서, 휠 방향으로 아직 더 스크롤할 칸이 있는가. */
export function canScrollInFixedCard(target: EventTarget | null, deltaY: number): boolean {
  if (!(target instanceof Element) || deltaY === 0) return false;
  const card = target.closest("[data-fixed-height]");
  for (let el: Element | null = target; el && card && card.contains(el); el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const room = deltaY > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
    if (room > 0) return true;
  }
  return false;
}
const MARQUEE_THRESHOLD = 4; // px — 박스로 인식할 최소 드래그 거리
const STROKE_CLICK_TOLERANCE_PX = 6; // 화면 px — 가는 획도 누를 수 있는 여유

interface Marquee {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  additive: boolean;
  active: boolean;
}

function rectsIntersect(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

export function Canvas() {
  const canvasRef = useRef<HTMLDivElement>(null);
  // wall-marker n4: 벽 획 레이어가 내주는 포인터 입력 — root 이벤트를 그대로 건넨다.
  const wallInputRef = useRef<WallInput>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [panning, setPanning] = useState(false);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    screenX: number;
    screenY: number;
    worldX: number;
    worldY: number;
    openedAt: number;
    kind: "cards" | "marker";
  } | null>(null);
  const contextMenuOpen = contextMenu !== null;
  const [canvasRect, setCanvasRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>({ left: 0, top: 0, width: 0, height: 0 });

  const cards = useWorkspace((s) => s.cards);
  const currentBoardId = useWorkspace((s) => s.currentBoardId);
  const wallStrokeCount = useWallStrokeCount();
  usePalmGuard();
  useTouchCanvas(canvasRef, currentBoardId);
  const boardTransitioning = useWorkspace((s) => s.boardTransitioning);
  const simpleMode = useWorkspace((s) => s.simpleMode);
  const desktopMode = useWorkspace((s) => s.desktopMode);
  const viewport = useWorkspace((s) => s.viewport);
  const settledScale = useSettledScale(viewport.scale);
  const worldRef = useRef<HTMLDivElement>(null);
  useRerasterAfterZoom(worldRef, viewport.scale);
  const selectedIds = useWorkspace((s) => s.selectedIds);
  const editingId = useWorkspace((s) => s.editingId);
  const draggingId = useWorkspace((s) => s.draggingId);
  const connectionDraft = useWorkspace((s) => s.connectionDraft);
  const expandedCardId = useWorkspace((s) => s.expandedCardId);
  const templatePickerOpen = useWorkspace((s) => s.templatePickerOpen);
  const deleteDialogBoardId = useWorkspace((s) => s.deleteDialogBoardId);
  const trashOpen = useWorkspace((s) => s.trashOpen);
  const selectMany = useWorkspace((s) => s.selectMany);
  const clearSelection = useWorkspace((s) => s.clearSelection);
  const removeSelected = useWorkspace((s) => s.removeSelected);
  const panBy = useWorkspace((s) => s.panBy);
  const zoomAt = useWorkspace((s) => s.zoomAt);
  // P2-4: 이 벽의 화면을 이미 정했는지(viewSettledBoardIds)는 스토어가 들고 있다 —
  // panToCard(programmatic 이동)와 경쟁하지 않는다. 아래 최초 fit 효과가 getState()로 읽는다.
  // FEAT-sticky-redesign n6: 파일 드롭 — 놓은 좌표에 블록 든 메모를 만든다.
  const addCardAt = useWorkspace((s) => s.addCardAt);
  // FEAT-photo-card: 이미지 드롭·붙여넣기는 메모 대신 사진 카드를 만든다.
  const addPhotoAt = useWorkspace((s) => s.addPhotoAt);
  const addFrameAt = useWorkspace((s) => s.addFrameAt);
  // 무소속 토스트와 함께 임시 숨김(2026-09-22).
  // const promoteCardToNewBoard = useWorkspace((s) => s.promoteCardToNewBoard);
  const setContent = useWorkspace((s) => s.setContent);
  const setEditing = useWorkspace((s) => s.setEditing);
  // wall-marker n2: 손에 든 마카·천 — 벽 위 포인터 모양 + Esc 내려놓기·⌘Z 되돌리기.
  const heldTool = useWorkspace((s) => s.heldTool);
  const toolHeld = heldTool !== null;
  const releaseTool = useWorkspace((s) => s.releaseTool);
  const pushToast = useToasts((s) => s.push);
  const t = useT();

  // FEAT-collab-auth n7: 로컬 커서·선택·드래그 발행. 원격 표시는 각 레이어가
  // useCollab을 직접 구독한다 — Canvas는 participants를 구독하지 않는다(P1).
  const publishCursor = useCollab((s) => s.publishCursor);
  const publishSelection = useCollab((s) => s.publishSelection);
  const publishDragging = useCollab((s) => s.publishDragging);

  /* ─ FEAT-canvas AC-3: viewport 가상화 — viewport 밖 카드는 DOM에서 제외 ─ */
  const visibleCards = useVirtualizedCards({
    cards,
    viewport,
    canvasSize: { width: canvasRect.width, height: canvasRect.height },
    editingId,
  });
  // 앞뒤 순서는 전체 카드에서 정하고, 화면 안의 것만 그린다.
  const paintedCards = useMemo(() => {
    const visible = new Set(visibleCards.map((c) => c.id));
    return paintOrder(cards).filter((c) => visible.has(c.id));
  }, [cards, visibleCards]);

  /* ─ FEAT-collab-auth n7: 로컬 선택·드래그를 Awareness로 발행 (D4) ─
   * 좌표는 문서에 쓰지 않는다 — 원격 화면이 이 값으로 테두리·잔상을 그린다. */
  useEffect(() => {
    const rects = cards
      .filter((c) => selectedIds.includes(c.id))
      .map((c) => ({
        noteId: c.id,
        x: c.x,
        y: c.y,
        width: c.width,
        height: c.height ?? c.width,
        rotation: c.kind === "text" ? memoRotationDeg(c.id) : 0,
      }));
    publishSelection(rects);
  }, [cards, selectedIds, publishSelection]);

  useEffect(() => {
    const dragged = draggingId ? cards.find((c) => c.id === draggingId) : undefined;
    if (!dragged) {
      publishDragging(null);
      return;
    }
    publishDragging({
      noteId: dragged.id,
      x: dragged.x,
      y: dragged.y,
      rotation: dragged.kind === "text" ? memoRotationDeg(dragged.id) : 0,
    });
  }, [cards, draggingId, publishDragging]);

  /* ─ 캔버스 실측 위치·크기 추적 (ResizeObserver + window resize) ─ */
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setCanvasRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    };
    update();
    window.addEventListener("resize", update);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  /* ─ 벽을 불러온 직후 1회: 메모들이 화면에 꽉 차도록 포커싱 ─
   * 판정은 벽(보드)마다 "불러온 직후" 한 번뿐이다. 불러왔을 때 비어 있었으면 그 벽에서는
   * fit을 소진한 것으로 보고, 이후 사용자가 만든 카드로는 돌지 않는다(first-wall T4 —
   * 첫 포스트잇이 누른 자리가 아니라 화면 가운데로 튀던 원인). 벽을 바꾸면 다시 판정한다.
   * 단, 원격에서 처음 카드가 들어오면 스토어가 이 벽의 판정을 풀어 한 번 다시 맞춘다(W7).
   * 판정 기록은 표↔캔버스 재마운트에도 남도록 스토어가 든다. */
  const bootstrapComplete = useWorkspace((s) => s.bootstrapComplete);
  useEffect(() => {
    // 부팅 전의 빈 카드 목록은 "비어 있는 벽"이 아니라 "아직 못 불러온 벽"이다.
    if (!bootstrapComplete) return;
    if (canvasRect.width <= 0 || canvasRect.height <= 0) return;
    const st = useWorkspace.getState();
    // 표에서 돌아온 재마운트·programmatic panToCard 이후면 이 벽은 이미 자리 잡았다 —
    // 사용자가 보던/지정한 뷰포트를 보존한다(P2-4).
    if (st.viewSettledBoardIds.includes(currentBoardId)) return;
    st.markViewSettled(currentBoardId);
    // 비어 있는 벽으로 불러왔다 — fit 소진. 뷰포트는 그대로 둔다.
    if (st.cards.length === 0) return;
    st.fitToCards({ width: canvasRect.width, height: canvasRect.height });
  }, [bootstrapComplete, currentBoardId, cards.length, canvasRect.width, canvasRect.height]);

  /* ─ FEAT-canvas AC-3: 200 임계 도달 시 1회 안내 토스트 ─ */
  const toastFiredRef = useRef(false);
  useEffect(() => {
    if (toastFiredRef.current) return;
    if (cards.length < VIRTUALIZATION_TOAST_THRESHOLD) return;
    toastFiredRef.current = true;
    pushToast({
      tone: "calm",
      title: t("workspace.canvas.virtualization.toastTitle"),
      body: t("workspace.canvas.virtualization.toastBody"),
      duration: 6000,
    });
  }, [cards.length, pushToast, t]);

  /* ─ 캔버스 붙여넣기(FEAT-sticky-redesign n6, spec AC-6·AC-7):
   *   - 클립보드에 이미지 blob이 있으면 이미지 블록 든 text 메모.
   *   - clipboard가 "URL만"이면 링크 블록 든 text 메모.
   *   image·link 종류 행은 늘리지 않는다 — 메모 한 종류 원칙(spec). */
  useEffect(() => {
    const centerSize = () =>
      canvasRect.width > 0 && canvasRect.height > 0
        ? { width: canvasRect.width, height: canvasRect.height }
        : undefined;

    const onPaste = (e: ClipboardEvent) => {
      if (windowOwnsKeys(e)) return;
      // 입력 중(카드 편집 input·textarea·contenteditable)이면 기본 붙여넣기에 양보.
      const active = document.activeElement as HTMLElement | null;
      if (active?.matches("input, textarea, [contenteditable='true']")) return;
      if (!canCreateCards()) return;

      const imageFiles = extractImageFilesFromClipboard(e);
      // 메모 1장만 고른 채(편집 아님) 이미지를 붙이면 그 메모 끝에 이미지 블록.
      const memoTarget = imageFiles.length > 0 ? imagePasteTarget() : null;
      if (memoTarget) {
        e.preventDefault();
        void appendImagesToMemo(memoTarget, imageFiles);
        return;
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        // 저장하는 사이 보드를 바꿔도 붙여넣은 보드에 놓는다.
        const boardId = useWorkspace.getState().currentBoardId;
        void (async () => {
          // FEAT-photo-card: 붙여넣은 이미지는 사진 카드 1장(feat 2). 놓는 자리는
          // addCardAtViewportCenter와 같은 화면 중앙의 월드 좌표.
          const size = centerSize();
          const v = useWorkspace.getState().viewport;
          const cw = size?.width ?? (typeof window !== "undefined" ? window.innerWidth : 1100);
          const ch = size?.height ?? (typeof window !== "undefined" ? window.innerHeight : 700);
          const px = (cw / 2 - v.x) / v.scale - PHOTO_DEFAULT_WIDTH / 2;
          const py = (ch / 2 - v.y) / v.scale - 20;
          // 저장·크기 읽기는 병렬, 카드는 드롭처럼 24px씩 비켜 쌓는다.
          const photos = await Promise.all(imageFiles.map((f) => storePhoto(f)));
          // cmd-z-undo 웨이브 3: 붙여넣기 한 번에 놓인 사진은 모두 기록 1단계.
          runAsUserAction(
            () => {
              let i = 0;
              for (const photo of photos) {
                if (!photo) continue; // 거부된 사진은 자리를 차지하지 않는다.
                addPhotoAt(px + i * DROP_STACK_OFFSET_PX, py + i * DROP_STACK_OFFSET_PX, { ...photo, boardId });
                i += 1;
              }
            },
            { creates: true },
          );
        })();
        return;
      }

      const text = e.clipboardData?.getData("text/plain") ?? "";
      // ⌘C로 복사한 카드 그대로면 24px 비켜 복제한다.
      if (pasteCopiedCards(text)) {
        e.preventDefault();
        return;
      }
      // 주소 하나만 붙여넣으면 링크 메모. 허용 스킴 밖이면 일반 붙여넣기로 떨어뜨린다
      // (1단계 리뷰: javascript: 등 링크 저장형 XSS 차단, blocks.ts 참고).
      if (!isUrlOnly(text.trim()) || !serializeBlock({ type: "link", url: text.trim() })) return;
      e.preventDefault();
      createLinkMemo(text, { centerSize: centerSize() });
    };
    // ⌘C — 고른 카드의 글을 시스템 클립보드에 쓴다(남은 이미지가 다시 붙지 않게).
    const onCopy = (e: ClipboardEvent) => {
      if (windowOwnsKeys(e)) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.matches("input, textarea, [contenteditable='true']")) return;
      handleCardCopy(e);
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("copy", onCopy);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("copy", onCopy);
    };
  }, [canvasRect, addPhotoAt]);

  /* ─ 캔버스 파일 드롭(FEAT-sticky-redesign n6, spec AC-6·AC-7·§4):
   *   이미지 파일 → 이미지 블록, 그 외 → 파일 블록. 파일마다 메모 1개, 놓은
   *   자리에서 24px씩 비켜 쌓는다. 최대 20개, 초과분 토스트.
   *   시스템 보드에 놓으면 기존 사이드바 드롭 토스트("새 보드로 승격")와 같다. */
  const onCanvasDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
  };

  const onCanvasDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const active = document.activeElement as HTMLElement | null;
    if (active?.matches("input, textarea, [contenteditable='true']")) return;

    const files = extractFilesFromDrop(e.nativeEvent);
    if (files.length === 0) return;
    e.preventDefault();
    if (!canCreateCards()) return;
    const boardId = useWorkspace.getState().currentBoardId;

    const accepted = files.slice(0, MAX_DROP_FILES);
    if (files.length > MAX_DROP_FILES) warnDropLimitExceeded(files.length);

    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const v = useWorkspace.getState().viewport;
    const cardW = widthForKind("text");
    const baseWx = (sx - v.x) / v.scale - cardW / 2;
    const baseWy = (sy - v.y) / v.scale - 20;

    void (async () => {
      let i = 0;
      // 2단계 리뷰 P2: 시스템 보드에 여러 파일을 떨어뜨려도 "새 보드로 승격" 토스트는
      // 파일마다가 아니라 이 드롭 배치당 1번만 — 만든 카드 id를 모아뒀다가 한 번에.
      const createdOnSystemBoard: string[] = [];
      // 이미지 저장·디코드를 먼저 병렬로 시작한다. 카드는 아래 루프가 드롭 순서대로 놓는다.
      const photoJobs = accepted.map((f) => (f.type.startsWith("image/") ? storePhoto(f) : null));
      for (const [idx, file] of accepted.entries()) {
        const wx = baseWx + i * DROP_STACK_OFFSET_PX;
        const wy = baseWy + i * DROP_STACK_OFFSET_PX;
        // FEAT-photo-card: 이미지는 메모 없이 사진 카드, 그 외는 지금처럼 파일 블록 메모.
        // 쌓기 인덱스(i)는 두 경우가 공유한다(spec 15: 이미지 5 + pdf 1 → 24px씩 쌓임).
        if (file.type.startsWith("image/")) {
          const photo = await photoJobs[idx];
          if (!photo) {
            i += 1;
            continue;
          }
          const id = addPhotoAt(wx, wy, { ...photo, boardId });
          if (useWorkspace.getState().currentBoardId === SYSTEM_BOARD_ID) {
            createdOnSystemBoard.push(id);
          }
          i += 1;
          continue;
        }
        const block = await storeFileBlock(file);
        if (!block) {
          i += 1;
          continue;
        }
        // cmd-z-undo 웨이브 3: 파일 하나의 메모 만들기·채우기는 기록 1단계.
        const id = runAsUserAction(
          () => {
            const created = addCardAt("text", wx, wy);
            setEditing(null);
            setContent(created, block);
            return created;
          },
          { creates: true },
        );
        if (useWorkspace.getState().currentBoardId === SYSTEM_BOARD_ID) {
          createdOnSystemBoard.push(id);
        }
        i += 1;
      }
      // 임시 숨김(2026-09-22 사용자 결정): "이 메모는 무소속이에요 / 새 프로젝트" 토스트.
      // 되돌리려면 주석을 푼다.
      // if (createdOnSystemBoard.length > 0) {
      //   pushToast({
      //     tone: "calm",
      //     title: t("workspace.system.drop.toastTitle"),
      //     body: t("workspace.system.drop.toastBody"),
      //     duration: 6000,
      //     action: {
      //       label: t("workspace.system.drop.newBoard"),
      //       onClick: async () => {
      //         await Promise.all(createdOnSystemBoard.map((cid) => promoteCardToNewBoard(cid)));
      //       },
      //     },
      //   });
      // }
    })();
  };

  /* ─ Space + Delete/Backspace 키 처리 ─ */
  useEffect(() => {
    // 입력칸 판정은 undoKeys의 규칙 하나를 쓴다(코드 리뷰 웨이브 2 F5).
    const isTyping = () => isTypingTarget(document.activeElement);

    const onDown = (e: KeyboardEvent) => {
      if (windowOwnsKeys(e)) return;
      // 빈 캔버스 우클릭 메뉴가 열려 있으면 Escape는 메뉴 닫기만 수행한다.
      if (contextMenuOpen && e.key === "Escape") return;
      // FEAT-connectors: 연결 드래그 중이면 이 핸들러가 Escape를 먼저 잡아 부모 보드로
      // 튕기는 일이 없도록 모든 캔버스 단축키를 양보한다(dragSession이 취소를 처리).
      if (useWorkspace.getState().connectionDraft) return;
      if (!desktopMode && e.code === "Space" && !isTyping()) {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }
      // wall-marker n2: 마카·천을 든 동안의 키 — 다른 캔버스 키보다 우선.
      // Esc는 내려놓고, ⌘Z·⇧⌘Z는 안 들었을 때와 같다. 글 입력칸 안의 ⌘Z는 입력칸 몫.
      if (useWorkspace.getState().heldTool) {
        if (e.key === "Escape") {
          e.preventDefault();
          releaseTool();
        } else if (handleUndoKeyDown(e)) {
          e.preventDefault();
        }
        return; // 든 동안 삭제 등 다른 캔버스 키 차단
      }
      // wall-marker n6: 벽 획을 끌어 옮기는 중 Esc는 제자리로(묶음은 남는다, T19). 옮기는 중이 아니고
      // 묶음만 있으면 Esc가 묶음을 푼다 — 부모 캔버스로 올라가지 않는다.
      if (handleUndoKeyDown(e)) {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape" && !editingId && !isTyping()) {
        if (wallInputRef.current?.cancelMove()) {
          e.preventDefault();
          return;
        }
        if (useWorkspace.getState().selectedWallStrokeIds.length > 0) {
          e.preventDefault();
          useWorkspace.getState().selectWallStrokes([]);
          return;
        }
      }
      if (editingId) return;
      if (isTyping()) return;
      // 고른 벽 획은 Delete·Backspace로 지운다. 함께 고른 카드도 같이 — ⌘Z 한 번에 둘 다 돌아온다.
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        useWorkspace.getState().selectedWallStrokeIds.length > 0
      ) {
        e.preventDefault();
        const group = beginUndoGroup();
        useWorkspace.getState().deleteSelectedWallStrokes();
        if (selectedIds.length > 0) removeSelected();
        endUndoGroup(group);
        return;
      }
      // FEAT-connectors: 선 선택 중엔 Delete로 삭제, Esc로 선택 해제 (AC-5).
      const selectedConnectionId = useWorkspace.getState().selectedConnectionId;
      if (selectedConnectionId) {
        if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          useWorkspace.getState().removeConnection(selectedConnectionId);
        } else if (e.key === "Escape") {
          e.preventDefault();
          useWorkspace.getState().selectConnection(null);
        }
        return;
      }
      if (selectedIds.length === 0) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeSelected();
      } else if (e.key === "Escape") {
        clearSelection();
      }
    };

    const onUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };

    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [
    selectedIds,
    editingId,
    removeSelected,
    clearSelection,
    releaseTool,
    contextMenuOpen,
    desktopMode,
  ]);

  /* ─ 휠: 쓸기·휠=이동, 오므리기·⌘+휠=줌 (desktopMode에서는 캔버스 1:1 고정: 일반 스크롤은 통과, 핀치·단축키 줌은 차단) ─ */
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (desktopMode) {
        if (e.ctrlKey) {
          e.preventDefault();
        }
        return;
      }
      // spec 030: 오므리기(트랙패드 핀치는 ctrlKey=true)와 ⌘+휠만 확대·축소.
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const dy = wheelPixels(e.deltaY, e.deltaMode);
        const step = Math.sign(dy) * Math.min(Math.abs(dy), WHEEL_ZOOM_MAX_STEP);
        const factor = Math.exp(-step / WHEEL_ZOOM_DIVISOR);
        markZoomGesture();
        zoomAt(factor, sx, sy);
        return;
      }
      // 높이를 정한 카드의 넘친 글은 그 칸이 스크롤한다 — 더 갈 수 없을 때만 판을 옮긴다.
      if (canScrollInFixedCard(e.target, e.deltaY)) return;
      e.preventDefault();
      // 두 손가락 쓸기·마우스 휠은 판 이동 — 트랙패드와 마우스를 가르지 않는다(주인 결정).
      // 쓸어 올리면(deltaY>0) 판 아래쪽이 보이게 판을 위로 옮긴다. 배율은 그대로.
      panBy(-wheelPixels(e.deltaX, e.deltaMode), -wheelPixels(e.deltaY, e.deltaMode));
    };
    el.addEventListener("wheel", onWheel, { passive: false });

    if (!desktopMode) {
      return () => el.removeEventListener("wheel", onWheel);
    }

    const onGesture: EventListener = (e) => {
      e.preventDefault();
    };
    const onZoomShortcut = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_" || e.key === "0") {
        e.preventDefault();
      }
    };
    el.addEventListener("gesturestart", onGesture, { passive: false });
    el.addEventListener("gesturechange", onGesture, { passive: false });
    window.addEventListener("keydown", onZoomShortcut);

    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGesture);
      el.removeEventListener("gesturechange", onGesture);
      window.removeEventListener("keydown", onZoomShortcut);
    };
  }, [zoomAt, panBy, desktopMode]);

  /* ─ Space+drag / 미들 마우스 팬 — capture phase로 등록해 카드 위에서도 가로챔 ─ */
  useEffect(() => {
    if (desktopMode) return;
    const el = canvasRef.current;
    if (!el) return;

    const onMouseDownCapture = (e: MouseEvent) => {
      const isMiddle = e.button === 1;
      const isSpacePan = spaceDown && e.button === 0;
      if (!isMiddle && !isSpacePan) return;

      e.preventDefault();
      e.stopPropagation();
      setPanning(true);
      let lastX = e.clientX;
      let lastY = e.clientY;

      const onMove = (ev: MouseEvent) => {
        panBy(ev.clientX - lastX, ev.clientY - lastY);
        lastX = ev.clientX;
        lastY = ev.clientY;
      };
      const onUp = () => {
        setPanning(false);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    };

    el.addEventListener("mousedown", onMouseDownCapture, true);
    return () =>
      el.removeEventListener("mousedown", onMouseDownCapture, true);
  }, [spaceDown, panBy, desktopMode]);

  /* ─ FEAT-first-wall n4: 빈 곳 두 번 누르기 → 그 자리에 기본 노랑 포스트잇 ─
   * 카드·UI 위는 target이 캔버스 바탕이 아니라 걸러진다(마카 모드는 D7: 만들지 않는다).
   * 색은 저장하지 않는다 — 빈 값이 기본 노랑이다. 빈 채로 떠나도 남긴다(D6). */
  const onDoubleClick = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    if (toolHeld || spaceDown || !canCreateCards()) return;
    // 펜으로 방금 두 번 찍었다면(D5) 그건 점 두 개지 포스트잇 만들기가 아니다.
    if (Date.now() - (wallInputRef.current?.lastDrawAt() ?? 0) < WALL_DRAW_DBLCLICK_GUARD_MS) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    const v = useWorkspace.getState().viewport;
    const wx = (e.clientX - rect.left - v.x) / v.scale;
    const wy = (e.clientY - rect.top - v.y) / v.scale;
    addCardAt("text", wx, wy);
  };

  /* ─ 빈 손으로 벽 획을 누르면 그 획 하나를 고른다 — 카드처럼(shift 등이면 더한다).
   * 메모판 위 획도 판보다 먼저 잡는다. 다른 카드 위는 카드가 이긴다. ─ */
  const onMouseDownCapture = (e: React.MouseEvent) => {
    if (e.button !== 0 || spaceDown) return;
    const ws = useWorkspace.getState();
    if (ws.heldTool || ws.wallStrokes.length === 0) return;
    const target = e.target as Element;
    if (target !== e.currentTarget) {
      const cardId = target.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
      if (!cardId || ws.cards.find((c) => c.id === cardId)?.kind !== "frame") return;
    }
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const v = ws.viewport;
    const bx = (e.clientX - rect.left - v.x) / v.scale;
    const by = (e.clientY - rect.top - v.y) / v.scale;
    const tol = STROKE_CLICK_TOLERANCE_PX / v.scale;
    const under = wallStrokesTouching(ws.wallStrokes, {
      left: bx - tol,
      top: by - tol,
      right: bx + tol,
      bottom: by + tol,
    });
    const top = under[under.length - 1];
    if (!top) return;
    e.preventDefault();
    e.stopPropagation();
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (!additive) clearSelection();
    ws.selectWallStrokes(additive ? [...ws.selectedWallStrokeIds, top] : [top]);
  };

  /* ─ 빈 캔버스 좌클릭 → rubber-band 박스 시작 (modifier 없으면 선택 치환, 있으면 합집합) ─ */
  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if (spaceDown) return;
    // wall-marker n4: 마카·천을 들면 획의 주인이 있는 자리의 끌기는 고르기 상자가 아니라 획이다.
    if (useWorkspace.getState().heldTool && strokeOwnerOf(e.target, e.currentTarget).kind !== "none") {
      return;
    }
    // 고르지 않은 판의 바탕에서 시작한 끌기도 고르기 상자다 — 판 자신은 고르지 않는다.
    const originFrameId = frameMarqueeStarts.get(e.nativeEvent) ?? null;
    if (e.target !== e.currentTarget && !originFrameId) return;

    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;

    setMarquee({
      startX: sx,
      startY: sy,
      endX: sx,
      endY: sy,
      additive,
      active: false,
    });

    const onMove = (ev: MouseEvent) => {
      const ex = ev.clientX - rect.left;
      const ey = ev.clientY - rect.top;
      const dist = Math.hypot(ex - sx, ey - sy);
      setMarquee((m) =>
        m
          ? {
              ...m,
              endX: ex,
              endY: ey,
              active: m.active || dist > MARQUEE_THRESHOLD,
            }
          : m,
      );
    };

    const onUp = (ev: MouseEvent) => {
      const ex = ev.clientX - rect.left;
      const ey = ev.clientY - rect.top;
      const dist = Math.hypot(ex - sx, ey - sy);

      if (dist <= MARQUEE_THRESHOLD && originFrameId) {
        // 판 바탕을 누르기만 했다 — 판을 고른다(⇧·⌘면 더하거나 뺀다).
        const ws = useWorkspace.getState();
        if (additive) ws.toggleSelect(originFrameId);
        else ws.selectOne(originFrameId);
        setMarquee(null);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        return;
      }
      if (dist <= MARQUEE_THRESHOLD) {
        // 단순 클릭 → modifier 없으면 선택 해제(카드도, 고른 벽 획 묶음도)
        if (!additive) {
          clearSelection();
          useWorkspace.getState().selectWallStrokes([]);
        }
        setMarquee(null);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        return;
      }

      // 박스와 교차한 카드 ids 계산 — DOM 실제 bbox 기준
      const canvasEl = canvasRef.current;
      const boxL = Math.min(sx, ex);
      const boxT = Math.min(sy, ey);
      const boxW = Math.abs(ex - sx);
      const boxH = Math.abs(ey - sy);
      const hits: string[] = [];
      if (canvasEl) {
        const cardEls = canvasEl.querySelectorAll<HTMLElement>(
          "[data-card-id]",
        );
        cardEls.forEach((el) => {
          const r = el.getBoundingClientRect();
          const cx = r.left - rect.left;
          const cy = r.top - rect.top;
          if (rectsIntersect(boxL, boxT, boxW, boxH, cx, cy, r.width, r.height)) {
            const id = el.dataset.cardId;
            if (id && id !== originFrameId) hits.push(id);
          }
        });
      }
      selectMany(hits, additive);

      // wall-marker n6: 상자에 조금이라도 닿은 벽 획을 묶는다(카드 선택과 별개 묶음).
      // 상자 좌표(화면)를 보드 좌표로 바꿔 획 경계 상자 → 점·선분 순으로 판정한다.
      const ws = useWorkspace.getState();
      const v = ws.viewport;
      const boardBox = {
        left: (boxL - v.x) / v.scale,
        top: (boxT - v.y) / v.scale,
        right: (boxL + boxW - v.x) / v.scale,
        bottom: (boxT + boxH - v.y) / v.scale,
      };
      const wallHits = wallStrokesTouching(ws.wallStrokes, boardBox);
      ws.selectWallStrokes(
        additive ? [...ws.selectedWallStrokeIds, ...wallHits] : wallHits,
      );

      setMarquee(null);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  /* ─ 데스크톱·간편모드 진입 시 원형 팔레트 SVG 아이콘을 미리 래스터화·디코딩 ─ */
  useEffect(() => {
    preloadRadialPaletteIcons();
  }, []);

  /* ─ 데스크톱 오버레이 자동 공존: 카드·팔레트·모달 사각형만 캡처하고 빈 바탕화면은 통과 ─ */
  const forceDesktopCaptureAll =
    draggingId !== null ||
    connectionDraft !== null ||
    contextMenuOpen ||
    expandedCardId !== null ||
    templatePickerOpen ||
    deleteDialogBoardId !== null ||
    trashOpen;

  const hitRegionDepsKey = useMemo(() => {
    const cardsSig = cards
      .map(
        (c) =>
          `${c.id}:${Math.round(c.x)},${Math.round(c.y)},${Math.round(c.width)},${Math.round(c.height ?? 0)}`,
      )
      .join("|");
    return `${viewport.x.toFixed(1)},${viewport.y.toFixed(1)},${viewport.scale.toFixed(3)}|${cardsSig}`;
  }, [cards, viewport.x, viewport.y, viewport.scale]);

  useDesktopHitRegionSync({
    enabled: desktopMode,
    forceCaptureAll: forceDesktopCaptureAll,
    depsKey: hitRegionDepsKey,
  });

  /* ─ 네이티브 메뉴·브리지(`moss:open-palette`)로 원형 메모 팔레트 열기 ─ */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenPalette = (e: Event) => {
      const ws = useWorkspace.getState();
      if (!(ws.desktopMode || ws.simpleMode)) return;
      const el = canvasRef.current;
      const rect = el?.getBoundingClientRect() ?? {
        left: 0,
        top: 0,
        width: window.innerWidth,
        height: window.innerHeight,
      };
      const detail = (e as CustomEvent<CreateNoteOptions | undefined>).detail;
      const screenX =
        typeof detail?.clientX === "number" && Number.isFinite(detail.clientX)
          ? detail.clientX
          : rect.left + rect.width / 2;
      const screenY =
        typeof detail?.clientY === "number" && Number.isFinite(detail.clientY)
          ? detail.clientY
          : rect.top + rect.height / 2;
      const world = clientToWorld(screenX, screenY, rect, ws.viewport);
      setContextMenu({
        screenX,
        screenY,
        worldX: world.x,
        worldY: world.y,
        openedAt: Date.now(),
        kind: "cards",
      });
    };
    window.addEventListener(MOSS_OPEN_PALETTE_EVENT, onOpenPalette);
    return () => window.removeEventListener(MOSS_OPEN_PALETTE_EVENT, onOpenPalette);
  }, []);

  /* ─ 빈 캔버스 우클릭 → 새 카드 원형 팔레트 ─
   * 기존 카드([data-card-id])나 편집 중인 에디터 위 우클릭은 가로채지 않는다. */
  const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (spaceDown) return;
    // 마카·천을 든 동안은 벽 어디서나 색·굵기 원형 팔레트를 연다.
    const onWall =
      e.target instanceof Element && e.target.closest("[data-canvas-world]") !== null;
    if (toolHeld ? !(onWall || e.target === e.currentTarget) : !isEmptyCanvasTarget(e.target, e.currentTarget)) {
      return;
    }
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    const world = clientToWorld(
      e.clientX,
      e.clientY,
      rect,
      useWorkspace.getState().viewport,
    );
    setContextMenu({
      screenX: e.clientX,
      screenY: e.clientY,
      worldX: world.x,
      worldY: world.y,
      openedAt: Date.now(),
      kind: toolHeld ? "marker" : "cards",
    });
  };

  const handleContextSelect = (id: string) => {
    const itemId = id as RadialPaletteItemId;
    if (!contextMenu) return;
    const { worldX, worldY } = contextMenu;
    setContextMenu(null);
    if (itemId !== "marker" && !canCreateCards()) return;
    switch (itemId) {
      case "memo":
        addCardAt("text", worldX, worldY);
        break;
      case "todo":
        runAsUserAction(
          () => {
            const id = addCardAt("text", worldX, worldY);
            setContent(id, "- [ ] ");
            setEditing(id);
          },
          { creates: true },
        );
        break;
      case "link":
        runAsUserAction(
          () => {
            const id = addCardAt("text", worldX, worldY);
            setContent(id, EMPTY_LINK_CONTENT);
            setEditing(id);
          },
          { creates: true },
        );
        break;
      case "photo":
        addPhotoAt(worldX, worldY);
        break;
      case "textbox":
        addCardAt("textbox", worldX, worldY);
        break;
      case "frame":
        addFrameAt(worldX, worldY);
        break;
      case "marker": {
        const ws = useWorkspace.getState();
        ws.holdMarker(ws.lastMarkerColor);
        break;
      }
    }
  };

  /* ─ FEAT-collab-auth n7: 커서 world 좌표를 Awareness로 (스토어가 스로틀) ─ */
  const onCanvasMouseMove = (e: React.MouseEvent) => {
    // 매 mousemove마다 getBoundingClientRect(강제 레이아웃)를 다시 재지 않는다 —
    // ResizeObserver가 갱신해 둔 canvasRect를 재사용한다(P2).
    const v = useWorkspace.getState().viewport;
    publishCursor(
      (e.clientX - canvasRect.left - v.x) / v.scale,
      (e.clientY - canvasRect.top - v.y) / v.scale,
    );
  };

  const cursorClass = panning
    ? "cursor-grabbing"
    : spaceDown
      ? "cursor-grab"
      : "cursor-default";

  return (
    <div
      ref={canvasRef}
      data-canvas-root="true"
      data-desktop-mode={desktopMode ? "true" : undefined}
      data-space-pan={spaceDown || undefined}
      onMouseDownCapture={onMouseDownCapture}
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      // wall-marker n4: 벽 획 입력 — 포스트잇 위·캔버스 UI 위인지는 레이어가 가린다.
      onPointerDown={(e) => wallInputRef.current?.onPointerDown(e)}
      onPointerMove={(e) => wallInputRef.current?.onPointerMove(e)}
      onPointerUp={(e) => wallInputRef.current?.onPointerUp(e)}
      onPointerCancel={(e) => wallInputRef.current?.onPointerCancel(e)}
      onMouseMove={onCanvasMouseMove}
      onDragOver={onCanvasDragOver}
      onDrop={onCanvasDrop}
      className={`relative h-full overflow-clip ${desktopMode ? "bg-transparent" : "bg-bg"} ${cursorClass}`}
      style={{
        // moss/140: 한 손가락 팬·핀치는 useTouchCanvas 가 받는다. manipulation 이면 브라우저가
        // 팬을 가져가 끌기 중 pointercancel 이 와 판이 멈춘다. 스크롤 상자(overflow auto)
        // 안은 그 상자에서 touch-action 계산이 끊겨 제 스크롤을 그대로 한다.
        touchAction: "none",
        ...(heldTool ? { cursor: heldToolCursor(heldTool) } : {}),
      }}
    >
      {/* world layer — viewport transform 적용. 사용자 카드는 항상 렌더한다.
          FEAT-boards AC-4: 보드 전환 시 200ms ease-out fade. */}
      <div
        ref={worldRef}
        data-canvas-world="true"
        data-board-transitioning={boardTransitioning ? "true" : "false"}
        data-zoom-tier={zoomTier(settledScale)}
        className="absolute left-0 top-0 origin-top-left transition-opacity duration-200 ease-out"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
          transformOrigin: "0 0",
          // 화면 크기를 고정할 요소(판 선·이름표, 메모 제목)가 곱해 쓰는 줌의 역수.
          // 확대 손짓 중에는 붙들어 둔다(zoomGesture).
          "--zoom-inv": 1 / settledScale,
          willChange: WORLD_WILL_CHANGE,
          opacity: boardTransitioning ? 0 : 1,
        } as CSSProperties}
      >
        {/* wall-marker n4: 벽 획 — 연결선과 카드 아래(D5). 월드 변환 안이라 보드 좌표 그대로 깐다. */}
        <WallStrokeLayer
          ref={wallInputRef}
          hostRef={canvasRef}
          suspended={spaceDown}
        />
        {paintedCards.map((card) => (
          <DraggableCard key={card.id} card={card} />
        ))}
        {/* FEAT-connectors: 연결선(카드 아래) + hover/드래그 연결점(카드 위 오버레이). */}
        <ConnectorLayer />
        <ConnectionHandlesLayer cards={cards} />
        {/* FEAT-collab-auth n7: 원격 드래그 잔상 → 선택 테두리 → 커서 순서. */}
        <DragGhostLayer />
        <RemoteSelectionLayer />
        <RemoteCursorsLayer />
      </div>

      {/* 040: 2장 이상 고르면 선택 묶음 위 정렬 막대. */}
      <AlignBar />
      {!desktopMode && isWallEmpty(cards, wallStrokeCount) && (
        <div
          className="pointer-events-none absolute inset-0 transition-opacity duration-200 ease-out"
          style={{ opacity: boardTransitioning ? 0 : 1 }}
        >
          <SystemBoardEmpty />
        </div>
      )}

      {/* FEAT-home AC-1: 시스템 보드 + 메모 ≥ 10 → 큐레이팅 카드 (휴리스틱 MVP).
          가상 카드 — viewport 변환을 받지 않는 screen-fixed 레이어로 렌더해
          selection/drag/zoom 시스템과 완전히 격리된다 (AC-5 자동 충족).
          현재 휴리스틱 UX 미숙으로 임시 비활성화 — 다듬은 뒤 복원. */}
      {false &&
        currentBoardId === SYSTEM_BOARD_ID &&
        cards.length >= SYSTEM_EMPTY_THRESHOLD && (
          <div
            className="pointer-events-none absolute inset-0 transition-opacity duration-200 ease-out"
            style={{ opacity: boardTransitioning ? 0 : 1 }}
          >
            <SystemBoard />
          </div>
        )}

      {/* rubber-band 다중선택 박스 (screen 좌표, viewport 변환 받지 않음) */}
      {marquee && marquee.active && (
        <div
          className="pointer-events-none absolute z-[var(--z-selection)]"
          style={{
            left: Math.min(marquee.startX, marquee.endX),
            top: Math.min(marquee.startY, marquee.endY),
            width: Math.abs(marquee.endX - marquee.startX),
            height: Math.abs(marquee.endY - marquee.startY),
            background: "rgba(47, 107, 224, 0.08)",
            border: "1px solid rgba(47, 107, 224, 0.5)",
            borderRadius: 2,
          }}
        />
      )}

      {/* FEAT-memo-fulltext-search (W4): 검색 박스 + 강조/dim 오버레이. */}
      <MemoSearchLayer />
      {/* FEAT-trash: 독 옆 휴지통 패널. */}
      <TrashPanel />

      {/* spec/simple-mode AC-1: 간편모드에서는 줌바를 그리지 않는다(휠·터치 줌은 그대로). */}
      {!simpleMode && <ZoomBar />}
      {contextMenu?.kind === "marker" && (
        <MarkerRadialMenu
          key={`${contextMenu.screenX}:${contextMenu.screenY}:${contextMenu.openedAt}`}
          x={contextMenu.screenX}
          y={contextMenu.screenY}
          onClose={closeContextMenu}
        />
      )}
      {contextMenu?.kind === "cards" && (
        <CanvasContextMenu
          key={`${contextMenu.screenX}:${contextMenu.screenY}:${contextMenu.openedAt}`}
          x={contextMenu.screenX}
          y={contextMenu.screenY}
          onSelect={handleContextSelect}
          onClose={closeContextMenu}
        />
      )}
      <MobileCardActions canvasRef={canvasRef} />
      <MobileUndoButton />
    </div>
  );
}
