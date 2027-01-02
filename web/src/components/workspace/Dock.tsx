"use client";

import Image from "next/image";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useCompactControls } from "./useCompactControls";
import { useTouchControls } from "./useTouchControls";
import { useMobileCanvas, linkUrl } from "./mobileCanvas";
import { MobileCardControls } from "./MobileCardControls";
import styles from "./canvasControls.module.css";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  motion,
  useMotionValue,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import {
  canCreateCards,
  kindForTool,
  useWorkspace,
  widthForKind,
  type ToolId,
} from "@/state/workspace";
// import { useToasts } from "@/state/notifications"; // 무소속 토스트 숨김(2026-09-22)
import { useT } from "@/i18n/Provider";
import { layout } from "@/design/tokens";
import { glassDock } from "@/design/canvasControls";
import { PANEL_WIDTH as SIGNALS_PANEL_WIDTH } from "@/components/signals/SignalsPanel";
import { PHOTO_DEFAULT_WIDTH } from "@/state/workspace";
import { INDEX_WIDTH } from "@/state/indexContent";
import {
  createDockOnly,
  createToolAtCenter,
  isDockOnly,
  shortcutLetterOf,
  type DockToolId,
} from "./dockTools";
import { MarkerTray } from "./MarkerTray";
import { dockSlotRef } from "./dockSlot";
import { useFinder } from "@/components/finder/finderStore";
import { StickerPicker } from "./StickerPicker";
import { useStickerPicker } from "./stickerPickerStore";
import { isCommitEnter } from "./ime";

/** 드래그로 인정하기 위한 최소 이동 거리 — 단순 클릭과 구분. */
const DRAG_THRESHOLD = 4;
/** 손가락·펜은 누르는 동안 떨린다 — 마우스보다 멀리 움직여야 끌기다. */
const TOUCH_DRAG_THRESHOLD = 8;

/** 지금 끄는 포인터. 한 번에 하나만 — 끄는 중 닿은 다른 포인터는 무시한다. */
let activeDrag: { pointerId: number; pointerType: string; cancel: () => void } | null = null;

/** FEAT-sticky-redesign §4: 캔버스 폭이 이보다 좁으면 독 확대를 끈다. */
const MIN_MAGNIFY_CANVAS_WIDTH = 360;

/**
 * 줌 바·펜 툴바가 화면 오른쪽 아래에 차지하는 대략의 폭 — 독이 이 영역과
 * 겹치면 왼쪽으로 비켜난다(§4 레이아웃). 두 툴바를 각각 측정하는 대신
 * 두 툴바를 합친 최대치를 여유 있게 잡는다(펜 툴바가 열리면 더 넓어진다).
 */
const RIGHT_TOOLBAR_RESERVED = 210;
const EDGE_MARGIN = 12;

/**
 * SSR 폴백 뷰포트 폭. 서버에는 window가 없으므로 클라이언트 첫 렌더도 이 값을 써야
 * 하이드레이션이 맞는다 — 실측값은 마운트 후 effect에서 반영한다(렌더 중 window 접근 금지).
 */
const FALLBACK_VIEWPORT_WIDTH = 1280;

/** 이웃 아이콘 확대가 0으로 꺼지는 거리(px). 맥 독 확대 falloff 반경. */
const MAGNIFY_SPREAD = 90;
/** 이 거리 안에 있는 아이콘만 이름표를 보여준다("hover한 그 아이콘"만). */
const LABEL_THRESHOLD = 30;

/** 드래그 미리보기는 만들어질 카드 모양을 따른다 — 할 일·링크는 메모, 사진은 이미지. */
function previewFaceOf(id: DockToolId): "todo" | "link" | "photo" | "index" | undefined {
  if (id === "todo") return "todo";
  if (id === "index") return "index";
  if (id === "linkMemo") return "link";
  if (id === "photo") return "photo";
  return undefined;
}

function previewToolOf(id: DockToolId): ToolId {
  if (id === "todo" || id === "linkMemo" || id === "index") return "text";
  if (id === "photo") return "image";
  return id as ToolId;
}


type DockItem = {
  toolId: DockToolId;
  icon: string;
  labelKey: string;
  /** true면 끌어 캔버스에 생성 — 나머지(pen·signals)는 클릭 전용. */
  draggable: boolean;
};

const DOCK_ITEMS: DockItem[] = [
  // 2026-10-18 macOS 오마주 아이콘. sw.js가 /icons/를 SWR로 내주므로 mac/ 아래 새 이름을 쓴다.
  { toolId: "frame", icon: "/icons/dock/mac/board.svg", labelKey: "workspace.tool.frame", draggable: true },
  { toolId: "text", icon: "/icons/dock/mac/memo.svg", labelKey: "capture.tool.text", draggable: true },
  { toolId: "todo", icon: "/icons/dock/mac/todo.svg", labelKey: "workspace.tool.todo", draggable: true },
  { toolId: "linkMemo", icon: "/icons/dock/mac/link.svg", labelKey: "workspace.tool.link", draggable: true },
  { toolId: "photo", icon: "/icons/dock/mac/photo.svg", labelKey: "workspace.tool.photo", draggable: true },
  { toolId: "textbox", icon: "/icons/dock/mac/text.svg", labelKey: "workspace.tool.textbox", draggable: true },
  // moss/070: 인덱스 메모지 — 판을 구역으로 나누는 책갈피 색 메모지. 글자 키 I.
  { toolId: "index", icon: "/icons/dock/mac/index.svg", labelKey: "workspace.tool.index", draggable: true },
  // spec 210: 스티커 — 끌어 만들지 않고 누르면 고르기 창이 열린다. 글자 키 S.
  { toolId: "sticker", icon: "/stickers/fluent/1f60a.svg", labelKey: "workspace.tool.sticker", draggable: false },
  { toolId: "board", icon: "/icons/dock/mac/folder.svg", labelKey: "workspace.tool.board", draggable: true },
  { toolId: "signals", icon: "/icons/sidebar/signals-v2.png", labelKey: "signals.sidebar.label", draggable: false },
  { toolId: "trash", icon: "/icons/dock/mac/trash.svg", labelKey: "workspace.tool.trash", draggable: false },
];

