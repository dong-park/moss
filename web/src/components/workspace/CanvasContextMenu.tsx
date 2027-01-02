"use client";

import Image from "next/image";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@/i18n/Provider";
import { isCommitEnter, isComposingKey } from "./ime";

export type RadialPaletteItemId =
  | "memo"
  | "todo"
  | "link"
  | "photo"
  | "textbox"
  | "frame"
  | "marker";

export interface RadialPaletteItem {
  id: RadialPaletteItemId;
  icon: string;
  labelKey: string;
}

export const RADIAL_PALETTE_ITEMS: readonly RadialPaletteItem[] = [
  { id: "memo", icon: "/icons/dock/paper/memo.svg", labelKey: "capture.tool.text" },
  { id: "todo", icon: "/icons/dock/paper/todo.svg", labelKey: "workspace.tool.todo" },
  { id: "link", icon: "/icons/dock/paper/link.svg", labelKey: "workspace.tool.link" },
  { id: "photo", icon: "/icons/dock/paper/photo.svg", labelKey: "workspace.tool.photo" },
  { id: "textbox", icon: "/icons/dock/paper/text.svg", labelKey: "workspace.tool.textbox" },
  { id: "frame", icon: "/icons/dock/paper/board.svg", labelKey: "workspace.tool.frame" },
  { id: "marker", icon: "/icons/dock/paper/marker.svg", labelKey: "workspace.marker.panel.title" },
];

/** 원형 팔레트 한 칸. 아이콘 그림(`icon`)이나 직접 그린 모양(`visual`) 중 하나를 쓴다. */
export interface RadialMenuEntry {
  id: string;
  label: string;
  icon?: string;
  visual?: ReactNode;
  selected?: boolean;
}

export const ORBIT_RADIUS = 88;
export const TILE_SIZE = 68;
export const OUTER_RADIUS = 134;
export const PALETTE_SIZE = 268;
export const DEADZONE_RADIUS = 28;
export const MAX_GESTURE_RADIUS = 200;
export const EDGE_PADDING_PX = 8;

const PALETTE_HALF = PALETTE_SIZE / 2;
const DRAG_GESTURE_THRESHOLD = 12;
const RASTER_SIZE = 96;

const rasterIconCache = new Map<string, string>();
const preloadedImages: HTMLImageElement[] = [];
let preloadStarted = false;

/**
 * SVG 아이콘(`feTurbulence`·`feDropShadow` 필터 포함)을 오프스크린 캔버스(96x96, Retina)에
 * 1회 프리-래스터화해 메모리 캐시에 저장한다. 우클릭 시점의 SVG 디코딩 지연을 없앤다.
 */
export function preloadRadialPaletteIcons(): void {
  if (preloadStarted) return;
  if (typeof window === "undefined" || typeof document === "undefined") return;
  preloadStarted = true;

  for (const item of RADIAL_PALETTE_ITEMS) {
    if (rasterIconCache.has(item.icon)) continue;
    try {
      const img = new window.Image();
      img.decoding = "sync";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = RASTER_SIZE;
          canvas.height = RASTER_SIZE;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          ctx.drawImage(img, 0, 0, RASTER_SIZE, RASTER_SIZE);
          const dataUrl = canvas.toDataURL("image/png");
          if (dataUrl.startsWith("data:image/png")) {
            rasterIconCache.set(item.icon, dataUrl);
            const pngImg = new window.Image();
            pngImg.decoding = "sync";
            pngImg.src = dataUrl;
            preloadedImages.push(pngImg);
          }
        } catch {
          // 오프스크린 canvas 미지원 환경(jsdom 등)에서는 원본 SVG 경로를 유지한다.
        }
      };
      img.src = item.icon;
      preloadedImages.push(img);
    } catch {
      // 이미지 생성이 불가능한 환경에서는 무시하고 원본 경로로 폴백한다.
    }
  }
}

/** 프리-래스터화된 PNG data URL이 있으면 우선 반환하고, 없으면 원본 아이콘 경로를 반환한다. */
export function resolvePaletteIconSrc(iconPath: string): string {
  return rasterIconCache.get(iconPath) ?? iconPath;
}

