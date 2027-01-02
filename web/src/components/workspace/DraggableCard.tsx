"use client";

import { touchCardDrags, type TouchDrag } from "./touchCanvas";
import { useTouchControls } from "./useTouchControls";
import { useMobileCanvas } from "./mobileCanvas";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { animate } from "motion/react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  useWorkspace,
  cardCenter,
  findOwningFrame,
  type Card,
} from "@/state/workspace";
import { registerBoardLeave } from "@/state/editFlush";
import { CardContent } from "./cards/CardContent";
import { StickyStrokeLayer, type StickyStrokeHandle } from "./StickyStrokeLayer";
import { memoFace } from "./cards/text/face";
import controlStyles from "./canvasControls.module.css";
import { isExpandable } from "./cards/_shared/expandable";
import { StickerRotateHandle } from "./StickerRotateHandle";
import { ResizeHandles } from "./ResizeHandles";
import { CORNER_OUTSET } from "./handleGeometry";
import { putFrameBackground } from "./frameBackground";
import {
  cardTilt,
  isPlainText,
  formatDeg,
  isMemoColor,
  MEMO_COLORS,
  MEMO_DEFAULT_TINT,
  memoBaseTransform,
  memoLiftedTransform,
  type MemoColor,
} from "./memoVariety"; // FEAT-memo-variety
import { ExpandIcon } from "@/components/icons";
import { useT } from "@/i18n/Provider";
import { nextTiltAngle } from "./dragTilt";
import { isPenDevice } from "@/state/marker/penInput";
import { strokeOwnerOfCard } from "@/state/marker/strokeOwner";
import { beginUndoGroup, endUndoGroup, type UndoGroupToken } from "@/state/ydoc/undo";
import { canEditCanvas, notifyCanvasViewOnly } from "@/state/canvasEdit";
import { useShare } from "@/state/share/store";
import { MemoStyleToolbarLayer } from "./cards/text/MemoStyleToolbar";

/** 판 바탕에서 시작한 누름 → 그 판 id. 캔버스가 이 누름으로 판 안 고르기 상자를 연다. */
export const frameMarqueeStarts = new WeakMap<Event, string>();

const DRAG_THRESHOLD = 3; // px — 이 거리 넘으면 드래그로 인식

/** 입력칸에서 시작한 끌기 동안 글자 선택을 커서로 접고 글자 끌어 놓기를 막는다. 돌려준 함수가 푼다. */
function holdCaret(input: HTMLInputElement): () => void {
  const caret = input.selectionStart ?? input.value.length;
  const collapse = () => {
    if (input.selectionStart !== input.selectionEnd) input.setSelectionRange(caret, caret);
  };
  const block = (ev: Event) => ev.preventDefault();
  collapse();
  input.addEventListener("select", collapse);
  input.addEventListener("selectionchange", collapse);
  input.addEventListener("dragstart", block);
  return () => {
    collapse();
    input.removeEventListener("select", collapse);
    input.removeEventListener("selectionchange", collapse);
    input.removeEventListener("dragstart", block);
  };
}

const FRAME_BG_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";

/**
 * FEAT-drag-tilt: 놓은 뒤 0도로 돌아오는 스프링. 2~3회 흔들리다 선다.
 * (motion spring — 손으로 만져 맞춘다.)
 */
const TILT_SPRING = { stiffness: 320, damping: 18, mass: 0.6 } as const;

/**
 * FEAT-drag-tilt: 동적 기울기 중 transform. React가 이 문자열만 소유하고, 드래그 코드는
 * CSS 변수(--tilt, --px, --py, --lift-scale)만 쓴다. 문자열이 안 바뀌니 리렌더가
 * 직접 쓴 각도를 덮지 않는다.
 *
 * 오른쪽부터 적용된다: 메모 고유 각도(중심 기준) → 잡은 지점(--px,--py, 중심에서의
 * 오프셋)을 축으로 확대·흔들림. transform-origin을 옮기지 않으니 흔들림이 0이면
 * 정확히 고유 각도만 남아 들고 놓을 때 위치가 튀지 않는다.
 * 폴백은 항등이다 — 변수를 지운 뒤 tiltActive가 내려가기 전 한 프레임도 제자리다.
 */
function tiltTransform(baseDeg: number): string {
  const p = "var(--px, 0px), var(--py, 0px)";
  const negP = "calc(-1 * var(--px, 0px)), calc(-1 * var(--py, 0px))";
  return `translate(${p}) rotate(var(--tilt, 0deg)) scale(var(--lift-scale, 1)) translate(${negP}) rotate(${formatDeg(baseDeg)}deg)`;
}
const TILT_VARS = ["--tilt", "--px", "--py", "--lift-scale"] as const;

/**
 * FEAT-frame-feel T4/D4: 따라 흔들림을 주는 멤버 상한. 판 하나에 31장 이상이면
 * 판 윗변에 가까운 순으로 30장까지만 흔든다(AC-13). 화면 밖(가상화로 미마운트된)
 * 멤버는 DOM에서 못 찾아 자연히 빠진다.
 */
const WOBBLE_MAX_MEMBERS = 30;

/**
 * FEAT-frame-feel T2: 메모 한 장을 놓으면 속하게 될 판 id — 소속 판정과 같은
 * [[findOwningFrame]]·[[cardCenter]]를 쓴다(AC-3: 강조 결과 = 드롭 뒤 frameId).
 * 판이 겹치면 findOwningFrame의 배열 뒤 우선 규칙이 그대로 적용된다.
 */
function computeDropTargetFrameId(cardId: string): string | null {
  const st = useWorkspace.getState();
  const dragged = st.cards.find((c) => c.id === cardId);
  if (!dragged) return null;
  const frames = st.cards.filter((c) => c.kind === "frame");
  return findOwningFrame(frames, cardCenter(dragged))?.id ?? null;
}

/** FEAT-frame-feel D7: 넣기 강조 — 판 안쪽 3px 링. 브라우저에서 보고 조정하는 가결정 색. */
export const FRAME_HIGHLIGHT_RING = "inset 0 0 0 3px rgba(154, 205, 50, 0.6)";

/**
 * FEAT-frame-feel T3/AC-6: 놓아서 이 판에 새로 속한 메모의 "착" 모션 — 살짝
 * 눌렸다가 튀어나온다. 400ms 안에 끝나고, 끝나면 WAAPI가 사라져 메모의 원래
 * transform(고유 각도)이 그대로 드러난다.
 */
function playSnap(el: HTMLElement, baseDeg: number) {
  if (typeof el.animate !== "function") return;
  const t = `rotate(${formatDeg(baseDeg)}deg)`;
  el.animate(
    [
      { transform: `${t} scale(1)` },
      { transform: `${t} scale(0.93)`, offset: 0.35 },
      { transform: `${t} scale(1.04)`, offset: 0.7 },
      { transform: `${t} scale(1)` },
    ],
    { duration: 320, easing: "ease-out" },
  );
}

/**
 * P1: 카드 하나가 바뀌지 않았으면 다시 그리지 않는다. 드래그·가상화 중
 * 부모(Canvas)가 리렌더돼도 `card` 참조가 같으면 건너뛴다.
 */
/** 이 배율보다 줄여 보면 폰에서 펼치기 단추를 숨긴다. */
const EXPAND_BUTTON_MIN_SCALE = 0.75;

/**
 * 펜이 닿은 것으로는 길게 눌러 여는 메뉴의 타이머를 켜지 않는다. 펜 입력은 벽 레이어가 캡처해
 * 카드에 움직임·뗌이 오지 않아 타이머가 남는다. Radix는 defaultPrevented면 타이머를 건너뛴다.
 * 진짜 preventDefault()는 이어 오는 mousedown까지 없애므로 React 이벤트의 표시만 세운다.
 */
function skipPenLongPress(e: React.PointerEvent): void {
  if (e.pointerType === "pen") Object.defineProperty(e, "defaultPrevented", { value: true });
}

