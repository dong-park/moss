"use client";

import { useEffect, useRef, useState } from "react";
import { motion, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { layout } from "@/design/tokens";
import { useWorkspace } from "@/state/workspace";
import { useT } from "@/i18n/Provider";
import { MarkerPanel } from "./MarkerPanel";
import { useTouchControls } from "./useTouchControls";

/**
 * 독의 마카 버튼 하나.
 * 마우스: 누르면 마지막 색 마카를 들고, 든 채 누르면 내려놓는다. 색·굵기·천은 캤버스 오른쪽 클릭 팔레트에 있다.
 * 터치: 오른쪽 클릭이 없으니 누르면 메뉴가 열린다. 메뉴 밖을 누르면 메뉴만 닫히고, 집어 든 도구는 그대로다.
 */
export function MarkerTray({ size, showLabel = false }: { size?: MotionValue<number>; showLabel?: boolean } = {}) {
  const t = useT();
  const heldTool = useWorkspace((s) => s.heldTool);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const held = heldTool?.kind === "marker" || heldTool?.kind === "cloth";
  const touch = useTouchControls();
  // 독 밖(테스트)에서는 size가 없다 — 훅 순서를 지키려고 고정값을 대신 넣는다.
  const restSize = useMotionValue<number>(layout.dock.iconBase);
  const scaleValue = useTransform(size ?? restSize, (v) => v / layout.dock.iconHover);
  const scale = size ? scaleValue : null;
  const onClick = () => {
    if (touch) {
      setOpen((v) => !v);
      return;
    }
    const ws = useWorkspace.getState();
    if (ws.heldTool) ws.releaseTool();
    else ws.holdMarker(ws.lastMarkerColor);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex h-full items-center">
      <motion.button
        type="button"
        data-dock-id="marker"
        aria-label={t("workspace.marker.panel.title")}
        aria-pressed={held}
        aria-expanded={touch ? open : undefined}
        data-marker-tray="true"
        onClick={onClick}
        className="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus,#2f6be0)]"
        // 독이 주는 확대 크기. 독 밖(테스트)에서는 40px 그대로다.
        style={size ? { width: size, height: size } : undefined}
      >
        {scale ? (
          <motion.img
            src="/icons/dock/mac/marker.svg"
            alt=""
            width={layout.dock.iconHover}
            height={layout.dock.iconHover}
            draggable={false}
            className="pointer-events-none absolute left-1/2 top-1/2 max-w-none select-none object-contain"
            style={{
              width: layout.dock.iconHover,
              height: layout.dock.iconHover,
              marginLeft: -layout.dock.iconHover / 2,
              marginTop: -layout.dock.iconHover / 2,
              scale,
              willChange: "transform",
            }}
          />
        ) : (
          <img src="/icons/dock/mac/marker.svg" alt="" width={40} height={40} draggable={false} className="h-full w-full select-none object-contain" />
        )}
        {showLabel && !open && (
          <span data-dock-label="true" className="pointer-events-none absolute -top-6 whitespace-nowrap rounded bg-bg/95 px-1.5 py-1 text-[11px] leading-none text-text">
            {t("workspace.marker.panel.title")}
          </span>
        )}
      </motion.button>
      {touch && open && <MarkerPanel />}
    </div>
  );
}

