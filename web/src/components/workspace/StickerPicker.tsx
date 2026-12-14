"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import {
  STICKER_DEFAULT_SIZE,
  STICKER_GROUPS,
  STICKER_GROUP_IDS,
  loadRecentStickers,
  rememberSticker,
  stickerSrc,
  type StickerGroupId,
} from "@/state/sticker";
import { useStickerPicker } from "./stickerPickerStore";
import { isCommitEnter } from "./ime";

/** 클릭과 끌기를 가르는 거리(px). 도크와 같다. */
const DRAG_THRESHOLD = 4;

/** 화면 좌표 → 캔버스 월드 좌표. 캔버스 밖이면 null. */
function worldAt(clientX: number, clientY: number): { x: number; y: number } | null {
  const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
  const canvasEl = el?.closest<HTMLElement>("[data-canvas-root='true']");
  if (!canvasEl) return null;
  const rect = canvasEl.getBoundingClientRect();
  const v = useWorkspace.getState().viewport;
  return { x: (clientX - rect.left - v.x) / v.scale, y: (clientY - rect.top - v.y) / v.scale };
}

function StickerGlyph({ content, size }: { content: string; size: number }) {
  const src = stickerSrc(content);
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- 정적 SVG
    <img src={src} alt={content} width={size} height={size} draggable={false} className="pointer-events-none select-none" />
  ) : (
    <span className="pointer-events-none select-none" style={{ fontSize: size * 0.85, lineHeight: 1 }}>{content}</span>
  );
}

/**
 * spec 210 — 스티커 고르기 창. 도크 위에 뜬다.
 * 최근 줄(기기에 16개) · 묶음 탭(첫 탭 moss 전용, spec 230) · 스티커 칸. 클릭하면 화면 가운데, 끌어 놓으면 놓은 자리에 붙는다.
 * 붙인 뒤에도 창은 열려 있어 여러 장을 잇달아 붙일 수 있다. Esc·바깥 클릭·도크 버튼·S로 닫는다.
 */
export function StickerPicker() {
  const open = useStickerPicker((s) => s.open);
  return open ? <StickerPickerPanel /> : null;
}

function StickerPickerPanel() {
  const t = useT();
  const close = useStickerPicker((s) => s.close);
  const [group, setGroup] = useState<StickerGroupId>("moss");
  // 열 때마다 기기의 최근 목록을 읽는다(창은 열릴 때 새로 마운트된다).
  const [recent, setRecent] = useState<string[]>(() => loadRecentStickers());
  const [ghost, setGhost] = useState<{ content: string; x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (rootRef.current?.contains(target)) return;
      // 도크 스티커 버튼은 스스로 여닫는다.
      if (target?.closest("[data-dock-id='sticker']")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [close]);

  const place = (content: string, at: { x: number; y: number } | null) => {
    const ws = useWorkspace.getState();
    if (at) ws.addStickerAt(at.x, at.y, content);
    else ws.addStickerAtViewportCenter(content);
    setRecent(rememberSticker(content));
  };

  const onItemPointerDown = (content: string) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) <= DRAG_THRESHOLD) return;
      dragging = true;
      setGhost({ content, x: ev.clientX, y: ev.clientY });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setGhost(null);
      if (!dragging) {
        place(content, null);
        return;
      }
      // 미리보기가 elementFromPoint를 가리지 않게 먼저 내리고 잰다(pointer-events: none이기도 하다).
      const at = worldAt(ev.clientX, ev.clientY);
      if (at) place(content, at);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setGhost(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  const item = (content: string, size = 32) => (
    <button
      key={content}
      type="button"
      data-sticker-item={content}
      aria-label={content}
      onPointerDown={onItemPointerDown(content)}
      onKeyDown={(e) => {
        if (isCommitEnter(e) || e.key === " ") {
          e.preventDefault();
          place(content, null);
        }
      }}
      className="flex h-11 w-11 cursor-grab items-center justify-center rounded-lg outline-none transition-transform hover:scale-110 hover:bg-[color:var(--color-hover)] focus-visible:outline-2 focus-visible:outline-accent-blue"
      style={{ touchAction: "none" }}
    >
      <StickerGlyph content={content} size={size} />
    </button>
  );

  const scale = useWorkspace.getState().viewport.scale;
  const ghostSize = STICKER_DEFAULT_SIZE * (Number.isFinite(scale) && scale > 0 ? scale : 1);

  return (
    <>
      <div
        ref={rootRef}
        role="dialog"
        aria-label={t("workspace.sticker.picker")}
        data-sticker-picker
        className="fixed left-1/2 z-[var(--z-panel)] w-[340px] -translate-x-1/2 rounded-2xl border border-border bg-bg/95 p-3 shadow-card-lift backdrop-blur"
        style={{ bottom: "calc(96px + env(safe-area-inset-bottom, 0px))" }}
      >
        <div className="mb-1 text-[12px] font-medium text-text-muted">{t("workspace.tool.sticker")}</div>
        {recent.length > 0 && (
          <div data-sticker-recent className="mb-2 flex items-center gap-0.5 overflow-x-auto">
            <span className="mr-1 shrink-0 text-[11px] text-text-muted">{t("workspace.sticker.recent")}</span>
            {recent.map((c) => item(c, 26))}
          </div>
        )}
        <div role="tablist" className="mb-2 flex gap-1">
          {STICKER_GROUP_IDS.map((g) => (
            <button
              key={g}
              type="button"
              role="tab"
              aria-selected={group === g}
              data-sticker-group={g}
              onClick={() => setGroup(g)}
              className={`rounded-full px-2.5 py-1 text-[12px] ${group === g ? "bg-text text-bg" : "bg-panel text-text-soft hover:text-text"}`}
            >
              {t(`workspace.sticker.groups.${g}`)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="grid max-h-[220px] grid-cols-7 gap-0.5 overflow-y-auto">
          {STICKER_GROUPS[group].map(([ch]) => item(ch))}
        </div>
      </div>
      {ghost && typeof document !== "undefined" && createPortal(
        <div
          aria-hidden
          data-sticker-ghost
          className="pointer-events-none fixed z-[var(--z-panel)] opacity-80"
          style={{ left: ghost.x - ghostSize / 2, top: ghost.y - ghostSize / 2, width: ghostSize, height: ghostSize }}
        >
          <StickerGlyph content={ghost.content} size={ghostSize} />
        </div>,
        document.body,
      )}
    </>
  );
}
