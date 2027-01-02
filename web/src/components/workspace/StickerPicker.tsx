"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/i18n/Provider";
import { canCreateCards, useWorkspace } from "@/state/workspace";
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
import { useEscapeLayer } from "./keyOwner";
import { toolForCode } from "./dockTools";
import { useCompactControls } from "./useCompactControls";
import { canvasControls } from "@/design/canvasControls";

/** 클릭과 끌기를 가르는 거리(px). 도크와 같다. */
const DRAG_THRESHOLD = 4;
/** moss/240 — 시트 칸·탭의 누르는 자리(moss/180 터치 기준 44×44). */
export const STICKER_CELL_PX = canvasControls.touchTarget;
/** moss/240 — 시트를 이만큼 넘게 끌어내리면 닫는다(px). */
export const SHEET_DISMISS_PX = 80;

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
 *
 * moss/240 — 폰(compact)에서는 아래에서 올라오는 시트다. 탭하면 화면 가운데에 붙이고 시트를 닫는다.
 * 손잡이 줄을 끌어내리거나 바깥(어두운 막)을 탭하면 닫힌다. 칸과 탭은 44×44 이상이다.
 */
export function StickerPicker() {
  const open = useStickerPicker((s) => s.open);
  const compact = useCompactControls();
  return open ? <StickerPickerPanel compact={compact} /> : null;
}