export interface CanvasContextMenuProps {
  x: number;
  y: number;
  onSelect: (itemId: string) => void;
  onClose: () => void;
  /** 없으면 카드 팔레트(RADIAL_PALETTE_ITEMS)다. */
  entries?: readonly RadialMenuEntry[];
  ariaLabel?: string;
  /** tiles: 아이콘 타일(기본). minimal: 흰 원판 위에 모양만 두고 이름은 가운데에 한 줄. */
  variant?: "tiles" | "minimal";
  tileSize?: number;
  orbitRadius?: number;
}

/**
 * 팔레트 중심 좌표를 뷰포트 경계 안으로 클램프한다.
 * 뷰포트 폭/높이가 팔레트 전체 크기보다 작으면 정중앙을 반환한다.
 */
export function clampPaletteCenter(
  x: number,
  y: number,
  viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280,
  viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800,
): { x: number; y: number } {
  const minCenterX = OUTER_RADIUS + EDGE_PADDING_PX;
  const maxCenterX = viewportWidth - OUTER_RADIUS - EDGE_PADDING_PX;
  const minCenterY = OUTER_RADIUS + EDGE_PADDING_PX;
  const maxCenterY = viewportHeight - OUTER_RADIUS - EDGE_PADDING_PX;

  const clampedX =
    minCenterX > maxCenterX
      ? viewportWidth / 2
      : Math.min(Math.max(minCenterX, x), maxCenterX);
  const clampedY =
    minCenterY > maxCenterY
      ? viewportHeight / 2
      : Math.min(Math.max(minCenterY, y), maxCenterY);

  return { x: clampedX, y: clampedY };
}

/**
 * 12시(-90°)에서 시작해 시계 방향으로 `index`번째 항목의 중심 오프셋을 계산한다.
 */
export function radialItemOffset(
  index: number,
  count: number,
  radius = ORBIT_RADIUS,
): { dx: number; dy: number } {
  if (count <= 0) return { dx: 0, dy: 0 };
  const angleRad = ((-90 + (360 / count) * index) * Math.PI) / 180;
  return {
    dx: Math.cos(angleRad) * radius,
    dy: Math.sin(angleRad) * radius,
  };
}

/**
 * 팔레트 중심 기준 상대 좌표(dx, dy)가 가리키는 항목 인덱스를 반환한다.
 * 데드존(DEADZONE_RADIUS) 안쪽이나 최대 반경(MAX_GESTURE_RADIUS) 바깥이면 null.
 */
export function resolveRadialItemIndex(
  dx: number,
  dy: number,
  count = RADIAL_PALETTE_ITEMS.length,
): number | null {
  if (count <= 0) return null;
  const dist = Math.hypot(dx, dy);
  if (dist < DEADZONE_RADIUS || dist > MAX_GESTURE_RADIUS) {
    return null;
  }
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const sectorDeg = 360 / count;
  const normalized = (((angleDeg + 90 + sectorDeg / 2) % 360) + 360) % 360;
  return Math.floor(normalized / sectorDeg) % count;
}

/**
 * 데스크톱 오버레이·간편모드 빈 캔버스 우클릭 원형 메모 팔레트.
 * 클릭 선택과 우클릭 홀드-드래그 후 떼기(Pie Menu), 키보드 탐색을 모두 지원하며
 * 투명 배경 위에서도 또렷하게 읽히도록 불투명 타일(`bg-panel/95`)과 그림자를 유지한다.
 */
