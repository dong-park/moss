"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/i18n/Provider";

const EDGE_PADDING_PX = 8;
const FALLBACK_MENU_WIDTH = 176;
const FALLBACK_MENU_HEIGHT = 44;

export interface CanvasContextMenuProps {
  x: number;
  y: number;
  onAddMemo: () => void;
  onClose: () => void;
}

function clampToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
): { left: number; top: number } {
  if (typeof window === "undefined") return { left: x, top: y };
  const maxLeft = Math.max(EDGE_PADDING_PX, window.innerWidth - width - EDGE_PADDING_PX);
  const maxTop = Math.max(EDGE_PADDING_PX, window.innerHeight - height - EDGE_PADDING_PX);
  return {
    left: Math.min(Math.max(EDGE_PADDING_PX, x), maxLeft),
    top: Math.min(Math.max(EDGE_PADDING_PX, y), maxTop),
  };
}

/**
 * 데스크톱 오버레이·간편모드 빈 캔버스 우클릭 메뉴.
 * 투명 배경 위에서도 또렷하게 읽히도록 불투명 표면(`bg-panel`)과 그림자를 유지한다.
 */
export function CanvasContextMenu({
  x,
  y,
  onAddMemo,
  onClose,
}: CanvasContextMenuProps) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(() =>
    clampToViewport(x, y, FALLBACK_MENU_WIDTH, FALLBACK_MENU_HEIGHT),
  );

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : FALLBACK_MENU_WIDTH;
    const height = rect.height > 0 ? rect.height : FALLBACK_MENU_HEIGHT;
    setPos(clampToViewport(x, y, width, height));
  }, [x, y]);

  useEffect(() => {
    const onPointerOrMouseDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };

    const onDismiss = () => onClose();

    window.addEventListener("pointerdown", onPointerOrMouseDown, true);
    window.addEventListener("mousedown", onPointerOrMouseDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);

    return () => {
      window.removeEventListener("pointerdown", onPointerOrMouseDown, true);
      window.removeEventListener("mousedown", onPointerOrMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t("workspace.canvas.contextMenu.label")}
      data-testid="canvas-context-menu"
      className="fixed z-[var(--z-panel)] min-w-44 rounded-lg border border-border bg-panel p-1 shadow-card-lift"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button
        type="button"
        role="menuitem"
        data-testid="canvas-context-menu-add-memo"
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm text-text outline-none transition-colors hover:bg-hover focus-visible:bg-hover"
        onClick={() => {
          onAddMemo();
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
          className="shrink-0 text-text-muted"
        >
          <path
            d="M7 2.5v9M2.5 7h9"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        <span>{t("workspace.canvas.contextMenu.addMemo")}</span>
      </button>
    </div>
  );
}