function StickerPickerPanel({ compact }: { compact: boolean }) {
  const t = useT();
  const close = useStickerPicker((s) => s.close);
  const [group, setGroup] = useState<StickerGroupId>("moss");
  // 열 때마다 기기의 최근 목록을 읽는다(창은 열릴 때 새로 마운트된다).
  const [recent, setRecent] = useState<string[]>(() => loadRecentStickers());
  const [ghost, setGhost] = useState<{ content: string; x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /** 시트를 끌어내린 거리(px). 끌지 않으면 0. */
  const [pull, setPull] = useState(0);

  useEscapeLayer(true, rootRef, close);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (rootRef.current?.contains(target)) return;
      // 도크 스티커 버튼은 스스로 여닫는다.
      if (target?.closest("[data-dock-id='sticker']")) return;
      // 폰 시트의 막은 탭(click)으로 닫는다 — 누르는 순간 닫으면 손을 뗄 때 벽이 탭을 받는다.
      if (target?.closest("[data-sticker-backdrop]")) return;
      close();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [close]);

  const place = (content: string, at: { x: number; y: number } | null) => {
    if (!canCreateCards()) return;
    const ws = useWorkspace.getState();
    if (at) ws.addStickerAt(at.x, at.y, content);
    else ws.addStickerAtViewportCenter(content);
    setRecent(rememberSticker(content));
    // 폰은 시트가 벽을 가린다 — 붙이면 닫아 붙은 자리를 보인다.
    if (compact) close();
  };

  /** 손잡이 줄을 끌어내린다. SHEET_DISMISS_PX 를 넘기고 놓으면 닫고, 아니면 제자리로 돌아간다. */
  const onGrabPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sy = e.clientY;
    let dy = 0;
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - sy);
      setPull(dy);
    };
    const done = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      if (ev.type === "pointerup" && dy > SHEET_DISMISS_PX) close();
      else setPull(0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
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
      if (compact) return;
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
      // 폰 시트는 탭으로만 붙인다(밀면 칸을 넘긴다).
      if (compact) return;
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
      className={`flex shrink-0 items-center justify-center rounded-lg outline-none transition-transform focus-visible:outline-2 focus-visible:outline-accent-blue ${compact ? "active:scale-95 active:bg-[color:var(--color-hover)]" : "cursor-grab hover:scale-110 hover:bg-[color:var(--color-hover)]"}`}
      // 폰 시트는 칸 줄을 손가락으로 넘긴다 — 끌어 놓기 대신 스크롤을 둔다.
      style={{ width: STICKER_CELL_PX, height: STICKER_CELL_PX, touchAction: compact ? "pan-x pan-y" : "none" }}
    >
      <StickerGlyph content={content} size={size} />
    </button>
  );

  const scale = useWorkspace.getState().viewport.scale;
  const ghostSize = STICKER_DEFAULT_SIZE * (Number.isFinite(scale) && scale > 0 ? scale : 1);

  const tabs = (
    <div role="tablist" className={compact ? "mb-2 flex gap-1 overflow-x-auto" : "mb-2 flex gap-1"}>
      {STICKER_GROUP_IDS.map((g) => (
        <button
          key={g}
          type="button"
          role="tab"
          aria-selected={group === g}
          data-sticker-group={g}
          onClick={() => setGroup(g)}
          className={`shrink-0 rounded-full ${compact ? "px-3.5 text-[14px]" : "px-2.5 py-1 text-[12px]"} ${group === g ? "bg-text text-bg" : "bg-panel text-text-soft hover:text-text"}`}
          style={compact ? { minWidth: STICKER_CELL_PX, minHeight: STICKER_CELL_PX } : undefined}
        >
          {t(`workspace.sticker.groups.${g}`)}
        </button>
      ))}
    </div>
  );
  const recentRow = recent.length > 0 && (
    <div data-sticker-recent className="mb-2 flex items-center gap-0.5 overflow-x-auto">
      <span className="mr-1 shrink-0 text-[11px] text-text-muted">{t("workspace.sticker.recent")}</span>
      {recent.map((c) => item(c, 26))}
    </div>
  );

  if (compact) {
    return (
      <>
        {/* 바깥을 탭하면 닫힌다. 막이 탭을 받아 벽의 카드가 눌리지 않는다. */}
        <div
          aria-hidden
          data-sticker-backdrop
          className="fixed inset-0 z-[var(--z-overlay)] bg-black/20"
          style={{ touchAction: "none" }}
          onClick={close}
        />
        <div
          ref={rootRef}
          role="dialog"
          aria-label={t("workspace.sticker.picker")}
          data-sticker-picker
          data-sticker-sheet
          className="fixed inset-x-0 bottom-0 z-[var(--z-modal)] rounded-t-2xl border-t border-border bg-bg px-4 shadow-card-lift"
          style={{
            paddingBottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
            transform: pull ? `translateY(${pull}px)` : undefined,
            transition: pull ? "none" : "transform 160ms ease-out",
          }}
        >
          {/* 손잡이 줄 — 끌어내리면 닫힌다. */}
          <div
            data-sticker-sheet-grab
            onPointerDown={onGrabPointerDown}
            className="flex cursor-grab items-center justify-between"
            style={{ height: STICKER_CELL_PX, touchAction: "none" }}
          >
            <span className="text-[13px] font-medium text-text-muted">{t("workspace.tool.sticker")}</span>
            <span aria-hidden className="absolute left-1/2 top-2 h-1 w-10 -translate-x-1/2 rounded-full bg-black/20" />
          </div>
          {recentRow}
          {tabs}
          <div
            role="tabpanel"
            className="grid max-h-[40vh] justify-items-center gap-0.5 overflow-y-auto overscroll-contain"
            style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${STICKER_CELL_PX}px, 1fr))` }}
          >
            {STICKER_GROUPS[group].map(([ch]) => item(ch))}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div
        ref={rootRef}
        role="dialog"
        aria-label={t("workspace.sticker.picker")}
        data-sticker-picker
        // 포커스가 창 안이면 캔버스가 글자 키를 받지 않는다 — S로 닫기는 창이 직접 받는다.
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
          if (toolForCode(e.code) !== "sticker") return;
          e.preventDefault();
          close();
        }}
        className="fixed left-1/2 z-[var(--z-panel)] w-[340px] -translate-x-1/2 rounded-2xl border border-border bg-bg/95 p-3 shadow-card-lift backdrop-blur"
        style={{ bottom: "calc(96px + env(safe-area-inset-bottom, 0px))" }}
      >
        <div className="mb-1 text-[12px] font-medium text-text-muted">{t("workspace.tool.sticker")}</div>
        {recentRow}
        {tabs}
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
