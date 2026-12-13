"use client";

import { useEffect, useRef, useState } from "react";
import { motion, type MotionValue } from "motion/react";
import { useWorkspace } from "@/state/workspace";
import { useT } from "@/i18n/Provider";
import { MarkerPanel } from "./MarkerPanel";

/**
 * 독의 마카 버튼 하나. 색·굵기·천은 이 버튼을 눌러 연 메뉴에만 있다.
 * 메뉴 밖을 누르면 메뉴만 닫히고, 집어 든 도구는 그대로다.
 */
export function MarkerTray({ size, showLabel = false }: { size?: MotionValue<number>; showLabel?: boolean } = {}) {
  const t = useT();
  const heldTool = useWorkspace((s) => s.heldTool);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const held = heldTool?.kind === "marker" || heldTool?.kind === "cloth";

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
        aria-expanded={open}
        data-marker-tray="true"
        onClick={() => setOpen((v) => !v)}
        className="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus,#4f7cf3)]"
        // 독이 주는 확대 크기. 독 밖(테스트)에서는 40px 그대로다.
        style={size ? { width: size, height: size } : undefined}
      >
        <img src="/icons/dock/mac/marker.svg" alt="" width={40} height={40} draggable={false} className="h-full w-full select-none object-contain" />
        {showLabel && !open && (
          <span data-dock-label="true" className="pointer-events-none absolute -top-6 whitespace-nowrap rounded bg-bg/95 px-1.5 py-1 text-[11px] leading-none text-text">
            {t("workspace.marker.panel.title")}
          </span>
        )}
      </motion.button>
      {open && <MarkerPanel />}
    </div>
  );
}