/**
 * 호버 성능: 확대는 motion(구 framer-motion)의 MotionValue로 DOM style에 직접 쓴다 —
 * mousemove마다 React 렌더가 돌지 않는다(Build UI "Magnified Dock" 레시피 패턴).
 * 스프링은 거의 임계 감쇠(ζ≈1.03, ω≈63rad/s) — 이탈 후 약 100ms 안에 40px로 복귀(AC-2 200ms).
 */
const MAGNIFY_SPRING = { mass: 0.1, stiffness: 400, damping: 13 } as const;

/** 버튼 중심과 커서 거리(px) → 아이콘 크기(px). 거리 0이면 72, MAGNIFY_SPREAD 이상이면 40. */
export function magnifiedSize(distance: number): number {
  const base = layout.dock.iconBase;
  const hover = layout.dock.iconHover;
  if (!Number.isFinite(distance)) return base;
  const tt = Math.max(0, 1 - Math.abs(distance) / MAGNIFY_SPREAD);
  return base + (hover - base) * tt;
}

/** 도구의 단축키 표기 — 글자 키 하나("M"). 배정이 없으면 undefined. moss/110 */
function shortcutText(id: DockToolId): string | undefined {
  return shortcutLetterOf(id) ?? undefined;
}

/** 확대에 끼는 독 버튼 id. 마카는 도구가 아니라 트레이라 따로 더한다. */
type MagnifyId = DockToolId | "marker";
type Centers = Partial<Record<MagnifyId, number>>;

/**
 * FEAT-sticky-redesign n8: 화면 아래 가운데 독.
 * 왼쪽 사이드바(Sidebar.tsx)를 대체 — tryDrop 좌표 변환·시스템 보드 토스트를
 * 이식했다. 순서: 메모판·메모·폴더(Finder) | 구분선 | 펜·시그널스 (spec §2).
 *
 * 독 드래그는 pointer event(pointerdown/move/up/cancel)로 구현해 마우스·손가락·펜이
 * 같은 길을 탄다 — HTML5 draggable/dataTransfer API를 쓰지 않으므로 Canvas.tsx의 OS 파일
 * 드롭(dataTransfer.types에 "Files") 경로와 이벤트가 전혀 겹치지 않는다.
 */