export const DraggableCard = memo(function DraggableCard({ card }: { card: Card }) {
  const t = useT();
  const moveCard = useWorkspace((s) => s.moveCard);
  const moveSelectedBy = useWorkspace((s) => s.moveSelectedBy);
  // n3 D4: 드래그 종료 시 좌표를 Y.Doc에 한 번 쓴다.
  const commitMove = useWorkspace((s) => s.commitMove);
  // FEAT-sticky-redesign: 메모판 이동(멤버 동반) + 드롭 종료 시 소속 재판정.
  const moveFrame = useWorkspace((s) => s.moveFrame);
  const resolveMembership = useWorkspace((s) => s.resolveMembership);
  const setContent = useWorkspace((s) => s.setContent);
  const selectOne = useWorkspace((s) => s.selectOne);
  const toggleSelect = useWorkspace((s) => s.toggleSelect);
  const setEditing = useWorkspace((s) => s.setEditing);
  const setExpandedCard = useWorkspace((s) => s.setExpandedCard);
  // FEAT-trash-drag: 독의 휴지통 위로 카드를 끌어 버리기 — 드롭 하이라이트 플래그.
  const setDropTargetTrash = useWorkspace((s) => s.setDropTargetTrash);
  // finder-folders N8: 탭이나 Finder 안 캔버스 위로 카드를 끌어 그 캔버스로 옮기기.
  const moveCardsToCanvas = useWorkspace((s) => s.moveCardsToCanvas);
  const setDropTargetCanvas = useWorkspace((s) => s.setDropTargetCanvas);
  // FEAT-frame-feel T2/T4: 넣기 강조 대상 판과, 흔들리는 판 — 휘발 상태.
  const setDropTargetFrame = useWorkspace((s) => s.setDropTargetFrame);
  const setWobbleFrame = useWorkspace((s) => s.setWobbleFrame);
  // FEAT-frame-image-template: 판 우클릭 → 배경 이미지 올리기·바꾸기·지우기.
  const clearFrameBackground = useWorkspace((s) => s.clearFrameBackground);
  const frameBgInputRef = useRef<HTMLInputElement>(null);
  const setMemoColor = useWorkspace((s) => s.setMemoColor);
  const boardId = useWorkspace((s) => s.currentBoardId);
  // 공유 정보가 바뀌면 다시 그린다 — 판정은 canEditCanvas 한 곳이 한다.
  useShare((s) => (boardId ? s.byBoard[boardId] : undefined));
  const editable = canEditCanvas(boardId);
  // 드래그 grab/drop 손맛: 들어올린 카드에 lift 시각효과(scale/shadow/z).
  const setDragging = useWorkspace((s) => s.setDragging);
  // wall-marker n2: 마카·천을 들고 있으면 포스트잇을 끌거나 고칠 수 없다(T7). 펜을 쓰는 기기의 손가락은 끈다.
  const toolHeld = useWorkspace((s) => s.heldTool !== null);
  /**
   * 카드별 atomic selector — 자기 ID에 대한 boolean만 구독.
   * selectedIds 배열 전체를 구독하면 다른 카드 선택/해제 때마다 모든 카드가 리렌더.
   * 100+ 카드에서 lag spike의 근본 원인.
   */
  const selected = useWorkspace((s) => s.selectedIds.includes(card.id));
  // 손가락 화면의 펼치기 단추는 판과 함께 커지고 줄어든다 — 줄여 볼 때는 숨긴다.
  const zoomedIn = useWorkspace((s) => s.viewport.scale >= EXPAND_BUTTON_MIN_SCALE);
  const touchControls = useTouchControls();
  const mobileOperation = useMobileCanvas((s) => s.operation);
  const editing = useWorkspace((s) => s.editingId === card.id);
  // 고르지 않은 판의 바탕은 끌어도 고르기 상자가 되므로 손 모양을 보이지 않는다(onPointerDown과 같은 조건).
  const simpleMode = useWorkspace((s) => s.simpleMode);
  const frameBodyMarquee = card.kind === "frame" && !touchControls && !simpleMode && !selected;
  /**
   * 리사이즈 핸들 노출 조건 — 자기 카드가 유일하게 선택된 경우.
   * `selectedIds.length`만 구독하면 다른 카드 선택/해제 때마다 200+ 카드가 리렌더되어
   * atomic selector 최적화(line 27)가 무력화된다. boolean 결과로 좁혀 자기 변화만 본다.
   */
  const isOnlySelected = useWorkspace(
    (s) => s.selectedIds.length === 1 && s.selectedIds[0] === card.id,
  );
  /**
   * 들어올림(lift) 여부 — 자기가 잡힌 카드이거나, 묶음 드래그 중이고 선택에 포함된 경우.
   * 단일 boolean으로 좁혀 lift 값이 실제로 바뀌는 카드만 리렌더(line 43 최적화와 동일 철학).
   * 비선택 카드는 묶음 드래그가 시작돼도 값이 false 그대로라 리렌더되지 않는다.
   */
  const lifted = useWorkspace(
    (s) =>
      s.draggingId === card.id ||
      (s.draggingMulti && s.selectedIds.includes(card.id)),
  );
  // spec 220: 붙은 카드의 층(0 보통·1 고름·2 들림) — 스티커는 늘 그 카드보다 한 층 위에 그린다.
  const holderLayer = useWorkspace((s) => {
    const on = card.kind === "sticker" ? card.stickerOn : undefined;
    if (on === undefined) return -1;
    if (s.draggingId === on || (s.draggingMulti && s.selectedIds.includes(on))) return 2;
    return s.selectedIds.includes(on) ? 1 : 0;
  });
  // 붙은 카드보다 앞에 놓인 카드가 있으면 스티커도 같은 층에 둬 함께 가려지게 한다.
  const holderCovered = useWorkspace((s) => {
    const on = card.kind === "sticker" ? card.stickerOn : undefined;
    const holder = on === undefined ? undefined : s.cards.find((c) => c.id === on);
    if (!holder) return false;
    return s.cards.some((c) => c.kind !== "frame" && c.kind !== "sticker" && (c.z ?? 0) > (holder.z ?? 0));
  });
  // KS-5 D5: 검색으로 날아온 카드 — 시작 시각을 구독해 같은 카드를 다시 골라도 처음부터 반짝인다.
  const flashStartedAt = useWorkspace((s) =>
    s.flashCardId === card.id ? s.flashStartedAt : null,
  );
  // FEAT-frame-feel T2: 놓으면 속하게 될 판 — 이 판에 강조 링을 켠다(boolean으로 좁혀 구독).
  const frameHighlighted = useWorkspace(
    (s) => card.kind === "frame" && s.dropTargetFrameId === card.id,
  );
  // FEAT-frame-feel T4: 멤버가 흔들리는 중인가 — 자기 판이 드래그되는 동안 transform을
  // tiltTransform으로 바꾼다. 각도 값 자체는 판 핸들러가 CSS 변수로 직접 쓴다.
  const wobbling = useWorkspace(
    (s) =>
      card.kind !== "frame" &&
      s.wobbleFrameId !== null &&
      s.wobbleFrameId === card.frameId,
  );
  // FEAT-memo-variety: 메모 고유 각도·색조는 id 해시로 정해진다. 비메모는 무변화.
  const penMode = useWorkspace((s) => s.penMode);
  const showResizeHandles =
    isOnlySelected && !editing && !penMode &&
    (!touchControls || (mobileOperation.kind === "resize" && mobileOperation.cardId === card.id));
  // spec 020: 데스크톱 크기 조절 칸은 변 바깥까지 잡혀야 한다. 잘리는 카드는 고른 동안만
  // overflow 대신 바깥으로 여백을 둔 clip-path 로 자른다. Chrome 은 overflow-clip-margin 을
  // 그리기에만 쓰고 잡기 판정에서는 4px 남짓만 넓혀, 변 바깥 칸이 잘 안 잡혔다.
  // 끄는 동안(lifted)은 크기 조절을 못 하니 clip-path 를 풀어 들기 그림자(0 10px 30px)가 잘리지 않게 한다.
  const resizeClipMargin = showResizeHandles && !touchControls && !lifted ? CORNER_OUTSET : 0;
  const baseTransform = memoBaseTransform(card, penMode);
  const liftedTransform = memoLiftedTransform(card);
  // FEAT-drag-tilt: 흔들림이 얹힐 고유 각도. memoBaseTransform과 같은 규칙(메모·함).
  const baseDeg = cardTilt(card);
  const getScale = () => useWorkspace.getState().viewport.scale;

  /**
   * FEAT-drag-tilt: 동적 기울기 중인지 — 드래그 임계 통과부터 스프링 안착 끝까지.
   * 이 동안 transform은 TILT_TRANSFORM이고, transform 전환(170ms)은 꺼서 rAF·스프링
   * 프레임이 지연과 싸우지 않게 한다.
   */
  const [tiltActive, setTiltActive] = useState(false);
  // 안착 스프링. 안착 중 다시 잡으면 멈춰야 옛 스프링과 새 드래그가 같은 변수에 쓰지 않는다.
  const settleAnimRef = useRef<{ stop: () => void } | null>(null);
  // cmd-z-undo n4: 드래그 1회 = 기록 1단계. 묶음은 첫 이동에서 열고 mouseup의 모든 길에서
  // 닫는다. 휴지통·함 흡수·내보내기 드롭은 그 동작이 끝난 뒤(flyInto의 done) 닫는다.
  const dragGroupRef = useRef<UndoGroupToken | null>(null);
  const flyGroupsRef = useRef(new Set<UndoGroupToken>());
  const touchDragRef = useRef<TouchDrag | undefined>(undefined);
  const dragListenersRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const flyGroups = flyGroupsRef.current;
    return () => {
      // 언마운트 정리: 리스너를 떼고 아직 안 닫힌 묶음을 닫는다.
      touchDragRef.current?.cancel();
      touchDragRef.current = undefined;
      dragListenersRef.current?.();
      dragListenersRef.current = null;
      endUndoGroup(dragGroupRef.current);
      dragGroupRef.current = null;
      for (const t of flyGroups) endUndoGroup(t);
      flyGroups.clear();
    };
  }, []);
  // FEAT-frame-feel T4: 판 드래그 종료 시 멤버들에 걸어 둔 안착 스프링들. 다시 잡으면
  // 옛 스프링을 멈춘다(FEAT-drag-tilt과 같은 규율).
  const wobbleSettleRef = useRef<{ stop: () => void } | null>(null);
  /**
   * FEAT-frame-feel T4: 이 판(card.id) 멤버들의 흔들림 변수를 지우고, 흔들림 상태가
   * 아직 이 판 것이면 내린다. 다른 판이 그새 흔들림을 가져갔으면 그 상태는 건드리지
   * 않는다 — 안착 스프링이 끝나는 순간 다른 판 드래그의 흔들림을 끄지 않게.
   */
  const clearWobble = () => {
    const st = useWorkspace.getState();
    for (const c of st.cards) {
      if (c.frameId !== card.id) continue;
      const el = document.querySelector<HTMLElement>(`[data-card-id="${c.id}"]`);
      if (el) for (const v of TILT_VARS) el.style.removeProperty(v);
    }
    if (st.wobbleFrameId === card.id) st.setWobbleFrame(null);
  };
  useEffect(
    () => () => {
      settleAnimRef.current?.stop();
      // 끄는 중이거나 안착 스프링 도중 판이 사라지면(삭제·보드 이동) 멤버가 기운 채
      // 굳거나 흔들림 상태가 남지 않게 치운다. 자기 판 일일 때만 돈다 — 가상화로
      // 카드가 대량 언마운트될 때 카드마다 전체 순회하지 않게.
      const settling = wobbleSettleRef.current;
      if (settling) {
        settling.stop();
        wobbleSettleRef.current = null;
      }
      if (settling || useWorkspace.getState().wobbleFrameId === card.id) clearWobble();
    },
    // clearWobble은 card.id만 읽는다 — 마운트 동안 id는 바뀌지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const endTilt = () => {
    const el = containerRef.current;
    if (el) for (const v of TILT_VARS) el.style.removeProperty(v);
    setTiltActive(false);
  };
  /** lift 종료 — 드래그 상태와 기울기 상태를 늘 함께 푼다. */
  const releaseLift = () => {
    setDragging(null);
    endTilt();
  };

  /**
   * card.height가 없을 때 ResizeHandles에 넘길 실측 높이.
   * useLayoutEffect로 paint 전에 동기 측정해 mount 직후 핸들 클릭 race를 방지.
   * 측정 실패(0) 대비 default 100을 두지만, 정상 흐름에선 첫 paint 전 실제 값으로 덮인다.
   */
  const containerRef = useRef<HTMLDivElement | null>(null);
  // wall-marker n5: 안 들고 펜으로 그을 때(D5) 껍데기의 pointerdown을 포스트잇 획 레이어로 넘긴다.
  const strokeRef = useRef<StickyStrokeHandle | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState(100);
  // 메모(text)는 정사각형 아이덴티티 — 저장된 height와 무관하게 렌더 높이 = width.
  // (옛 IndexedDB의 직사각 메모까지 이 한 곳에서 덮는다.)
  // spec/card-faces.md: 링크·할 일 앞면은 흰 카드라 내용 높이만큼만 — 정사각을 풀고 auto-grow.
  const faceCard = useMemo(
    () => card.kind === "textbox" || (card.kind === "text" && memoFace(card.content).t !== "paper"),
    [card.kind, card.content],
  );
  // T(textbox)도 높이를 저장하지 않는 auto-grow다. 흰 카드 앞면은 저장된 height를 그리는 데 쓰지 않는다.
  // 손잡이로 높이를 정한 메모·텍스트(fixedHeight)만 저장된 height를 그린다 — 넘친 글은 칸 안에서 스크롤된다.
  const fixedHeight = card.fixedHeight === true && card.height !== undefined && (card.kind === "text" || card.kind === "textbox");
  const cardHeight = fixedHeight ? card.height : faceCard ? undefined : card.kind === "text" ? card.width : card.height;
  const setFaceHeight = useWorkspace((s) => s.setFaceHeight);
  useLayoutEffect(() => {
    if (cardHeight !== undefined) return; // 명시 높이 있으면 측정 불필요
    const el = containerRef.current;
    if (!el) return;
    setMeasuredHeight(el.offsetHeight);
    // 연결선·선택 상자가 정사각이 아니라 실제 카드 높이를 쓰게 store에 알린다.
    if (faceCard) setFaceHeight(card.id, el.offsetHeight);
  // card.height는 deps에 넣지 않는다 — 다른 사용자가 잰 높이가 들어와 다시 재고 쓰는 핑퐁을 막는다.
  }, [cardHeight, faceCard, setFaceHeight, card.id, card.content, card.kind, card.title, card.width]);

  // 판 위에 새로 만들어져 바로 판에 속했으면 끌어 넣을 때와 같은 "착" 모션(snapCardId 주석).
  const snapNow = useWorkspace((s) => s.snapCardId === card.id);
  useEffect(() => {
    if (!snapNow) return;
    useWorkspace.getState().clearSnapCard();
    const el = containerRef.current;
    if (!el || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    playSnap(el, cardTilt(card));
  }, [snapNow, penMode, card]);

  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    lastWX: number;
    lastWY: number;
    moved: boolean;
    multi: boolean;
  } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    touchCardDrags.set(el, (point) => (touchDragRef.current = onMouseDown({
      ...point, button: 0, target: el, shiftKey: false, metaKey: false, ctrlKey: false,
      stopPropagation: () => {},
    }, true)));
    return () => { touchCardDrags.delete(el); };
  });

  const onMouseDown = (
    e: Pick<React.MouseEvent, "clientX" | "clientY" | "button" | "target" | "shiftKey" | "metaKey" | "ctrlKey" | "stopPropagation"> &
      Partial<Pick<React.MouseEvent, "nativeEvent">>,
    viaTouch = false,
  ): TouchDrag | undefined => {
    // 도구를 들면 드래그 대신 그리기다(DrawingLayer가 포인터 처리). 펜을 쓰는 기기의 손가락만 든 채로 옮긴다.
    if ((toolHeld && !(viaTouch && isPenDevice())) || penMode) return;
    // 제목 입력 위에서 누르면 글자 선택·커서 이동이라 끌지 않는다. 앞면 본문은
    // 읽기 전용이므로 편집 중이어도 종이 아무 데나 잡아 카드를 끌 수 있다.
    if (editing && (e.target as HTMLElement).closest("[data-memo-title-input]")) return;
    // spec/card-faces.md: 할 일 앞면의 제목·항목·상자는 편집 전에도 바로 누를 수 있다.
    // 편집 중 제목·항목 입력칸은 마우스로 끌면 카드가 움직인다 — 새 할 일은 카드가 거의 다 입력칸이다.
    const todoField =
      !touchControls &&
      e.button === 0 &&
      !(e.shiftKey || e.metaKey || e.ctrlKey) &&
      (e.target as HTMLElement).matches("input[data-todo-input]")
        ? (e.target as HTMLInputElement)
        : null;
    if (!todoField && (e.target as HTMLElement).closest("[data-todo-input], [data-link-input], [data-photo-pick]")) return;
    // FEAT-text-tool: textbox 편집 중 textarea·툴바 위에서는 드래그를 시작하지 않는다.
    if (
      editing &&
      (e.target as HTMLElement).closest(
        "[data-textbox-input], [data-textbox-toolbar], [data-board-name-input], [data-photo-caption-input]",
      )
    ) {
      return;
    }
    if (e.button !== 0) return; // 좌클릭만
    // 고르지 않은 판의 바탕을 마우스로 끌면 캔버스의 고르기 상자가 맡는다(Figma·FigJam).
    // 판은 이름표를 끌어 옮긴다. 이름표가 없는 간편모드와 터치는 지금처럼 바탕으로 옮긴다.
    if (
      card.kind === "frame" &&
      !viaTouch &&
      !touchControls &&
      e.nativeEvent &&
      !(e.target as HTMLElement).closest("[data-frame-label]")
    ) {
      const st = useWorkspace.getState();
      if (!st.simpleMode && !st.selectedIds.includes(card.id)) {
        frameMarqueeStarts.set(e.nativeEvent, card.id);
        return;
      }
    }
    e.stopPropagation();

    const modifier = e.shiftKey || e.metaKey || e.ctrlKey;
    if (modifier) {
      // 다중선택 토글만 수행, 드래그 시작하지 않음
      toggleSelect(card.id);
      return;
    }

    // 다중선택 중이고 자기가 포함되어 있으면 묶음 드래그 시작 (Figma 스타일).
    // mouseup 시 이동 없었으면 단일 선택으로 환원.
    const ids = useWorkspace.getState().selectedIds;
    // 함께 고른 벽 획이 있으면 카드 한 장이어도 묶음 드래그다 — 획도 같이 옮긴다.
    const wasInMulti =
      ids.includes(card.id) && (ids.length > 1 || useWorkspace.getState().selectedWallStrokeIds.length > 0);
    if (!wasInMulti) {
      selectOne(card.id);
    }

    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: card.x,
      originY: card.y,
      lastWX: card.x,
      lastWY: card.y,
      moved: false,
      multi: wasInMulti,
    };

    // FEAT-frame-feel T2: 메모 한 장 드래그 중 놓으면 속하게 될 판 id(휘발). store 상태를
    // 매 이동 읽지 않도록 여기 로컬에 최신값을 들고 강조 함수로만 내보낸다.
    let hoveredFrameId: string | null = null;
    // FEAT-trash-drag: 커서 아래 독 휴지통 버튼이 있는지. 단일·다중·판 단독 세 드래그
    // 모드 전부에서 돈다.
    let hoveredTrash = false;
    const findTrashUnder = (clientX: number, clientY: number): boolean => {
      const els = document.elementsFromPoint(clientX, clientY);
      for (const el of els) {
        if ((el as HTMLElement).closest?.('[data-dock-id="trash"]')) return true;
      }
      return false;
    };

    // finder-folders N8: 커서 아래 탭·Finder 안 캔버스(data-canvas-drop-board-id). 지금 캔버스는 뺀다.
    // moss/140: 출발이나 도착이 보기 전용이면 강조하지 않고(hoveredCanvasId 없음) 놓을 때 안내만 한다.
    let hoveredCanvasId: string | null = null;
    let hoveredBlockedCanvas = false;
    const findCanvasUnder = (clientX: number, clientY: number): { id: string; editable: boolean } | null => {
      const els = document.elementsFromPoint(clientX, clientY);
      for (const el of els) {
        const host = (el as HTMLElement).closest?.(
          "[data-canvas-drop-board-id]",
        ) as HTMLElement | null;
        if (!host) continue;
        const id = host.dataset.canvasDropBoardId ?? null;
        const from = useWorkspace.getState().currentBoardId;
        if (!id || id === from) return null;
        return { id, editable: canEditCanvas(from) && canEditCanvas(id) };
      }
      return null;
    };

    // FEAT-drag-tilt: 안착 중 다시 잡으면 옛 스프링을 멈추고 기울기 상태를 비운다.
    // 안 비우면 단순 클릭(드래그 없음)일 때 카드가 흔들리던 각도 그대로 굳는다.
    if (settleAnimRef.current) {
      settleAnimRef.current.stop();
      settleAnimRef.current = null;
      endTilt();
    }
    // FEAT-frame-feel T4: 멤버 안착 스프링 중 판을 다시 잡으면 옛 스프링을 멈추고,
    // 남은 흔들림 변수·상태를 즉시 비운다 — 안 비우면 단순 클릭 시 멤버가 기운 채 굳는다.
    if (wobbleSettleRef.current) {
      wobbleSettleRef.current.stop();
      wobbleSettleRef.current = null;
      clearWobble();
    }

    /**
     * FEAT-drag-tilt: 단일 메모(묶음·메모판 아님)를 끄는 동안 종이처럼 흔들린다.
     * 각도는 스토어가 아니라 CSS 변수로 DOM에 쓴다(AC-8). 계산은 rAF 한 곳에서만 해
     * 포인터 주사율과 무관하게 프레임당 한 번 갱신되고, 커서가 멈춰도(dx=0) 0으로
     * 수렴한다(AC-2). reduced-motion은 누르는 순간 한 번 읽는다(AC-7).
     */
    const reducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    // FEAT-text-tool: textbox는 회전 0(§2 비목표) — 드래그 중 동적 기울기도 주지 않는다.
    const willTilt =
      !wasInMulti &&
      card.kind !== "frame" &&
      card.kind !== "textbox" &&
      card.kind !== "photo" &&
      !reducedMotion;
    // FEAT-frame-feel T4: 판 단독 드래그면 멤버들이 따라 흔들린다(reduced-motion 제외).
    // 2026-09-25 사용자 결정: 메모판을 끌 때 안의 멤버가 흔들리는 효과(FEAT-frame-feel T4)를 끈다.
    // 되살리려면 아래 주석을 풀고 `false`를 지운다.
    // const willWobble = !wasInMulti && card.kind === "frame" && !reducedMotion;
    const willWobble = false;
    let tiltAngle = 0;
    let lastTiltX = e.clientX;
    let lastTiltT = 0;
    let latestX = e.clientX;
    let tiltRaf = 0;
    // AC-3: 회전축 = 잡은 지점. 카드 중심에서의 오프셋(월드 scale 보정). 누르는 순간
    // 잰다 — 안착 중 재잡기여도 위 endTilt가 변수를 지워 지금 rect엔 흔들림·확대가 없다.
    // 고유 각도는 중심 기준 회전이라 rect 중심이 곧 카드 중심이다.
    const grabOffset = (() => {
      const el = containerRef.current;
      if (!willTilt || !el) return { x: 0, y: 0 };
      const r = el.getBoundingClientRect();
      const s = getScale() || 1;
      return {
        x: (e.clientX - (r.left + r.width / 2)) / s,
        y: (e.clientY - (r.top + r.height / 2)) / s,
      };
    })();

    const tiltTick = (now: number) => {
      const el = containerRef.current;
      // 놓았거나 카드가 언마운트되면 루프를 끝낸다.
      if (!dragRef.current || !el) {
        tiltRaf = 0;
        return;
      }
      tiltAngle = nextTiltAngle(tiltAngle, latestX - lastTiltX, lastTiltT ? now - lastTiltT : 16);
      lastTiltX = latestX;
      lastTiltT = now;
      el.style.setProperty("--tilt", `${tiltAngle}deg`);
      tiltRaf = requestAnimationFrame(tiltTick);
    };

    const startTilt = () => {
      const el = containerRef.current;
      if (!el) return;
      el.style.setProperty("--px", `${grabOffset.x}px`);
      el.style.setProperty("--py", `${grabOffset.y}px`);
      el.style.setProperty("--tilt", "0deg");
      el.style.setProperty("--lift-scale", "1.03");
      setTiltActive(true);
      tiltRaf = requestAnimationFrame(tiltTick);
    };

    // 흡수/꺼내기 첫 프레임(AC-5) — 놓기 직전 실제 각도. 동적 기울기가 아니면 고정 lift.
    const liftKeyframe = () =>
      willTilt
        ? `scale(1.03) rotate(${formatDeg(baseDeg + tiltAngle)}deg)`
        : (memoLiftedTransform(card) ?? "none");

    /**
     * FEAT-drag-tilt T3: 놓으면 스프링으로 현재 각도에서 0도로 간다(2~3회 흔들림).
     * 끝나면 변수를 지우고 tiltActive를 내려 transform이 비워진다(AC-4).
     */
    const settleTilt = () => {
      const el = containerRef.current;
      if (!el) return endTilt();
      // stale: 다시 잡혀 멈춘 옛 스프링. done: 시작값이 0이면 animate 안에서 동기로 끝난다.
      let stale = false;
      let done = false;
      const from = tiltAngle;
      const controls = animate(tiltAngle, 0, {
        ...TILT_SPRING,
        type: "spring",
        onUpdate: (v) => {
          el.style.setProperty("--tilt", `${v}deg`);
          el.style.setProperty(
            "--lift-scale",
            // 놓을 때 1.03에서 출발해 각도와 함께 1로 준다 — 첫 프레임 크기 튐 방지.
            String(from ? 1 + 0.03 * Math.min(1, Math.abs(v / from)) : 1),
          );
        },
        onComplete: () => {
          done = true;
          // 다시 잡혀 멈춘 옛 스프링이면 새 드래그의 상태를 건드리지 않는다.
          if (stale) return;
          settleAnimRef.current = null;
          endTilt();
        },
      });
      if (!done) {
        settleAnimRef.current = {
          stop: () => {
            stale = true;
            controls.stop();
          },
        };
      }
    };

    /**
     * FEAT-frame-feel T4: 판을 끄는 동안 멤버들이 판 윗변 가운데를 축으로 끄는 반대쪽으로
     * 처진다. 각도는 판 핸들러가 계산해 멤버 DOM의 CSS 변수에 직접 쓴다(AC-10: 흔들림
     * 갱신은 스토어 카드 배열을 바꾸지 않는다). 멤버의 transform 문자열은 wobbleFrameId
     * 휘발 상태가 바꾸고, 그것도 드래그 시작·끝에 한 번씩만 쓴다.
     */
    let wobbleAngle = 0;
    let lastWobbleX = e.clientX;
    let lastWobbleT = 0;
    let wobbleRaf = 0;
    let wobbleTargets: HTMLElement[] = [];

    /** 흔들 대상 — 화면에 마운트된 멤버 중 판 윗변에 가까운 순으로 최대 30장(AC-13). */
    const collectWobbleTargets = (): HTMLElement[] => {
      const st = useWorkspace.getState();
      const frame = st.cards.find((c) => c.id === card.id);
      if (!frame) return [];
      const members = st.cards
        .filter((c) => c.frameId === card.id && c.kind !== "frame")
        .sort((a, b) => a.y - b.y || a.x - b.x);
      const els: HTMLElement[] = [];
      for (const m of members) {
        const el = document.querySelector<HTMLElement>(
          `[data-card-id="${m.id}"]`,
        );
        if (el) els.push(el);
        if (els.length >= WOBBLE_MAX_MEMBERS) break;
      }
      return els;
    };

    const wobbleTick = (now: number) => {
      if (!dragRef.current) {
        wobbleRaf = 0;
        return;
      }
      // 단일 메모 기울기와 같은 계산(AC-7) — 오른쪽으로 끌면 시계 반대(음수)로 처진다.
      wobbleAngle = nextTiltAngle(
        wobbleAngle,
        latestX - lastWobbleX,
        lastWobbleT ? now - lastWobbleT : 16,
      );
      lastWobbleX = latestX;
      lastWobbleT = now;
      for (const el of wobbleTargets) {
        el.style.setProperty("--tilt", `${wobbleAngle}deg`);
      }
      wobbleRaf = requestAnimationFrame(wobbleTick);
    };

    const startWobble = () => {
      wobbleTargets = collectWobbleTargets();
      const s = getScale() || 1;
      for (const el of wobbleTargets) {
        // 축 = 각자 윗변 가운데(AC-8). transform-origin(중심) 기준 오프셋이라
        // --px=0, --py=-높이/2. 높이는 누르는 순간 rect에서 한 번 잰다.
        const h = el.getBoundingClientRect().height / s;
        el.style.setProperty("--px", "0px");
        el.style.setProperty("--py", `${-h / 2}px`);
        el.style.setProperty("--tilt", "0deg");
        el.style.setProperty("--lift-scale", "1");
      }
      // 멤버가 하나도 화면에 없어도 상태는 켠다 — React가 transform 문자열을 바꿔 둔다.
      setWobbleFrame(card.id);
      wobbleRaf = requestAnimationFrame(wobbleTick);
    };

    const endWobble = () => {
      for (const el of wobbleTargets)
        for (const v of TILT_VARS) el.style.removeProperty(v);
      wobbleTargets = [];
      // 그새 다른 판이 흔들림을 가져갔으면 그 판의 상태는 끄지 않는다.
      if (useWorkspace.getState().wobbleFrameId === card.id) setWobbleFrame(null);
    };

    /** 놓으면 멤버들이 스프링으로 2~3회 흔들리다 고유 각도에 선다(AC-9). */
    const settleWobble = () => {
      if (wobbleTargets.length === 0) {
        endWobble();
        return;
      }
      const from = wobbleAngle;
      let remaining = wobbleTargets.length;
      let stale = false;
      const controls = wobbleTargets.map((el) =>
        animate(from, 0, {
          ...TILT_SPRING,
          type: "spring",
          onUpdate: (v) => el.style.setProperty("--tilt", `${v}deg`),
          onComplete: () => {
            if (stale) return;
            if (--remaining === 0) {
              wobbleSettleRef.current = null;
              endWobble();
            }
          },
        }),
      );
      if (remaining > 0) {
        wobbleSettleRef.current = {
          stop: () => {
            stale = true;
            for (const c of controls) c.stop();
          },
        };
      }
    };

    const onMove = (ev: { clientX: number; clientY: number }) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = ev.clientX - d.startX;
      const dy = ev.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        d.moved = true;
        // cmd-z-undo n4: 첫 이동에서 드래그 묶음을 연다. 여러 장 드래그는 이동 중에도 쓴다.
        endUndoGroup(dragGroupRef.current);
        dragGroupRef.current = beginUndoGroup();
        // 임계를 넘는 순간 카드가 떠오른다(lift). 묶음이면 선택 전체.
        setDragging(card.id, d.multi);
        if (willTilt) startTilt();
        if (willWobble) startWobble();
        if (todoField) releaseField = holdCaret(todoField);
      }
      if (!d.moved) return;
      // FEAT-drag-tilt: 커서만 기록한다. 각도 계산은 tiltTick(rAF) 한 곳에서.
      latestX = ev.clientX;
      const s = getScale();
      // FEAT-trash-drag: 휴지통 탐지는 세 드래그 모드 공통으로 분기 앞에서 돈다.
      // 휴지통 위면 판 강조를 끄고 휴지통 강조만 켠다(AC-6).
      const trash = findTrashUnder(ev.clientX, ev.clientY);
      if (trash !== hoveredTrash) {
        hoveredTrash = trash;
        setDropTargetTrash(trash);
      }
      // finder-folders N8: 탭·Finder 캔버스 탐지도 세 드래그 모드 공통. 휴지통이 먼저다.
      const canvasHit = trash ? null : findCanvasUnder(ev.clientX, ev.clientY);
      const canvasId = canvasHit?.editable ? canvasHit.id : null;
      hoveredBlockedCanvas = canvasHit !== null && !canvasHit.editable;
      if (canvasId !== hoveredCanvasId) {
        hoveredCanvasId = canvasId;
        setDropTargetCanvas(canvasId);
      }
      if (trash || canvasId) {
        if (hoveredFrameId !== null) {
          hoveredFrameId = null;
          setDropTargetFrame(null);
        }
      }
      if (d.multi) {
        const targetX = d.originX + dx / s;
        const targetY = d.originY + dy / s;
        moveSelectedBy(targetX - d.lastWX, targetY - d.lastWY);
        d.lastWX = targetX;
        d.lastWY = targetY;
      } else if (card.kind === "frame") {
        // FEAT-sticky-redesign: 판 단독 드래그 — 속한 메모도 같은 델타로 따라온다.
        const targetX = d.originX + dx / s;
        const targetY = d.originY + dy / s;
        moveFrame(card.id, targetX - d.lastWX, targetY - d.lastWY);
        d.lastWX = targetX;
        d.lastWY = targetY;
      } else {
        moveCard(card.id, d.originX + dx / s, d.originY + dy / s);
        // FEAT-frame-feel T2(AC-3·4): 놓으면 속하게 될 판을 매 이동 계산한다(소속 판정과
        // 같은 함수). 휴지통·탭·Finder 캔버스 위면 강조를 끈다. D2: 메모 한 장만.
        const overOther = trash || canvasId !== null;
        const nextFrameId = overOther ? null : computeDropTargetFrameId(card.id);
        if (nextFrameId !== hoveredFrameId) {
          hoveredFrameId = nextFrameId;
          setDropTargetFrame(nextFrameId);
        }
      }
    };

    /**
     * 카드를 대상 요소 중심으로 빨아들인 뒤 commit을 실행한다 — 휴지통 드롭·캔버스 옮기기가 공유하는 모션. WAAPI 미지원(jsdom 등)·요소 없음이면 모션 없이 즉시.
     * lift 상태는 모션이 그대로 이어받고, 카드는 commit으로 언마운트되므로 여기서
     * setDragging(null)을 미리 부르지 않는다. 240ms 동안 같은 카드를 다시 잡는 경우는
     * 지원하지 않는다 — 옛 완료 콜백이 새 드래그의 lift·기울기를 푼다(FEAT-drag-tilt 이전부터).
     */
    const flyInto = (
      targetEl: HTMLElement | null,
      bumpScale: number,
      commit: () => Promise<unknown> | void,
      after?: () => void,
      group?: UndoGroupToken | null,
    ) => {
      const cardEl = containerRef.current;
      if (group) flyGroupsRef.current.add(group);
      const done = () => {
        releaseLift();
        after?.();
        // cmd-z-undo n4: 드롭 동작(지우기·옮기기)이 끝난 뒤 드래그 묶음을 닫는다.
        if (group) {
          flyGroupsRef.current.delete(group);
          endUndoGroup(group);
        }
      };
      if (!cardEl || typeof cardEl.animate !== "function" || !targetEl) {
        void Promise.resolve(commit()).finally(done);
        return;
      }
      const cr = cardEl.getBoundingClientRect();
      const tr = targetEl.getBoundingClientRect();
      const s = getScale();
      // 화면 좌표 중심차 → 카드 로컬 transform(부모 world layer scale 보정).
      const dx = (tr.left + tr.width / 2 - (cr.left + cr.width / 2)) / s;
      const dy = (tr.top + tr.height / 2 - (cr.top + cr.height / 2)) / s;
      // 대상이 콕 받아내는 bump.
      targetEl.animate(
        [{ transform: "scale(1)" }, { transform: `scale(${bumpScale})` }, { transform: "scale(1)" }],
        { duration: 260, easing: "ease-out" },
      );
      // FEAT-drag-tilt AC-5: 카드 중심 기준(origin 기본값)으로 날아가고, 첫 프레임은
      // 놓기 직전 실제 각도다.
      const anim = cardEl.animate(
        [
          { transform: liftKeyframe(), opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(0.12)`, opacity: 0 },
        ],
        { duration: 240, easing: "cubic-bezier(0.4, 0, 0.6, 1)", fill: "forwards" },
      );
      anim.onfinish = () => {
        void Promise.resolve(commit()).finally(() => {
          // 이동·삭제가 거부되면(사이클 가드 등) 카드가 state에 남는다 — fill:forwards로
          // 투명 고정된 모션을 취소해 되돌려야 "사라진 것처럼" 보이지 않는다.
          if (useWorkspace.getState().cards.some((c) => c.id === card.id)) {
            anim.cancel();
          }
          done();
        });
      };
    };

    /**
     * FEAT-trash-drag: 휴지통 버튼 위에서 놓았을 때 — 흡수 후 Delete와 같은 삭제.
     * 다중이면 놓은 순간의 선택을 고정해 둔다. 240ms 모션 사이에 다른 카드를 누르면
     * 선택이 바뀌어, 그대로 removeSelected를 부르면 엉뚱한 카드를 지운다.
     */
    const runTrash = (multi: boolean, group: UndoGroupToken | null) => {
      const ids = multi ? useWorkspace.getState().selectedIds : [card.id];
      flyInto(
        document.querySelector<HTMLElement>('[data-dock-id="trash"]'),
        1.08,
        () => {
          const ws = useWorkspace.getState();
          if (multi) ws.removeSelected(ids);
          else ws.remove(card.id);
        },
        undefined,
        group,
      );
    };

    /**
     * finder-folders N8: 탭·Finder 안 캔버스 위에서 놓았을 때 — 흡수 모션 후 그 캔버스로 옮긴다.
     * 다중이면 놓은 순간의 선택을 고정한다(runTrash와 같다). 옮기지 못하면(거부·실패) 끈 자리를
     * 일반 드롭처럼 문서에 쓴다 — 드래그 중엔 좌표를 문서에 안 쓰기 때문이다.
     */
    const runCanvasMove = (targetBoardId: string, multi: boolean, group: UndoGroupToken | null) => {
      const ids = multi ? [...useWorkspace.getState().selectedIds] : [card.id];
      flyInto(
        document.querySelector<HTMLElement>(`[data-canvas-drop-board-id="${targetBoardId}"]`),
        1.08,
        async () => {
          let ok = false;
          try {
            ok = await moveCardsToCanvas(ids, targetBoardId);
          } finally {
            if (!ok) {
              // 판을 끌었으면 따라온 멤버도 함께 쓴다.
              const picked = new Set(ids);
              commitMove(
                useWorkspace
                  .getState()
                  .cards.filter((c) => picked.has(c.id) || (c.frameId && picked.has(c.frameId)))
                  .map((c) => c.id),
              );
            }
          }
        },
        () => setDropTargetCanvas(null),
        group,
      );
    };

    /** FEAT-frame-feel T3: 소속이 새로 이 판으로 바뀐 메모에 "착" 모션. reduced-motion 제외. */
    const snapMemo = (id: string) => {
      const target = useWorkspace.getState().cards.find((c) => c.id === id);
      if (!target) return;
      const el =
        id === card.id
          ? containerRef.current
          : document.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
      if (!el) return;
      const deg = cardTilt(target);
      playSnap(el, deg);
    };

    let releaseField: (() => void) | undefined;

    const onUp = (cancelled = false, restore = false) => {
      offBoardLeave();
      releaseField?.();
      touchDragRef.current = undefined;
      // Interruption retains the current position as one undoable move, but never
      // executes a destructive trash or canvas-move drop.
      if (cancelled) {
        hoveredCanvasId = null;
        hoveredBlockedCanvas = false;
        hoveredTrash = false;
      }
      const d = dragRef.current;
      dragRef.current = null;
      dragListenersRef.current = null;
      // cmd-z-undo n4: 이 드래그의 묶음 토큰. 아래 모든 길이 닫는다.
      const group = dragGroupRef.current;
      dragGroupRef.current = null;
      if (tiltRaf) {
        cancelAnimationFrame(tiltRaf);
        tiltRaf = 0;
      }
      if (wobbleRaf) {
        cancelAnimationFrame(wobbleRaf);
        wobbleRaf = 0;
      }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onMouseUp);

      // 손바닥이 끈 것은 없던 일이다 — 끄는 동안 문서에는 쓰지 않았으니 화면만 되돌린다.
      if (restore) {
        if (d?.moved) {
          const backX = d.originX - d.lastWX;
          const backY = d.originY - d.lastWY;
          if (d.multi) moveSelectedBy(backX, backY);
          else if (card.kind === "frame") moveFrame(card.id, backX, backY);
          else moveCard(card.id, d.originX, d.originY);
          releaseLift();
          if (willWobble) endWobble();
        }
        setDropTargetCanvas(null);
        setDropTargetTrash(false);
        setDropTargetFrame(null);
        endUndoGroup(group);
        return;
      }

      // 다중선택 중 클릭만 했다면 단일 선택으로 환원 (Figma 스타일). lift 없었음.
      if (d && !d.moved && d.multi) {
        selectOne(card.id);
        endUndoGroup(group);
        return;
      }
      // 드래그하지 않은 단순 클릭 — 정리할 lift 없음.
      if (!d || !d.moved) {
        setDropTargetCanvas(null);
        setDropTargetTrash(false);
        setDropTargetFrame(null);
        // 한 번 누르기는 선택까지다(2026-09-22 사용자 결정). 선택한 채로 글자를
        // 치면 제목 편집으로 들어간다 — useCardFlowShortcuts가 맡는다.
        endUndoGroup(group);
        return;
      }
      // FEAT-trash-drag: 휴지통 위에서 놓았으면 흡수 모션 후 삭제(다중 선택 포함).
      // 잡은 카드가 다중 선택의 일부면 removeSelected, 아니면 remove(단일).
      if (hoveredTrash) {
        hoveredTrash = false;
        setDropTargetTrash(false);
        setDropTargetFrame(null);
        if (willWobble) endWobble();
        // 함께 끈 벽 획·판 소속 획은 놓인 자리로 저장한다(카드만 휴지통으로 간다).
        useWorkspace.getState().commitStrokeMoves();
        runTrash(d.multi, group);
        return;
      }
      // finder-folders N8: 탭·Finder 안 캔버스 위에서 놓았으면 그 캔버스로 옮긴다(다중 선택 포함).
      if (hoveredCanvasId) {
        const target = hoveredCanvasId;
        hoveredCanvasId = null;
        setDropTargetTrash(false);
        setDropTargetFrame(null);
        if (willWobble) endWobble();
        useWorkspace.getState().commitStrokeMoves();
        runCanvasMove(target, d.multi, group);
        return;
      }
      // moss/140: 보기 전용 캔버스 위에서 놓았다 — 옮기지 않고 안내한 뒤 제자리 드롭이다.
      if (hoveredBlockedCanvas) {
        hoveredBlockedCanvas = false;
        notifyCanvasViewOnly();
      }
      // 일반 드롭 — lift 해제(스프링 안착).
      // FEAT-drag-tilt T3: 동적 기울기 중이었으면 현재 각도에서 스프링으로 0도 안착.
      // FEAT-frame-feel T4: 판이었으면 멤버들이 스프링으로 흔들리다 선다.
      setDragging(null);
      if (willTilt) settleTilt();
      if (willWobble) settleWobble();
      setDropTargetTrash(false);
      setDropTargetFrame(null);
      setDropTargetCanvas(null);
      hoveredFrameId = null;

      // n3 D4: 드래그가 끝난 지금 좌표를 Y.Doc에 한 번 쓴다(드래그 중엔 안 씀).
      commitMove(d.multi ? useWorkspace.getState().selectedIds : [card.id]);

      // FEAT-sticky-redesign §4: 드롭 종료 시점에만 소속을 다시 정한다.
      if (d.multi) {
        const selectedIds = useWorkspace.getState().selectedIds;
        // 2단계 리뷰 P1: 선택에 판이 섞여 있으면 그 판이 옮겨진 것 — 선택 안 된
        // 카드도 새로 들어오거나 빠질 수 있으므로 보드 전체(비-frame)를 재판정한다.
        // 판이 없는 순수 다중 선택이면 기존대로 선택분만 재판정.
        const hasFrame = useWorkspace
          .getState()
          .cards.some((c) => selectedIds.includes(c.id) && c.kind === "frame");
        if (hasFrame) {
          const ids = useWorkspace
            .getState()
            .cards.filter((c) => c.kind !== "frame")
            .map((c) => c.id);
          // spec 220: 벽 스티커는 직접 끈 것(선택)만 카드에 붙는다.
          resolveMembership(ids, selectedIds);
        } else {
          resolveMembership(selectedIds);
        }
      } else if (card.kind === "frame") {
        // 판이 옮겨지면 새로 안에 들어온 메모도 속하게 된다 — 전체를 재판정(AC-3).
        // 그 뒤 새로 이 판에 속한 메모에 "착" 모션을 준다(AC-5, 판 드래그 경로).
        const before = new Map(
          useWorkspace
            .getState()
            .cards.filter((c) => c.kind !== "frame")
            .map((c) => [c.id, c.frameId] as const),
        );
        resolveMembership([...before.keys()], []);
        if (!reducedMotion) {
          for (const c of useWorkspace.getState().cards) {
            if (c.frameId === card.id && before.get(c.id) !== card.id) {
              snapMemo(c.id);
            }
          }
        }
      } else {
        // 놓기 직전 소속을 저장해 두고, 재판정 뒤 값과 비교한다(AC-5). D3에 따라
        // 다른 판에서 옮겨 온 메모도 대상이다 — 비었거나 다른 값에서 이 판으로 바뀐 경우만.
        const beforeFrameId = useWorkspace
          .getState()
          .cards.find((c) => c.id === card.id)?.frameId;
        resolveMembership([card.id]);
        const after = useWorkspace
          .getState()
          .cards.find((c) => c.id === card.id);
        if (
          !reducedMotion &&
          after?.frameId &&
          after.frameId !== beforeFrameId
        ) {
          // "착"이 안착 흔들림을 대신한다. WAAPI(320ms)가 끝난 뒤에도 기울기 스프링이
          // 남아 있으면 그 각도로 한 번 튀므로, 스프링과 기울기 변수를 먼저 거둔다.
          settleAnimRef.current?.stop();
          settleAnimRef.current = null;
          if (willTilt) endTilt();
          snapMemo(card.id);
        }
      }
      // cmd-z-undo n4: 보통 드롭은 마지막 쓰기(resolveMembership) 뒤에 묶음을 닫는다.
      endUndoGroup(group);
    };

    const onMouseUp = () => onUp();
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onMouseUp);
    // 끄는 중에 보드가 바뀌면 지금 자리를 떠나는 보드에 쓰고 끝낸다.
    const offBoardLeave = registerBoardLeave(() => onUp(true));
    dragListenersRef.current = () => {
      offBoardLeave();
      releaseField?.();
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (tiltRaf) cancelAnimationFrame(tiltRaf);
      if (wobbleRaf) cancelAnimationFrame(wobbleRaf);
    };
    return { move: onMove, end: () => onUp(), cancel: (restore) => onUp(true, restore) };
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (toolHeld) return; // 마카·천을 든 동안엔 편집 진입 안 함
    if (card.kind === "photo" && !card.attachmentRef) return; // 빈 사진 카드 — 버튼으로 고른다.
    if (card.kind === "sticker") return; // spec 210: 스티커는 고칠 글이 없다.
    // spec/card-faces.md: 할 일 앞면은 카드에서 편집, 링크 앞면은 링크로 이동 — 메모 창을 열지 않는다.
    if (card.kind === "text") {
      const face = memoFace(card.content);
      if (touchControls && (face.t === "link" || face.t === "linkEmpty")) { selectOne(card.id); return; }
      if (face.t === "todo") {
        setEditing(card.id);
        return;
      }
      // moss/070: 인덱스는 제목 한 줄뿐이다 — 메모 창 대신 카드에서 제목을 고친다.
      if (face.t === "linkEmpty" || face.t === "index") {
        setEditing(card.id); // 입력칸에 포커스
        return;
      }
      if (face.t === "link") {
        // face.url은 parseBlock이 허용 스킴(http/https/mailto)만 통과시킨 값이다.
        window.open(face.url, "_blank", "noopener,noreferrer");
        return;
      }
    }
    // FEAT-memo-expand: 확대 지원 카드(text 등)는 더블클릭으로 펼치기 모달을 연다.
    // 인라인 편집(setEditing)을 완전 대체 — 편집은 모달 안에서 한다.
    if (isExpandable(card)) {
      setEditing(null); // 첫 클릭이 켠 앞면 제목 편집을 닫고 창으로 넘긴다.
      setExpandedCard(card.id);
      return;
    }
    // FEAT-sticky-redesign: 판은 이름표 자체 더블클릭(FrameCardContent)이 이름 편집을
    // 담당한다 — 카드 본문 편집 모드(editingId)로 들어가지 않는다.
    if (card.kind === "frame") return;
    setEditing(card.id);
  };

  // 마카 획의 주인 규칙은 strokeOwner 한 곳이다 — 포스트잇과 사진만 자기 획 레이어를 단다(W9).
  const ownsStickyStrokes = strokeOwnerOfCard(card).kind === "sticky";

  const cardNode = (
    <div
      ref={containerRef}
      onPointerDownCapture={
        ownsStickyStrokes ? (e) => strokeRef.current?.begin(e) : undefined
      }
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
      // FEAT-connectors: 연결 가능 카드 hover 시에만 연결점을 띄운다(AC-1).
      onMouseEnter={() => {
        if (!toolHeld) useWorkspace.getState().setHoveredCard(card.id);
      }}
      onMouseLeave={() => {
        const ws = useWorkspace.getState();
        if (ws.hoveredCardId === card.id) ws.setHoveredCard(null);
      }}
      data-card-id={card.id}
      data-fixed-height={fixedHeight ? "true" : undefined}
      className={[
        "group absolute select-none",
        toolHeld
          ? // 마카·천을 든 동안: 벽의 마카·천 포인터를 그대로 물려받는다.
            ""
          : editing
            ? "cursor-text"
            : frameBodyMarquee
              ? "cursor-default [&_[data-frame-label]]:cursor-grab [&_[data-frame-label]]:active:cursor-grabbing"
              : "cursor-grab active:cursor-grabbing",
      ].join(" ")}
      style={{
        left: card.x,
        top: card.y,
        width: card.width,
        height: cardHeight,
        // FEAT-sticky-redesign 2단계 리뷰 P1: 메모판은 선택돼도 항상 메모보다
        // 아래층이어야 한다(이전엔 selected일 때 20이 돼 위층 메모를 가렸다).
        // 선택 표시는 outline으로만 한다.
        //
        // n10 브라우저 결함8: frame에 명시적 z-index(1~2)를 주면 그 자체로 새
        // 스택 컨텍스트가 생겨, 안에 있는 이름표(FrameCardContent)가 아무리 높은
        // z-index를 받아도 그 컨텍스트를 못 벗어난다 — 판 위쪽에 메모가 붙으면
        // 이름표가 항상 가려졌다. z-index를 아예 안 주면(auto) frame은 스택
        // 컨텍스트를 새로 만들지 않고, 이름표의 z-index가 world-layer 레벨에서
        // 메모(10/20/40)와 직접 비교된다 — 그리고 z-index:auto인 frame 자신은
        // 항상 양수 z-index를 가진 메모보다 아래로 그려진다(§7 요구 그대로 유지).
        // 들어올림(40)도 frame엔 주지 않는다 — 판 배경이 불투명(화이트보드 이미지)이라
        // 끄는 동안 판이 멤버 메모(10) 위로 올라오면 메모가 통째로 가려진다.
        zIndex:
          card.kind === "frame"
            ? undefined
            : holderLayer >= 0 && !(holderLayer === 0 && holderCovered)
              ? Math.max(lifted ? 40 : selected ? 20 : 10, [10, 20, 40][holderLayer]) + 1
              : lifted ? 40 : selected ? 20 : 10,
        outline: selected ? "2px solid rgba(47, 107, 224, 0.45)" : "none",
        outlineOffset: 2,
        borderRadius: 8,
        // 들어올림(grab): 살짝 떠오르며 그림자 깊어짐. 손 떼면(lifted=false)
        // transform이 스프링 곡선으로 1.0 복귀 → 제자리 안착(settle).
        // left/top은 transition 목록에서 제외해 드래그 중 커서를 즉시 추종한다.
        //
        // FEAT-drag-tilt: 동적 기울기 중(tiltActive)엔 메모 고유 각도 위에 흔들림을 얹는다.
        // FEAT-frame-feel T4: 판에 매달린 멤버(wobbling)도 같은 transform을 공유한다 —
        // 각도는 판 핸들러가 --tilt로 직접 쓴다. AC-1: 메모판은 들려도 transform이 없다.
        // 묶음·reduced-motion(AC-6·7·11)은 FEAT-memo-variety의 고정 lift 그대로.
        transform:
          card.kind === "frame"
            ? undefined
            : tiltActive || wobbling
              ? tiltTransform(baseDeg)
              : lifted
                ? liftedTransform
                : baseTransform,
        // FEAT-frame-feel T1/D5: 메모판은 기울기·확대 대신 그림자로만 무게를 보여 준다.
        // spec 210: 스티커는 상자가 비쳐 보이면 안 된다 — 그림자는 그림(drop-shadow)이 낸다.
        // 배경 없는 텍스트도 같다 — 글자 뒤에 상자 그림자가 생기지 않게 한다.
        boxShadow: lifted && card.kind !== "sticker" && !isPlainText(card)
          ? card.kind === "frame"
            ? "var(--shadow-frame-lift)"
            : "var(--shadow-card-lift)"
          : undefined,
        transition: tiltActive
          ? "box-shadow 170ms ease-out"
          : "transform 170ms cubic-bezier(0.22, 0.9, 0.3, 1.25), box-shadow 170ms ease-out",
        willChange: lifted || tiltActive || wobbling ? "transform" : undefined,
        // height 지정 시 자식 콘텐츠가 카드를 가득 채우도록 flex column.
        // 각 CardContent 루트 div는 h-full을 가져 부모 높이를 상속받는다.
        display: cardHeight !== undefined ? "flex" : undefined,
        flexDirection: cardHeight !== undefined ? "column" : undefined,
        // n10 브라우저 결함3: 이전엔 card.height가 있을 때만 overflow:hidden이었다
        // — height가 없는(auto-grow) 카드는 크롭이 아예 꺼져, 고정폭 720px 블록
        // 막대(MEMO_CONTENT_WIDTH)가 카드의 실제 폭(width는 항상 지정돼 있다)
        // 오른쪽 끝을 넘어 그대로 보였다. width는 card.height 유무와 무관하게
        // 항상 크롭돼야 하므로 overflow는 조건 없이 hidden으로 둔다.
        // FEAT-text-tool: textbox만 예외 — 선택 툴바가 카드 위로 떠야 해서 visible.
        // 메모판: 이름표가 판 바깥 위에 있다.
        // FEAT-photo-card: 사진도 예외 — 캡션 여백이 카드 상자 밖으로 흘러넘친다.
        ...(faceCard || card.kind === "photo" || card.kind === "frame" || card.kind === "sticker"
          ? { overflow: "visible" }
          : resizeClipMargin > 0
            ? { overflow: "visible", clipPath: `inset(-${resizeClipMargin}px)` }
            : { overflow: "hidden" }),
      }}
    >
      <CardContent
        card={card}
        editing={editing}
        onChange={(content) => setContent(card.id, content)}
        onCommitEdit={() => setEditing(null)}
      />

      {/* wall-marker n5: 포스트잇·사진 위 마카 획 — 옛 메모 펜 획도 여기서 보인다. */}
      {ownsStickyStrokes && (
        <StickyStrokeLayer
          card={card}
          boxRef={containerRef}
          height={cardHeight}
          handleRef={strokeRef}
        />
      )}

      {/*
       * FEAT-frame-feel T2/D7: 넣기 강조 — 메모 한 장이 놓이면 속하게 될 판에 켜지는
       * 안쪽 3px 라임 링. border-image와 겹치지 않게 inset box-shadow로 그린다.
       * pointer-events-none이라 드롭·리사이즈를 가로막지 않는다.
       */}
      {frameHighlighted && (
        <div
          aria-hidden="true"
          data-frame-highlight="true"
          className="pointer-events-none absolute inset-0 z-[29] rounded-[8px]"
          style={{ boxShadow: FRAME_HIGHLIGHT_RING }}
        />
      )}

      {/*
       * KS-5 T5/D5: 검색 결과로 날아온 카드의 반짝임 — 파란 테두리 빛이 두 번 깜빡이고
       * 1.2초 뒤 store가 flashCardId를 지워 사라진다. 선택 outline은 그대로 남는다.
       * key=시작 시각이라 같은 카드를 다시 골라도 애니메이션이 처음부터 돈다.
       * pointer-events-none이라 드래그·편집을 가로막지 않는다.
       */}
      {flashStartedAt !== null && (
        <div
          key={flashStartedAt}
          aria-hidden="true"
          data-card-flash="true"
          className="moss-card-flash pointer-events-none absolute inset-0 z-[30] rounded-[8px]"
        />
      )}

      {/*
       * FEAT-memo-expand: 메모(text) 카드 펼치기 버튼 — 호버 시 우상단에 노출.
       * 클릭하면 모달로 크게 열린다. 마카·천을 든 동안엔 숨김(그리기 방해 방지).
       * opacity로 호버 토글하되 키보드 포커스(focus-visible) 시에도 노출해 a11y 보장.
       */}
      {isExpandable(card) && !faceCard && !(card.kind === "photo" && !card.attachmentRef) && !toolHeld && (
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setExpandedCard(card.id);
          }}
          aria-label={t("workspace.memoEditor.expand")}
          data-card-expand
          data-selected={selected}
          data-zoomed-in={zoomedIn}
          className={`${controlStyles.cardExpand} absolute right-1 top-1 z-[31] flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-border bg-bg text-text-soft opacity-0 shadow-card transition-opacity hover:text-text focus-visible:opacity-100 group-hover:opacity-100`}
        >
          <ExpandIcon size={13} />
        </button>
      )}

      {showResizeHandles && (
        <ResizeHandles card={card} measuredHeight={measuredHeight} mobile={touchControls} />
      )}
      {/* spec 210: 고른 스티커·사진 위쪽 돌리기 손잡이(폰에서 붙이기는 다른 카드). */}
      {showResizeHandles && (card.kind === "sticker" || (card.kind === "photo" && !!card.attachmentRef)) && !touchControls && <StickerRotateHandle card={card} />}
    </div>
  );

  // 우클릭 메뉴가 있는 카드만 메뉴로 감싼다. 판은 배경 이미지 메뉴가 필요하다.
  // 편집/펜 모드에선 트리거를 비활성화해 브라우저 기본 메뉴(복사·붙여넣기 등)를 살린다.
  const isFrame = card.kind === "frame";
  // FEAT-photo-card: 사진은 어디서든 우클릭으로 캡션을 단다(시스템 보드 포함).
  const isPhoto = card.kind === "photo";
  // 메모는 어디서든 우클릭으로 색을 고른다 (spec/memo-color.md).
  const isMemo = card.kind === "text";
  const hasOwnItems = isFrame || isPhoto || isMemo;
  if (!hasOwnItems && !editable) return cardNode;

  // 고른 카드 안에서 우클릭했으면 고른 전부, 아니면 이 카드만.
  const menuTargets = () => {
    const { selectedIds } = useWorkspace.getState();
    return selectedIds.includes(card.id) ? selectedIds : [card.id];
  };
  // Delete 키와 같은 길(Canvas) — 함께 고른 벽 획도 한 번의 ⌘Z 로 돌아온다.
  const deleteFromMenu = () => {
    const ws = useWorkspace.getState();
    const group = beginUndoGroup();
    if (ws.selectedIds.includes(card.id) && ws.selectedWallStrokeIds.length > 0) ws.deleteSelectedWallStrokes();
    ws.removeSelected(menuTargets());
    endUndoGroup(group);
  };

  const hasFrameBg = isFrame && !!card.attachmentRef;

  return (
    <>
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={editing || toolHeld} onPointerDown={skipPenLongPress}>
        {cardNode}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="z-[var(--z-panel)] min-w-44 rounded-lg border border-border bg-bg p-1 shadow-card-lift"
          // "캡션 달기" 입력칸 포커스를 지킨다. 열린 메뉴는 포커스를 가둬서 입력칸이 곧바로
          // blur·저장되므로 편집 진입은 다음 프레임으로 미루고, 닫힐 때 카드로 되돌리는 포커스도 끈다.
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {isPhoto && (
            <ContextMenu.Item
              data-photo-caption-menu
              className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
              onSelect={() => requestAnimationFrame(() => setEditing(card.id))}
            >
              {card.content.trim()
                ? t("cards.photo.caption.edit")
                : t("cards.photo.caption.add")}
            </ContextMenu.Item>
          )}
          {/* FEAT-frame-image-template: 배경 이미지 — 있으면 바꾸기·지우기. */}
          {isFrame && (
            <>
              <ContextMenu.Item
                data-frame-bg-item={hasFrameBg ? "replace" : "upload"}
                className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                onSelect={() => frameBgInputRef.current?.click()}
              >
                {t(hasFrameBg ? "workspace.frameBg.replace" : "workspace.frameBg.upload")}
              </ContextMenu.Item>
              {hasFrameBg && (
                <ContextMenu.Item
                  data-frame-bg-item="clear"
                  className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                  onSelect={() => clearFrameBackground(card.id)}
                >
                  {t("workspace.frameBg.clear")}
                </ContextMenu.Item>
              )}
            </>
          )}
          {/* 메모 색 하위 메뉴 — 여러 장을 선택했고 이 메모가 그 안에 있으면 선택 전부에 적용. */}
          {isMemo && (
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger
                data-memo-color-menu="true"
                className="flex cursor-pointer items-center justify-between rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel data-[state=open]:bg-panel"
              >
                <span>{t("workspace.memoColor.menu")}</span>
                <span className="text-text-soft">›</span>
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className="z-[var(--z-panel)] min-w-40 rounded-lg border border-border bg-bg p-1 shadow-card-lift">
                  {MEMO_COLOR_MENU.map((item) => {
                    const current = isMemoColor(card.color) ? card.color : null;
                    return (
                      <ContextMenu.Item
                        key={item.id ?? "default"}
                        data-memo-color-item={item.id ?? "default"}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                        onSelect={() => {
                          const { selectedIds } = useWorkspace.getState();
                          setMemoColor(selectedIds.includes(card.id) ? selectedIds : [card.id], item.id);
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className="h-3 w-3 flex-none rounded-full border border-border"
                          style={{ background: item.swatch }}
                        />
                        <span className="flex-1">{t(item.labelKey)}</span>
                        {current === item.id && (
                          <span aria-hidden="true" className="text-text-soft">
                            ✓
                          </span>
                        )}
                      </ContextMenu.Item>
                    );
                  })}
                </ContextMenu.SubContent>
              </ContextMenu.Portal>
            </ContextMenu.Sub>
          )}
          {editable && (
            <>
              {hasOwnItems && <ContextMenu.Separator className="my-1 h-px bg-border" />}
              {(["front", "back"] as const).map((to) => (
                <ContextMenu.Item
                  key={to}
                  data-layer-item={to}
                  className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                  onSelect={() => useWorkspace.getState().reorderCards(menuTargets(), to)}
                >
                  {to === "front" ? t("workspace.cardMenu.front") : t("workspace.cardMenu.back")}
                </ContextMenu.Item>
              ))}
              <ContextMenu.Separator className="my-1 h-px bg-border" />
              <ContextMenu.Item
                data-card-delete-item
                className="flex cursor-pointer items-center justify-between gap-4 rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                onSelect={deleteFromMenu}
              >
                <span>{t("workspace.cardMenu.delete")}</span>
                <span aria-hidden="true" className="text-text-soft">⌫</span>
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
    {/* moss/250: 메모 정렬·크기·색 막대 — 카드는 overflow 를 자르니 카드 옆에 그린다. */}
    {card.kind === "text" && <MemoStyleToolbarLayer card={card} />}
    {isFrame && (
      <input
        ref={frameBgInputRef}
        type="file"
        accept={FRAME_BG_ACCEPT}
        data-frame-bg-input="true"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void putFrameBackground(card.id, file);
        }}
      />
    )}
    </>
  );
});

/** 메모 색 메뉴 — 기본 노랑(저장 안 함) + MEMO_COLORS 순서. */
const MEMO_COLOR_MENU: { id: MemoColor | null; labelKey: string; swatch: string }[] = [
  { id: null, labelKey: "workspace.memoColor.default", swatch: MEMO_DEFAULT_TINT },
  ...(Object.keys(MEMO_COLORS) as MemoColor[]).map((id) => ({
    id,
    labelKey: `workspace.memoColor.${id}`,
    swatch: MEMO_COLORS[id],
  })),
];