export function CanvasContextMenu({
  x,
  y,
  onSelect,
  onClose,
  entries: entriesProp,
  ariaLabel,
  tileSize = TILE_SIZE,
  variant = "tiles",
  orbitRadius = ORBIT_RADIUS,
}: CanvasContextMenuProps) {
  const t = useT();
  const entries: readonly RadialMenuEntry[] =
    entriesProp ??
    RADIAL_PALETTE_ITEMS.map((item) => ({ id: item.id, label: t(item.labelKey), icon: item.icon }));
  const entriesRef = useRef(entries);
  useLayoutEffect(() => {
    entriesRef.current = entries;
  });
  const tileHalf = tileSize / 2;
  const reducedMotion = useReducedMotion();
  const menuRef = useRef<HTMLDivElement>(null);
  const handledRef = useRef(false);
  const dragHoldRef = useRef(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const activeIndexRef = useRef<number | null>(null);

  const center = clampPaletteCenter(x, y);

  const updateActiveIndex = useCallback((next: number | null) => {
    activeIndexRef.current = next;
    setActiveIndex(next);
  }, []);

  const triggerSelect = useCallback(
    (itemId: string) => {
      if (handledRef.current) return;
      handledRef.current = true;
      onSelect(itemId);
    },
    [onSelect],
  );

  const triggerClose = useCallback(() => {
    if (handledRef.current) return;
    handledRef.current = true;
    onClose();
  }, [onClose]);

  const count = entries.length;

  useEffect(() => {

    const onMouseMove = (e: MouseEvent) => {
      if ((e.buttons & 2) === 0) return;
      if (!dragHoldRef.current) {
        if (Math.hypot(e.clientX - x, e.clientY - y) < DRAG_GESTURE_THRESHOLD) {
          return;
        }
        dragHoldRef.current = true;
      }
      const hit = resolveRadialItemIndex(
        e.clientX - center.x,
        e.clientY - center.y,
        count,
      );
      if (hit !== activeIndexRef.current) {
        updateActiveIndex(hit);
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 2) return;
      if (!dragHoldRef.current) return;
      const dx = e.clientX - center.x;
      const dy = e.clientY - center.y;
      const dist = Math.hypot(dx, dy);
      const hit = resolveRadialItemIndex(dx, dy, count);
      if (hit !== null) {
        e.preventDefault();
        triggerSelect(entriesRef.current[hit].id);
        return;
      }
      if (dist > MAX_GESTURE_RADIUS) {
        triggerClose();
        return;
      }
      dragHoldRef.current = false;
    };

    const onPointerOrMouseDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      triggerClose();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        triggerClose();
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        const cur = activeIndexRef.current;
        updateActiveIndex(cur === null ? 0 : (cur + 1) % count);
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        const cur = activeIndexRef.current;
        updateActiveIndex(cur === null ? count - 1 : (cur - 1 + count) % count);
        return;
      }
      if ((isCommitEnter(e) || e.key === " ") && activeIndexRef.current !== null) {
        e.preventDefault();
        triggerSelect(entriesRef.current[activeIndexRef.current].id);
      }
    };

    const onDismiss = () => triggerClose();

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("pointerdown", onPointerOrMouseDown, true);
    window.addEventListener("mousedown", onPointerOrMouseDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);

    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("pointerdown", onPointerOrMouseDown, true);
      window.removeEventListener("mousedown", onPointerOrMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [x, y, center.x, center.y, count, triggerClose, triggerSelect, updateActiveIndex]);

  const activeOffset =
    activeIndex !== null ? radialItemOffset(activeIndex, count, orbitRadius) : null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel ?? t("workspace.canvas.contextMenu.label")}
      data-testid="canvas-context-menu"
      className="pointer-events-none fixed z-[var(--z-panel)] select-none"
      style={{
        left: center.x - PALETTE_HALF,
        top: center.y - PALETTE_HALF,
        width: PALETTE_SIZE,
        height: PALETTE_SIZE,
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {variant === "minimal" && (
        <motion.div
          aria-hidden="true"
          data-radial-disc="true"
          initial={reducedMotion ? false : { scale: 0.85, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.14, ease: "easeOut" }}
          className="pointer-events-auto absolute left-1/2 top-1/2 rounded-full bg-panel"
          style={{
            width: (orbitRadius + tileHalf + 10) * 2,
            height: (orbitRadius + tileHalf + 10) * 2,
            marginLeft: -(orbitRadius + tileHalf + 10),
            marginTop: -(orbitRadius + tileHalf + 10),
            boxShadow: "0 0 0 1px rgba(0,0,0,0.06), 0 12px 32px -8px rgba(0,0,0,0.18)",
          }}
        />
      )}

      {/* 배경 SVG 궤도 링 및 활성 포인터 선 */}
      {variant === "tiles" && <svg
        width={PALETTE_SIZE}
        height={PALETTE_SIZE}
        viewBox={`0 0 ${PALETTE_SIZE} ${PALETTE_SIZE}`}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
      >
        <circle
          cx={PALETTE_HALF}
          cy={PALETTE_HALF}
          r={orbitRadius}
          fill="none"
          stroke="rgba(148, 163, 184, 0.35)"
          strokeWidth="1.5"
        />
        {activeOffset && (
          <line
            x1={PALETTE_HALF}
            y1={PALETTE_HALF}
            x2={PALETTE_HALF + activeOffset.dx * 0.62}
            y2={PALETTE_HALF + activeOffset.dy * 0.62}
            stroke="var(--color-accent-blue)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeOpacity="0.7"
          />
        )}
      </svg>}

      {/* 중앙 허브 닫기 버튼 */}
      {variant === "minimal" ? (
        <button
          type="button"
          aria-label={t("workspace.canvas.contextMenu.close")}
          data-testid="canvas-context-menu-close"
          onClick={triggerClose}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="pointer-events-auto absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[12px] font-medium tracking-tight text-text outline-none focus-visible:ring-1 focus-visible:ring-text"
        >
          <span aria-hidden="true" data-radial-caption="true">
            {activeIndex !== null ? entries[activeIndex]?.label : (ariaLabel ?? "")}
          </span>
        </button>
      ) : (
      <button
        type="button"
        aria-label={t("workspace.canvas.contextMenu.close")}
        data-testid="canvas-context-menu-close"
        onClick={triggerClose}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="pointer-events-auto absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-panel/90 text-text-muted shadow-card-lift backdrop-blur-md transition-colors hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent-blue"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M3.5 3.5l7 7M10.5 3.5l-7 7"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
      )}

      {/* 원형 팔레트 타일 */}
      {entries.map((item, idx) => {
        const { dx, dy } = radialItemOffset(idx, count, orbitRadius);
        const isActive = activeIndex === idx;
        const label = item.label;

        return (
          <motion.button
            key={item.id}
            type="button"
            role={item.selected === undefined ? "menuitem" : "menuitemradio"}
            aria-label={label}
            data-testid={`canvas-context-menu-add-${item.id}`}
            data-palette-item={item.id}
            data-active={isActive ? "true" : "false"}
            aria-checked={item.selected === undefined ? undefined : item.selected}
            initial={
              reducedMotion
                ? { x: dx, y: dy, scale: 1, opacity: 1 }
                : { x: 0, y: 0, scale: 0.45, opacity: 0 }
            }
            animate={{
              x: dx,
              y: dy,
              scale: isActive && variant === "tiles" ? 1.12 : 1,
              opacity: 1,
            }}
            transition={
              reducedMotion
                ? { duration: 0 }
                : { type: "spring", stiffness: 520, damping: 28, mass: 0.6 }
            }
            onMouseEnter={() => updateActiveIndex(idx)}
            onMouseLeave={() => {
              if (!dragHoldRef.current && activeIndexRef.current === idx) {
                updateActiveIndex(null);
              }
            }}
            onClick={() => triggerSelect(item.id)}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className={variant === "minimal" ? [
              "pointer-events-auto absolute left-1/2 top-1/2 flex cursor-pointer items-center justify-center rounded-full outline-none transition-colors duration-100",
              isActive ? "bg-hover" : "bg-transparent",
            ].join(" ") : [
              "pointer-events-auto absolute left-1/2 top-1/2 flex cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border bg-panel/95 p-1.5 shadow-card-lift backdrop-blur-xl outline-none transition-colors focus-visible:border-accent-blue focus-visible:ring-2 focus-visible:ring-accent-blue/35",
              isActive
                ? "border-accent-blue bg-panel ring-2 ring-accent-blue/35"
                : item.selected
                  ? "border-text"
                  : "border-border hover:border-accent-blue/60",
            ].join(" ")}
            style={{
              width: tileSize,
              height: tileSize,
              marginLeft: -tileHalf,
              marginTop: -tileHalf,
              ...(variant === "minimal" && item.selected
                ? { boxShadow: "inset 0 0 0 1.5px var(--color-text, #1f2430)" }
                : null),
            }}
          >
            {item.icon ? (
              <Image
                src={resolvePaletteIconSrc(item.icon)}
                alt=""
                width={30}
                height={30}
                priority
                decoding="sync"
                unoptimized
                draggable={false}
                className="pointer-events-none h-[30px] w-[30px] select-none object-contain"
              />
            ) : (
              item.visual
            )}
            {variant === "tiles" && (
              <span className="max-w-full truncate text-[11px] font-medium leading-tight text-text">
                {label}
              </span>
            )}
          </motion.button>
        );
      })}
    </div>
  );
}
