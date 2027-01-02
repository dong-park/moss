"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useEffect, useRef, useState } from "react";
import { useWorkspace, MIN_SCALE, MAX_SCALE } from "@/state/workspace";
import { useT } from "@/i18n/Provider";

import { canvasControlInsets, canvasControls, glassBar, zoomBottom } from "@/design/canvasControls";
import { layout } from "@/design/tokens";
import { useCompactControls, useStackedZoomControls } from "./useCompactControls";
import { useCoarsePointer } from "./useCoarsePointer";
import { useDockSlot } from "./dockSlot";
import styles from "./canvasControls.module.css";

const ZOOM_STEP = 1.2;

/** 모든 카드를 화면에 담는다. 줌 바와 폰 계정 메뉴의 「전체 보기」가 같이 쓴다. */
export function overviewCanvas(contentOnly = false) {
  const root = document.querySelector('[data-canvas-root="true"]');
  if (!root) return;
  const rect = root.getBoundingClientRect();
  const controls = Array.from(document.querySelectorAll('[data-canvas-control]'), el => el.getBoundingClientRect());
  useWorkspace.getState().fitAllCards({ width: rect.width, height: rect.height,
    insets: canvasControlInsets(rect.width, rect.height, rect, controls),
    ...(contentOnly ? { contentOnly: true } : {}) });
}

export function ZoomBar() {
  const t = useT();
  const compact = useCompactControls();
  const stacked = useStackedZoomControls();
  const coarse = useCoarsePointer();
  const scale = useWorkspace((s) => s.viewport.scale);
  const setScale = useWorkspace((s) => s.setScale);
  const resetViewport = useWorkspace((s) => s.resetViewport);
  const overview = overviewCanvas;

  // 폰은 두 손가락으로 확대한다. 전체 보기는 계정 메뉴에 있다.
  if (compact) return null;
  // 터치 화면은 배율 숫자 하나만 독바 옆에 둔다. 확대·축소는 두 손가락으로 한다.
  if (coarse) return <ZoomChip />;

  return (
    <div
      data-canvas-control="zoom"
      className={`${styles.zoom} pointer-events-auto absolute right-5 z-[var(--z-panel)] flex items-center gap-0.5 rounded-md px-1.5 py-1`}
      style={{
        bottom: `calc(${stacked ? zoomBottom : 20}px + env(safe-area-inset-bottom, 0px))`,
        background: "var(--gradient-paper)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      <IconButton
        label={t("workspace.zoom.out")}
        disabled={scale <= MIN_SCALE + 0.001}
        onClick={() => setScale(scale / ZOOM_STEP)}
      >
        −
      </IconButton>
      <button
        onClick={() => setScale(1)}
        title={t("workspace.zoom.fit")}
        aria-label={t("workspace.zoom.fit")}
        className="min-w-[3.2rem] cursor-pointer rounded px-1.5 py-0.5 text-center text-[11px] text-text-muted hover:bg-[color:var(--color-hover)]"
      >
        {Math.round(scale * 100)}%
      </button>
      <IconButton
        label={t("workspace.zoom.in")}
        disabled={scale >= MAX_SCALE - 0.001}
        onClick={() => setScale(scale * ZOOM_STEP)}
      >
        +
      </IconButton>
      <IconButton label={t("reviewCanvas.contentView")} onClick={() => overview(true)}>
        {t("reviewCanvas.contentShort")}
      </IconButton>
      <IconButton label={t("workspace.zoom.all")} onClick={() => overview()}>
        ⛶
      </IconButton>
      <div className="mx-1 h-4 w-px bg-border" />
      <IconButton label={t("workspace.zoom.reset")} onClick={resetViewport}>
        ▦
      </IconButton>
    </div>
  );
}

const CHIP_WIDTH = 64;
const CHIP_GAP = 12;

/** 독바의 화면 위치. 크기·style(가운데 정렬 left)·창 크기가 바뀌면 다시 잰다. */
function useDockRect() {
  const el = useDockSlot((s) => s.el);
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    const measure = () => setRect(el ? el.getBoundingClientRect() : null);
    measure();
    if (!el) return;
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    size?.observe(el);
    const style = new MutationObserver(measure);
    style.observe(el, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", measure);
    return () => {
      size?.disconnect();
      style.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [el]);
  return rect;
}

/** 독바 오른쪽 옆 같은 줄. 옆자리가 없으면 겹치지 않게 그 위에, 독바가 없으면 오른쪽 아래 같은 높이에 둔다. */
function chipPlace(dock: DOMRect | null): React.CSSProperties {
  const size = canvasControls.touchTarget;
  if (!dock) {
    return {
      right: 20,
      bottom: `calc(${layout.dock.bottomMargin + (layout.dock.height - size) / 2}px + env(safe-area-inset-bottom, 0px))`,
    };
  }
  const beside = dock.right + CHIP_GAP;
  if (beside + CHIP_WIDTH + CHIP_GAP <= window.innerWidth) {
    return { left: beside, top: dock.top + (dock.height - size) / 2 };
  }
  return {
    left: Math.min(dock.right - CHIP_WIDTH, window.innerWidth - CHIP_WIDTH - CHIP_GAP),
    top: dock.top - size - canvasControls.gap,
  };
}

/** 터치 화면의 배율 숫자. 누르면 위로 보기 메뉴가 열린다. */
function ZoomChip() {
  const t = useT();
  const scale = useWorkspace((s) => s.viewport.scale);
  const dock = useDockRect();
  const percent = `${Math.round(scale * 100)}%`;
  const label = `${t("workspace.zoom.menu")} ${percent}`;
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Radix 는 손가락이 바깥에 닿으면 click 을 기다린다 — 캔버스는 click 을 내지 않는다. 닿는 즉시 닫는다.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (chipRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);
  const items = [
    { label: t("workspace.zoom.all"), run: () => overviewCanvas() },
    { label: t("reviewCanvas.contentView"), run: () => overviewCanvas(true) },
    { label: t("workspace.zoom.fit"), run: () => useWorkspace.getState().setScale(1) },
    { label: t("workspace.zoom.reset"), run: () => useWorkspace.getState().resetViewport() },
  ];

  return (
    <div ref={chipRef} data-canvas-control="zoom" className="pointer-events-auto fixed z-[var(--z-panel)]" style={chipPlace(dock)}>
      <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label={label}
            className="flex h-[44px] w-[64px] cursor-pointer items-center justify-center whitespace-nowrap rounded-[22px] text-[13px] font-medium tabular-nums text-[#393536] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-blue"
            style={glassBar}
          >
            {percent}
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            ref={menuRef}
            side="top"
            align="center"
            // 메뉴는 숫자가 아니라 독바(카드 도구는 더 높다) 윗변에서 한 칸 띄운다.
            sideOffset={canvasControls.gap + (dock ? Math.max(0, (dock.height - canvasControls.touchTarget) / 2) : 0)}
            collisionPadding={12}
            aria-label={t("workspace.zoom.menu")}
            className="z-[var(--z-modal)] w-[200px] rounded-[10px] border border-border bg-white p-1 shadow-modal"
          >
            {items.map((item) => (
              <DropdownMenu.Item
                key={item.label}
                onSelect={item.run}
                className="flex min-h-11 cursor-pointer items-center rounded-md px-2.5 text-[15px] text-text outline-none data-[highlighted]:bg-[color:var(--color-hover)]"
              >
                {item.label}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

function IconButton({
  label,
  children,
  onClick,
  disabled,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="cursor-pointer rounded px-2 py-0.5 text-[13px] text-text-muted transition-colors hover:bg-[color:var(--color-hover)] disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  );
}