export function Dock({
  signalsOpen = false,
}: {
  /** 2026-09-19 사용자 결정: 시그널스 진입점 임시 숨김 — 버튼 복원 시 다시 사용. */
  onSignalsClick?: () => void;
  /** §4: 시그널스 패널이 열리면 독은 남은 캔버스 폭(패널 420px 제외)의 가운데로. */
  signalsOpen?: boolean;
}) {
  const t = useT();
  const setDockDrag = useWorkspace((s) => s.setDockDrag);
  const setTrashOpen = useWorkspace((s) => s.setTrashOpen);
  const trashCount = useWorkspace((s) => s.trashCount);
  // FEAT-trash-drag: 카드가 이 독의 휴지통 위에 있을 때 강조.
  const dropTargetTrash = useWorkspace((s) => s.dropTargetTrash);
  const addCardAt = useWorkspace((s) => s.addCardAt);
  const addFrameAt = useWorkspace((s) => s.addFrameAt);
  const setExpandedCard = useWorkspace((s) => s.setExpandedCard);
  const finderOpen = useFinder((s) => s.open);
  const stickerOpen = useStickerPicker((s) => s.open);
  /** 링크 주소 입력칸 — 열렸으면 놓을 자리(없으면 화면 가운데). */
  /** 사진 파일 창을 연 뒤 고른 사진을 놓을 자리(없으면 화면 가운데). */
  // 무소속 토스트와 함께 임시 숨김(2026-09-22).
  // const promoteCardToNewBoard = useWorkspace((s) => s.promoteCardToNewBoard);
  // 2026-09-19 사용자 결정: 시그널스 진입점 임시 숨김 — 버튼 복원 시 함께 되살린다.
  // const pushToast = useToasts((s) => s.push);

  const compact = useCompactControls();
  const touchControls = useTouchControls();
  const selected = useWorkspace((s) => s.selectedIds.length === 1 ? s.cards.find((c) => c.id === s.selectedIds[0]) : undefined);
  const controlsBlocked = useWorkspace((s) => s.penMode || !!s.expandedCardId || (!!s.editingId && (!selected || linkUrl(selected) === null)));
  useEffect(() => { if (!touchControls) useMobileCanvas.getState().close(); }, [touchControls]);
  const [moreOpen, setMoreOpen] = useState(false);
  // 폰: 평상시에는 + 하나만 보이고, 누르면 만들기 도구가 그 위로 펼쳐진다.
  const [fanOpen, setFanOpen] = useState(false);
  const fabRef = useRef<HTMLButtonElement>(null);
  const createdFromMenu = useRef(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const attachDock = useCallback((el: HTMLDivElement | null) => {
    dockRef.current = el;
    dockSlotRef(el);
  }, []);
  const [canvasWidth, setCanvasWidth] = useState(FALLBACK_VIEWPORT_WIDTH);
  const [reducedMotion, setReducedMotion] = useState(false);
  // 이름표를 보여줄 아이콘 — 바뀔 때만 setState(렌더). 크기는 아래 MotionValue가 맡는다.
  const [hoveredId, setHoveredId] = useState<MagnifyId | null>(null);
  // spec 030: 이름표 옆 단축키 표기. 맥은 ⌘, 그 밖은 Ctrl+. 하이드레이션은 ⌘로 맞추고 마운트 뒤 반영한다.
  const hoveredRef = useRef<MagnifyId | null>(null);
  /** 커서 x(화면 좌표). 독 밖·확대 꺼짐이면 Infinity → 모든 아이콘 기본 크기. */
  const mouseX = useMotionValue(Infinity);
  /** 버튼별 "평상시(확대 전) 레이아웃" 중심 x — enter·첫 move 때만 측정해 캐시한다. */
  const centers = useMotionValue<Centers>({});
  const centersValidRef = useRef(false);
  /** 버튼별 현재 크기 MotionValue — 측정 시 확대분을 빼 평상시 좌표로 되돌리는 데 쓴다. */
  const sizeValuesRef = useRef<Partial<Record<MagnifyId, MotionValue<number>>>>({});
  /**
   * 커서 왼쪽 확대분 — 독을 이만큼 왼쪽으로 당겨 커서 밑 지점이 제자리에 있게 한다(맥 독).
   * 이게 없으면 독이 오른쪽으로만 늘어나 커서 밑 아이콘이 밀리고 옆 아이콘이 커진다.
   */
  const shiftX = useMotionValue(0);
  const recomputeShift = useCallback(() => {
    const x = mouseX.get();
    const base = layout.dock.iconBase;
    let shift = 0;
    for (const [id, c] of Object.entries(centers.get()) as [MagnifyId, number][]) {
      const extra = (sizeValuesRef.current[id]?.get() ?? base) - base;
      if (extra <= 0) continue;
      // 커서가 이 버튼 평상시 칸의 어디쯤인지(0~1) — 그 비율만큼의 확대분이 커서 왼쪽에 생긴다.
      const t = Math.min(1, Math.max(0, (x - (c - base / 2)) / base));
      shift += extra * t;
    }
    shiftX.set(-shift);
  }, [mouseX, centers, shiftX]);
  useEffect(() => mouseX.on("change", recomputeShift), [mouseX, recomputeShift]);
  // 2단계 리뷰 P1-1: 독 실제 렌더 폭(레이아웃 토큰은 근사치일 뿐 — 버튼 슬롯이
  // hover로 커지면 실제 폭도 달라진다). 가운데 정렬·툴바 회피는 이 실측값을 쓴다.
  const [dockWidth, setDockWidth] = useState<number>(layout.dock.width);
  // 확대 중에도 가운데 정렬 기준은 "평상시 폭"이다 — 커진 폭으로 가운데를 다시 잡으면
  // 독이 커서 아래에서 옆으로 밀려 hover 대상이 바뀌고 확대가 출렁인다. 실측 폭에서
  // 버튼들의 확대분(현재 크기 - 40)을 빼 평상시 폭을 구한다(확대·복귀 스프링 도중에도 left 고정).
  const restExtra = () => {
    let extra = 0;
    for (const mv of Object.values(sizeValuesRef.current)) {
      if (mv) extra += mv.get() - layout.dock.iconBase;
    }
    return extra;
  };

  /* ─ 화면 폭 추적 — 360px 미만이면 확대를 끈다 ─ */
  useEffect(() => {
    const onResize = () => {
      // 레이아웃이 바뀌면 캐시한 버튼 중심은 무효 — 다음 move에서 다시 잰다.
      centersValidRef.current = false;
      setCanvasWidth(window.innerWidth);
      setMoreOpen(false);
    };
    // 하이드레이션 첫 렌더는 서버와 같은 폴백을 쓴다 — 실측값은 여기(커밋 후)에서 반영.
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  /* ─ prefers-reduced-motion — 켜져 있으면 확대 애니메이션을 끄고 이름표만 ─ */
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    // 초기값도 effect에서 반영(렌더 중 window.matchMedia 접근 금지).
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  /* ─ 독 실제 폭 실측(2단계 리뷰 P1-1) ─ */
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") {
      const w = el.getBoundingClientRect().width;
      if (w) setDockWidth(w);
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (!w) return;
      // 0.5px 단위로 반올림 — 스프링 도중 소수점 흔들림으로 setState가 반복되지 않게.
      setDockWidth(Math.round((w - restExtra()) * 2) / 2);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const effectiveCanvasWidth = signalsOpen ? canvasWidth - SIGNALS_PANEL_WIDTH : canvasWidth;
  // §4: 캔버스가 좁으면(<360px) hover 추적 자체를 끈다(이름표도 없음).
  // 동작 줄이기(prefers-reduced-motion)는 hover는 추적하되 크기 확대만 끈다(이름표는 유지).
  const hoverTrackingEnabled = !compact && effectiveCanvasWidth >= MIN_MAGNIFY_CANVAS_WIDTH;
  const sizingEnabled = hoverTrackingEnabled && !reducedMotion;

  /**
   * 맥 독 확대 — 버튼 중심(평상시 레이아웃 기준)을 한 번 재서 캐시한다.
   * dockRef 아래 [data-dock-id] 버튼들을 이벤트 핸들러 안에서만 조회한다(렌더 중 ref
   * 접근 금지 — react-hooks/refs). 확대 도중 다시 재더라도 앞 버튼들의 확대분을 빼
   * 평상시 좌표로 되돌리므로 커서↔확대 피드백 출렁임이 없다.
   */
  const measureCenters = () => {
    const dockEl = dockRef.current;
    if (!dockEl) return;
    const base = layout.dock.iconBase;
    const next: Centers = {};
    let shift = 0;
    dockEl.querySelectorAll<HTMLButtonElement>("button[data-dock-id]").forEach((btn) => {
      const id = btn.dataset.dockId as MagnifyId;
      const rect = btn.getBoundingClientRect();
      const extra = (sizeValuesRef.current[id]?.get() ?? base) - base;
      next[id] = rect.left - shiftX.get() + rect.width / 2 - shift - extra / 2;
      shift += extra;
    });
    centers.set(next);
    centersValidRef.current = true;
  };

  const sizeUnsubRef = useRef<Partial<Record<MagnifyId, () => void>>>({});
  const registerSize = useCallback(
    (id: MagnifyId, mv: MotionValue<number> | null) => {
      sizeUnsubRef.current[id]?.();
      delete sizeUnsubRef.current[id];
      if (mv) {
        sizeValuesRef.current[id] = mv;
        sizeUnsubRef.current[id] = mv.on("change", recomputeShift);
      } else delete sizeValuesRef.current[id];
    },
    [recomputeShift],
  );

  // 시그널스 패널 토글·독 위치 변화 때도 캐시한 중심을 버린다(위 onResize와 같은 이유).
  useEffect(() => {
    centersValidRef.current = false;
  }, [signalsOpen, effectiveCanvasWidth, dockWidth]);

  // 확대가 꺼지면(reduced-motion 전환·좁은 캔버스) 커서 값을 치워 기본 크기로.
  useEffect(() => {
    if (!sizingEnabled) mouseX.set(Infinity);
  }, [sizingEnabled, mouseX]);

  const handleDockMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!hoverTrackingEnabled) return;
    if (!centersValidRef.current) measureCenters();
    // 크기: MotionValue만 갱신 — React 렌더 없음.
    if (sizingEnabled) mouseX.set(e.clientX);
    // 이름표: 가장 가까운 아이콘이 LABEL_THRESHOLD 안이면 그 아이콘. 바뀔 때만 렌더.
    let best: MagnifyId | null = null;
    let bestDistance = Infinity;
    for (const [id, c] of Object.entries(centers.get()) as [MagnifyId, number][]) {
      const d = Math.abs(e.clientX - c);
      if (d < bestDistance) {
        bestDistance = d;
        best = id;
      }
    }
    const nextHovered = bestDistance <= LABEL_THRESHOLD ? best : null;
    // 같은 값이면 setState 자체를 부르지 않는다(React의 같은 값 bail-out도 한 번은 렌더를 돌 수 있다).
    if (hoveredRef.current !== nextHovered) {
      hoveredRef.current = nextHovered;
      setHoveredId(nextHovered);
    }
  };
  const handleDockMouseLeave = () => {
    mouseX.set(Infinity);
    hoveredRef.current = null;
    setHoveredId(null);
  };

  /**
   * 놓은 위치가 캔버스 위면 그 위치에 카드/판/함을 만든다. 캔버스 밖(독 위 포함)이면 no-op.
   * Sidebar.tsx의 tryDrop을 그대로 이식 — 좌표 변환·시스템 보드 토스트 동일.
   */
  const tryDrop = useCallback(
    (toolId: DockToolId, clientX: number, clientY: number) => {
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const canvasEl = el?.closest<HTMLElement>("[data-canvas-root='true']");
      if (!canvasEl || !canCreateCards()) return;
      const rect = canvasEl.getBoundingClientRect();
      const viewportNow = useWorkspace.getState().viewport;
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      // 2단계 리뷰 P1-4: kind별 실제 폭의 절반만큼 빼야 드롭 위치가 드래그 프리뷰
      // 중심과 일치한다(예전엔 세 kind 모두 -120 하나로 고정 — frame(320폭)·board
      // (200폭)에서는 중심이 어긋났다).
      const halfWidth =
        toolId === "photo" ? PHOTO_DEFAULT_WIDTH / 2
        : toolId === "index" ? INDEX_WIDTH / 2
        : widthForKind(kindForTool(previewToolOf(toolId))) / 2;
      const wx = (sx - viewportNow.x) / viewportNow.scale - halfWidth;
      const wy = (sy - viewportNow.y) / viewportNow.scale - 20;

      if (isDockOnly(toolId)) {
        createDockOnly(toolId, { x: wx, y: wy }, { touchControls });
        return;
      }
      if (toolId === "frame") {
        addFrameAt(wx, wy);
        return;
      }

      const id = addCardAt(toolId as ToolId, wx, wy);
      if (compact && toolId === "text") setExpandedCard(id, "edit");
      // 임시 숨김(2026-09-22 사용자 결정): 시스템 보드에 메모를 놓을 때 뜨던
      // "이 메모는 무소속이에요 / 새 프로젝트" 토스트. 되돌리려면 주석을 푼다.
      // const newCardId = addCardAt(toolId, wx, wy);
      // if (useWorkspace.getState().currentBoardId === SYSTEM_BOARD_ID) {
      //   pushToast({
      //     tone: "calm",
      //     title: t("workspace.system.drop.toastTitle"),
      //     body: t("workspace.system.drop.toastBody"),
      //     duration: 6000,
      //     action: {
      //       label: t("workspace.system.drop.newBoard"),
      //       onClick: async () => {
      //         await promoteCardToNewBoard(newCardId);
      //       },
      //     },
      //   });
      // }
    },
    [addCardAt, addFrameAt, touchControls, compact, setExpandedCard],
  );

  /**
   * 클릭(또는 Enter) — 화면 가운데에 생성. 접근성 §8: 키보드만으로 생성 가능해야 한다.
   * 2단계 리뷰 P1-4: 중심 좌표 계산을 스토어(addFrameAtViewportCenter)로 옮겨
   * addCardAtViewportCenter와 같은 자리에 모았다 — Dock은 호출만 한다(좌표 계산 중복 제거).
   */
  const createAtCenter = useCallback(
    (toolId: DockToolId) => {
      if (compact) setFanOpen(false);
      createToolAtCenter(toolId, { compact, touchControls });
    },
    [compact, touchControls],
  );

  // 펼친 도구 밖을 누르면 접는다. 더 보기 메뉴는 포털이라 따로 본다.
  useEffect(() => {
    if (!compact || !fanOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (dockRef.current?.contains(target) || fabRef.current?.contains(target)) return;
      if (target.closest("[data-radix-popper-content-wrapper]")) return;
      setFanOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [compact, fanOpen]);

  const LABELS: Record<string, string> = {
    "workspace.tool.frame": t("workspace.tool.frame"),
    "capture.tool.text": t("capture.tool.text"),
    "workspace.tool.todo": t("workspace.tool.todo"),
    "workspace.tool.link": t("workspace.tool.link"),
    "workspace.tool.photo": t("workspace.tool.photo"),
    "workspace.tool.textbox": t("workspace.tool.textbox"),
    "workspace.tool.index": t("workspace.tool.index"),
    "workspace.tool.sticker": t("workspace.tool.sticker"),
    "workspace.tool.board": t("workspace.tool.board"),
    "signals.sidebar.label": t("signals.sidebar.label"),
    "workspace.tool.trash": t("workspace.tool.trash"),
  };

  /* ─ 레이아웃: 남은 캔버스 폭 가운데 + 줌 바/펜 툴바 회피 ─
   * 2단계 리뷰 P1-1: layout.dock.width(고정 토큰) 대신 dockWidth(실측)로 계산 —
   * 버튼 슬롯이 평상시 iconBase(40px)이고 hover로만 커지므로 실제 폭은 토큰의
   * 근사치일 뿐이다. */
  if (touchControls && selected && !controlsBlocked) return compact ? null : <MobileCardControls compact={compact} />;

  let centerX = effectiveCanvasWidth / 2;
  const rightEdge = effectiveCanvasWidth - RIGHT_TOOLBAR_RESERVED;
  if (centerX + dockWidth / 2 > rightEdge) {
    centerX = rightEdge - dockWidth / 2;
  }
  centerX = Math.max(dockWidth / 2 + EDGE_MARGIN, centerX);
  const dockLeft = centerX - dockWidth / 2;

  const fab = compact && (
    <button
      ref={fabRef}
      type="button"
      data-canvas-control="dock"
      data-dock-fab=""
      aria-label={fanOpen ? t("workspace.dock.close") : t("workspace.dock.open")}
      aria-expanded={fanOpen}
      onClick={() => setFanOpen((v) => !v)}
      // 데스크톱 독을 한 칸으로 접은 모양 — 같은 유리·둥글기.
      className="fixed left-1/2 z-[var(--z-panel)] flex -translate-x-1/2 cursor-pointer items-center justify-center rounded-[22px] text-[30px] font-light leading-none text-[#111111] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-blue"
      style={{
        bottom: `calc(${layout.dock.bottomMargin}px + env(safe-area-inset-bottom, 0px))`,
        width: layout.dock.height,
        height: layout.dock.height,
        ...glassDock,
      }}
    >
      <span aria-hidden className="transition-transform duration-150" style={{ transform: fanOpen ? "rotate(45deg)" : undefined }}>+</span>
    </button>
  );

  if (compact && !fanOpen) {
    return (
      <>
        <StickerPicker />
        {fab}
      </>
    );
  }

  return (
    <>
    {/* moss/240: 폰에서는 아래에서 올라오는 시트로 뜬다. */}
    <StickerPicker />
    {fab}
    <motion.div
      ref={attachDock}
      data-canvas-control="dock"
      data-compact={compact}
      data-mobile-more-open={compact && moreOpen}
      role="toolbar"
      aria-label={t("workspace.dock.label")}
      onMouseEnter={() => {
        centersValidRef.current = false;
      }}
      onMouseLeave={handleDockMouseLeave}
      onMouseMove={handleDockMouseMove}
      onTouchStart={() => {
        // 터치에는 hover가 없다 — 이전 합성 mousemove가 남긴 확대를 푼다.
        mouseX.set(Infinity);
        centersValidRef.current = false;
      }}
      className={`${styles.dock} fixed z-[var(--z-panel)] flex items-center gap-1 rounded-[22px] px-3`}
      style={{
        left: compact ? "50%" : dockLeft,
        translate: compact ? "-50% 0" : undefined,
        // 폰에서는 + 단추 위로 펼쳐진다.
        bottom: `calc(${compact ? layout.dock.bottomMargin + layout.dock.height + 12 : layout.dock.bottomMargin}px + env(safe-area-inset-bottom, 0px))`,
        height: layout.dock.height,
        // macOS 독 오마주 — 반투명 유리.
        ...glassDock,
        x: shiftX,
      }}
    >
      <MagnifiedMarker
        mouseX={mouseX}
        centers={centers}
        registerSize={registerSize}
        reducedMotion={reducedMotion}
        showLabel={hoveredId === "marker"}
      />

      {DOCK_ITEMS.filter((item) => (item.draggable || item.toolId === "sticker") && (!compact || ["text", "todo", "photo", "sticker"].includes(item.toolId))).map((item) => (
        <Fragment key={item.toolId}>
        {/* 만드는 도구와 성격이 다른 폴더·휴지통을 macOS 독처럼 구분선으로 나눈다. */}
        {item.toolId === "board" && <div data-dock-separator className="mx-1.5 h-10 w-px shrink-0 self-center bg-black/15" aria-hidden />}
        <DockButton
          item={item}
          label={LABELS[item.labelKey]}
          mouseX={mouseX}
          centers={centers}
          registerSize={registerSize}
          showLabel={compact || hoveredId === item.toolId}
          shortcut={compact ? undefined : shortcutText(item.toolId)}
          description={t(`reviewCanvas.descriptions.${item.toolId}`)}
          reducedMotion={reducedMotion}
          // finder-folders N6: 폴더 도구는 끌어 만들지 않는다 — 누르면 Finder 창이 열린다.
          pressed={item.toolId === "board" ? finderOpen : item.toolId === "sticker" ? stickerOpen : undefined}
          onDragStart={item.toolId === "board" || item.toolId === "sticker" ? undefined : (screenX, screenY) =>
            setDockDrag({ toolId: previewToolOf(item.toolId), face: previewFaceOf(item.toolId), screenX, screenY })
          }
          onDragMove={(screenX, screenY) =>
            setDockDrag({ toolId: previewToolOf(item.toolId), face: previewFaceOf(item.toolId), screenX, screenY })
          }
          onDragEnd={() => setDockDrag(null)}
          onDrop={(toolId, x, y) => tryDrop(toolId, x, y)}
          onClick={() => createAtCenter(item.toolId)}
        />
        </Fragment>
      ))}

      {compact && (
        <DropdownMenu.Root open={moreOpen} onOpenChange={setMoreOpen} modal={false}>
          <DropdownMenu.Trigger asChild>
            <button type="button" aria-label={t("workspace.dock.more")}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-2xl focus-visible:outline-2 focus-visible:outline-accent-blue">
              ⋯
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content side="top" align="center" sideOffset={12} collisionPadding={12}
              aria-label={t("workspace.dock.more")}
              onCloseAutoFocus={(event) => {
                // A created card owns focus; Escape/outside dismissal returns to More.
                if (createdFromMenu.current) event.preventDefault();
                createdFromMenu.current = false;
              }}
              className={styles.moreMenu}>
              {/* Extra tools create at viewport center; primary tools retain drag/drop. */}
              {/* moss/070: 인덱스는 모바일 도크 범위 밖이라 더보기 메뉴에 넣지 않는다. */}
              {DOCK_ITEMS.filter(item => item.draggable && !["text", "todo", "photo", "index"].includes(item.toolId)).map(item => (
                <DropdownMenu.Item key={item.toolId}
                  aria-label={LABELS[item.labelKey]}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 outline-none data-[highlighted]:bg-[color:var(--color-hover)]"
                  onSelect={() => { createdFromMenu.current = true; createAtCenter(item.toolId); }}>
                  <Image src={item.icon} alt="" width={32} height={32} unoptimized draggable={false} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span>{LABELS[item.labelKey]}</span>
                    <small className="text-[11px] leading-relaxed text-text-muted">{t(`reviewCanvas.descriptions.${item.toolId}`)}</small>
                  </span>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}

      {/* FEAT-trash: 독 맨 끝 휴지통 — 클릭하면 패널, 메모가 있으면 점 배지. 폰은 계정 메뉴에 있다. */}
      {!compact && <DockButton
        item={DOCK_ITEMS.find((i) => i.toolId === "trash")!}
        label={LABELS["workspace.tool.trash"]}
        mouseX={mouseX}
        centers={centers}
        registerSize={registerSize}
        showLabel={hoveredId === "trash"}
        reducedMotion={reducedMotion}
        badge={trashCount > 0}
        dropTarget={dropTargetTrash}
        onClick={() => setTrashOpen(true)}
      />}

      {/*
       * 2026-09-19 사용자 결정: 시그널스 진입점 임시 숨김(삭제 아님).
       * 되돌리려면 이 블록의 주석을 풀고 Dock의 onSignalsClick prop도 함께 복원한다.
       * (펜 버튼 자리는 wall-marker n2에서 왼쪽 마카 트레이가 대신한다.)
      <div className="mx-1 h-6 w-px bg-border" aria-hidden />

      <DockButton
        item={DOCK_ITEMS.find((i) => i.toolId === "signals")!}
        label={LABELS["signals.sidebar.label"]}
        mouseX={mouseX}
        centers={centers}
        registerSize={registerSize}
        showLabel={hoveredId === "signals"}
        reducedMotion={reducedMotion}
        onClick={() => onSignalsClick?.()}
      />
      */}
    </motion.div>
    </>
  );
}

/** 독 버튼 하나의 확대 크기. 커서·중심 MotionValue에서 파생하고 스프링으로 따라간다. 둘 다 React 렌더 밖에서 돈다. */
/** 버튼 크기 → 72px로 그린 아이콘의 배율. */
function useIconScale(size: MotionValue<number>): MotionValue<number> {
  return useTransform(size, (s) => s / layout.dock.iconHover);
}

function useMagnifiedSize(
  id: MagnifyId,
  mouseX: MotionValue<number>,
  centers: MotionValue<Centers>,
  registerSize: (id: MagnifyId, mv: MotionValue<number> | null) => void,
  reducedMotion: boolean,
): MotionValue<number> {
  const target = useTransform(() => {
    const c = centers.get()[id];
    return c === undefined ? layout.dock.iconBase : magnifiedSize(mouseX.get() - c);
  });
  const spring = useSpring(target, MAGNIFY_SPRING);
  // 동작 줄이기면 스프링을 건너뛴다(확대 자체도 Dock이 꺼 두므로 늘 40px).
  const size = reducedMotion ? target : spring;
  useEffect(() => {
    registerSize(id, size);
    return () => registerSize(id, null);
  }, [id, size, registerSize]);
  return size;
}

/** 마카 트레이도 다른 독 버튼처럼 커서 가까이에서 커지고 이름표를 띄운다. */
function MagnifiedMarker({
  mouseX,
  centers,
  registerSize,
  reducedMotion,
  showLabel,
}: {
  mouseX: MotionValue<number>;
  centers: MotionValue<Centers>;
  registerSize: (id: MagnifyId, mv: MotionValue<number> | null) => void;
  reducedMotion: boolean;
  showLabel: boolean;
}) {
  const size = useMagnifiedSize("marker", mouseX, centers, registerSize, reducedMotion);
  return <MarkerTray size={size} showLabel={showLabel} />;
}

function DockButton({
  item,
  label,
  mouseX,
  centers,
  registerSize,
  showLabel,
  description,
  shortcut,
  reducedMotion,
  pressed,
  badge,
  dropTarget,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDrop,
  onClick,
}: {
  item: DockItem;
  label: string;
  /** 커서 x — Dock이 mousemove마다 set한다(렌더 없음). */
  mouseX: MotionValue<number>;
  /** 버튼별 평상시 중심 x 캐시. */
  centers: MotionValue<Centers>;
  registerSize: (id: MagnifyId, mv: MotionValue<number> | null) => void;
  showLabel: boolean;
  description?: string;
  /** 이름표 옆에 보일 단축키(예: "T"). 없으면 이름만. */
  shortcut?: string;
  reducedMotion: boolean;
  pressed?: boolean;
  /** FEAT-trash: 점 배지 — 휴지통에 메모가 있을 때. */
  badge?: boolean;
  /** FEAT-trash-drag: 카드 드래그가 이 버튼 위에 있으면 연두 강조 + 1.08배. */
  dropTarget?: boolean;
  onDragStart?: (screenX: number, screenY: number) => void;
  onDragMove?: (screenX: number, screenY: number) => void;
  onDragEnd?: () => void;
  onDrop?: (toolId: DockToolId, clientX: number, clientY: number) => void;
  onClick: () => void;
}) {
  const draggedRef = useRef(false);
  const [focused, setFocused] = useState(false);
  const size = useMagnifiedSize(item.toolId, mouseX, centers, registerSize, reducedMotion);
  const iconScale = useIconScale(size);

  /** 마우스로 누를 때 버튼이 포커스를 가져가거나 글자가 선택되지 않게 막는다. */
  const handleMouseDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (onDragStart && e.button === 0) e.preventDefault();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!onDragStart || e.button !== 0) return;
    const { pointerId, pointerType } = e;
    if (activeDrag) {
      // 같은 포인터(또는 같은 종류의 새 첫 포인터)가 다시 눌렸으면 앞 끌기는 끝을 놓친 것이다.
      const stale =
        activeDrag.pointerId === pointerId || (e.isPrimary && activeDrag.pointerType === pointerType);
      if (!stale) return;
      activeDrag.cancel();
    }
    const startX = e.clientX;
    const startY = e.clientY;
    const threshold = pointerType === "touch" || pointerType === "pen" ? TOUCH_DRAG_THRESHOLD : DRAG_THRESHOLD;
    let started = false;
    draggedRef.current = false;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= threshold) return;
        started = true;
        draggedRef.current = true;
        onDragStart(ev.clientX, ev.clientY);
      }
      onDragMove?.(ev.clientX, ev.clientY);
    };

    const cleanup = () => {
      activeDrag = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", cancel);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (!started) return; // 단순 클릭 — onClick에 위임
      onDragEnd?.();
      onDrop?.(item.toolId, ev.clientX, ev.clientY);
    };

    // 2단계 리뷰 P2: 창 밖에서 놓거나(blur) 브라우저가 포인터를 거두면(pointercancel)
    // pointerup이 오지 않아 드래그 상태가 영구히 남는다 — 생성 없이 정리.
    const cancel = () => {
      cleanup();
      if (started) onDragEnd?.();
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) cancel();
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      cleanup();
      onDragEnd?.();
      // Esc로 취소했어도 놓기가 바로 뒤따르면 click이 발화한다 — 흡수(생성 없음).
      draggedRef.current = true;
    };

    activeDrag = { pointerId, pointerType, cancel };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", cancel);
  };

  /** 손가락·펜 끌기 뒤에는 click이 오지 않는다 — 남은 흡수 표시가 키보드 실행을 삼키지 않게 지운다. */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (isCommitEnter(e) || e.key === " ") draggedRef.current = false;
  };

  const handleClick = () => {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    onClick();
  };

  return (
    <motion.button
      type="button"
      data-dock-id={item.toolId}
      onMouseDown={handleMouseDown}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onClick={handleClick}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      title={[shortcut ? `${label} ${shortcut}` : label, description].filter(Boolean).join(" · ")}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      aria-pressed={pressed}
      className={[
        "group relative flex flex-col items-center justify-center outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-accent-blue",
        // FEAT-trash-drag: 드롭 대상 강조 — 연두 배경(브레드크럼 드롭 강조와 같은 색).
        dropTarget ? "rounded-full bg-accent-lime/30" : "",
      ].join(" ")}
      style={{
        // 2단계 리뷰 P1-1: 슬롯을 hover 크기(72px)로 고정하지 않는다 — 평상시
        // iconBase(40px)이고 hover 확대만큼만 늘어나야(맥 독처럼) 독 실제 폭이
        // layout.dock.width 근사치에 맞고 가운데 정렬이 어긋나지 않는다.
        // 호버 성능: width/height는 MotionValue — mousemove마다 React 렌더·CSS transition 없이
        // motion이 rAF 한 번에 DOM style을 쓴다.
        width: size,
        height: size,
        // FEAT-trash-drag: dropTarget이면 hover 확대 크기에 1.08을 곱해 키운다(AC-5).
        // transform은 레이아웃 폭에 영향이 없어 독 가운데 정렬을 흔들지 않는다.
        transform: dropTarget ? "scale(1.08)" : undefined,
        transition: "transform 120ms ease-out",
        // 끌 수 있는 버튼은 브라우저가 손가락·펜 끌기를 스크롤로 가져가지 못하게 한다.
        touchAction: onDragStart ? "none" : undefined,
      }}
    >
      {/* 아이콘은 확대 최대 크기로 한 번만 그리고 transform으로 줄인다. 크기를 매 프레임 바꾸면
          필터 든 SVG와 그림자를 매번 다시 그려 프레임을 놓친다(독 확대 덜컥임). */}
      <motion.span
        className="pointer-events-none absolute left-1/2 top-1/2 flex items-center justify-center"
        style={{
          width: layout.dock.iconHover,
          height: layout.dock.iconHover,
          marginLeft: -layout.dock.iconHover / 2,
          marginTop: -layout.dock.iconHover / 2,
          scale: iconScale,
          willChange: "transform",
          filter: pressed
            ? "drop-shadow(0 4px 8px rgba(0,0,0,0.18))"
            : "drop-shadow(0 1px 1px rgba(0,0,0,0.14)) drop-shadow(0 3px 5px rgba(0,0,0,0.1))",
        }}
      >
        <Image
          src={item.icon}
          alt={label}
          width={88}
          height={88}
          priority
          unoptimized
          draggable={false}
          className="select-none object-contain h-full w-full"
        />
      </motion.span>
      {badge && (
        <span
          aria-hidden="true"
          data-dock-badge="true"
          className="absolute right-0 top-0 h-2 w-2 rounded-full"
          style={{ background: "var(--color-accent-blue)" }}
        />
      )}
      {(showLabel || focused) && (
        <span data-dock-label="true" className="pointer-events-none absolute -top-6 whitespace-nowrap rounded bg-bg/95 px-1.5 py-1 text-[11px] leading-none text-text">
          {label}
          {shortcut && (
            <span data-dock-shortcut="true" className="ml-1.5 text-text-muted">
              {shortcut}
            </span>
          )}
        </span>
      )}
    </motion.button>
  );
}
