"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "@/components/icons";
import { clientToWorld } from "./desktopMode";
import { useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { isSystemBoardNote } from "@/state/boardIds";
import { systemBoardName, useAccountName } from "@/state/systemBoardName";
import type { TrashEntry } from "@/state/db/schema";
import { plainText } from "@/state/memoSearch";
import { useT } from "@/i18n/Provider";

/** spec §7: 폭 320px, 높이는 뷰포트의 60%까지, 독 위로 뜨는 카드. */
const PANEL_WIDTH = 320;
const PANEL_MAX_HEIGHT_RATIO = 0.6;
/** 독(bottomMargin 20 + height 56) 위 여백 12px. */
const DOCK_CLEARANCE_PX = 88;
const SNIPPET_LEN = 40;
/** 이보다 많이 움직여야 끌기다. */
const DRAG_THRESHOLD_PX = 3;
/** 행마다 Intl 포맷터를 새로 만들지 않게 하나만 둔다. */
const DATE_FMT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "short",
});

/** 제목이 있으면 제목, 없으면 본문 첫 줄 40자. */
function entryLabel(entry: TrashEntry): string {
  const title = entry.note.title?.trim();
  if (title) return title;
  return plainText(entry.note.content).slice(0, SNIPPET_LEN);
}

function RestoreIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M9 14 4 9l5-5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 9h10a6 6 0 0 1 0 12h-3"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PurgeIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M6 6l12 12M18 6 6 18"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * FEAT-trash §6·§7: 독 옆 휴지통 패널.
 * Canvas 오버레이 레이어에 한 줄로 마운트된다(MemoSearchLayer와 동일 패턴).
 * 열릴 때와 복구·영구 삭제 뒤 listTrash를 다시 조회한다.
 */
export function TrashPanel() {
  const t = useT();
  const open = useWorkspace((s) => s.trashOpen);
  const setTrashOpen = useWorkspace((s) => s.setTrashOpen);
  const restoreFromTrash = useWorkspace((s) => s.restoreFromTrash);
  // FEAT-trash-drag: 패널이 열린 채로 드롭해도 목록이 맞게 — 삭제가 일어나면 이 값이
  // 바뀌고 아래 effect가 재조회한다.
  const trashCount = useWorkspace((s) => s.trashCount);
  const boards = useWorkspace((s) => s.boards);
  const accountName = useAccountName();
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<{ name: string; x: number; y: number } | null>(null);
  /** 진행 중인 끌기를 걷어내는 함수. */
  const stopDragRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDragRef.current?.(), [open]);
  // 본문 파싱은 목록이 바뀔 때만 — 렌더마다 1,000행을 다시 파싱하지 않게.
  // ponytail: 가상화 없음. 휴지통이 수천 건으로 늘면 useVirtualizedCards 패턴으로.
  const labels = useMemo(
    () => new Map(entries.map((e) => [e.id, entryLabel(e)])),
    [entries],
  );

  const reload = useCallback(async () => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    const list = await storage.listTrash();
    setEntries(list);
    setLoading(false);
    useWorkspace.setState({ trashCount: list.length });
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try { await reload(); }
    catch { setLoading(false); setError(t("reviewGuidance.trash.loadFailed")); }
  }, [reload, t]);

  useEffect(() => {
    // 패널이 열리는 외부 신호 → DB 재조회. effect 안 setState가 정당한 use case.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) void load();
  }, [open, load]);

  // FEAT-trash-drag: 열린 채 캔버스에서 드롭하면 trashCount만 바뀐다 — 목록과
  // 어긋날 때만 다시 읽는다. 패널 안 조작은 reload가 개수까지 맞춰 여기서 멈춘다.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open && trashCount !== entries.length) void load();
  }, [open, trashCount, entries.length, load]);

  // Esc·바깥 클릭으로 닫기(spec §7).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrashOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setTrashOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open, setTrashOpen]);

  if (!open) return null;

  const label = (id: string) => labels.get(id) || t("reviewGuidance.trash.untitled");
  const perform = async (action: () => Promise<void>, failure: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      try { await reload(); panelRef.current?.focus(); }
      catch { setError(t("reviewGuidance.trash.loadFailed")); }
    } catch { setError(failure); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const handleRestore = (id: string) => perform(
    () => restoreFromTrash(id), t("reviewGuidance.trash.restoreFailed", { name: label(id) }),
  );
  /** 창 밖 캔버스에 놓으면 그 자리에 되살린다. 그 밖의 곳·Esc는 아무 일도 없다. */
  const startDrag = (id: string, e: React.MouseEvent) => {
    if (e.button !== 0 || busyRef.current || (e.target as Element).closest("button")) return;
    e.preventDefault();
    stopDragRef.current?.();
    const from = { x: e.clientX, y: e.clientY };
    let dragging = false;
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", stop);
      stopDragRef.current = null;
      setPreview(null);
    };
    const onMove = (ev: MouseEvent) => {
      // 창 밖에서 버튼을 뗀 경우.
      if (ev.buttons === 0) return stop();
      dragging ||= Math.hypot(ev.clientX - from.x, ev.clientY - from.y) > DRAG_THRESHOLD_PX;
      if (dragging) setPreview({ name: label(id), x: ev.clientX, y: ev.clientY });
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      stop();
      const target = ev.target;
      if (!dragging || !(target instanceof Element) || panelRef.current?.contains(target)) return;
      const root = target.closest("[data-canvas-root]");
      if (!root || (target !== root && !target.closest("[data-canvas-world]"))) return;
      const at = clientToWorld(ev.clientX, ev.clientY, root.getBoundingClientRect(), useWorkspace.getState().viewport);
      void perform(() => restoreFromTrash(id, at), t("reviewGuidance.trash.restoreFailed", { name: label(id) }));
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      // 창의 Esc 닫기까지 가지 않게.
      ev.stopImmediatePropagation();
      stop();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", stop);
    stopDragRef.current = stop;
  };
  const handlePurge = async (id: string) => {
    if (busyRef.current || !window.confirm(t("reviewGuidance.trash.confirmPurge", { name: label(id) }))) return;
    await perform(() => useStorage.getState().purgeTrash([id]), t("reviewGuidance.trash.purgeFailed"));
  };
  const handleEmpty = async () => {
    if (busyRef.current || entries.length === 0) return;
    // Snapshot before confirmation: only these named targets may be purged.
    const targets = entries.map((e) => e.id);
    if (!window.confirm(t("reviewGuidance.trash.confirmEmpty", {
      count: targets.length, names: targets.map((id) => `• ${label(id)}`).join("\n"),
    }))) return;
    await perform(() => useStorage.getState().purgeTrash(targets), t("reviewGuidance.trash.purgeFailed"));
  };

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-label={t("workspace.trash.title")}
      className="absolute left-1/2 z-[var(--z-panel)] flex -translate-x-1/2 flex-col rounded-xl border border-border p-2"
      style={{
        bottom: DOCK_CLEARANCE_PX,
        width: PANEL_WIDTH,
        maxWidth: "calc(100vw - 16px)",
        maxHeight: `${Math.round(window.innerHeight * PANEL_MAX_HEIGHT_RATIO)}px`,
        background: "var(--gradient-paper)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      <div className="flex items-center justify-between px-1 pb-2">
        <span className="text-sm font-medium text-text">
          {t("workspace.trash.title")}
        </span>
        <button
          type="button"
          onClick={() => void handleEmpty()}
          disabled={busy || loading || entries.length === 0}
          className="cursor-pointer rounded-md px-2 py-0.5 text-xs text-text-muted transition-colors hover:bg-panel disabled:cursor-default disabled:opacity-40"
        >
          {t("workspace.trash.emptyAll")}
        </button>
        <button type="button" aria-label={t("reviewGuidance.trash.close")} title={t("reviewGuidance.trash.close")} onClick={() => setTrashOpen(false)} className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-text-soft hover:bg-panel hover:text-text"><CloseIcon size={14} aria-hidden="true" /></button>
      </div>

      <p className="px-2 pb-2 text-xs text-text-soft">{t("reviewGuidance.trash.restoreHint")}</p>
      {error && <div className="px-2 pb-2 text-xs">
        <p role="alert">{error}</p>
        <button type="button" disabled={busy || loading} onClick={() => void load()}>{t("reviewGuidance.trash.retry")}</button>
      </div>}
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={busy || loading}>
        {loading ? <p role="status">{t("reviewGuidance.trash.loading")}</p> : entries.length === 0 && !error ? (
          <div className="px-2 py-6 text-center text-sm text-text-soft">
            {t("workspace.trash.empty")}
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              data-trash-row
              onMouseDown={(e) => startDrag(entry.id, e)}
              className="flex cursor-grab select-none items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-panel"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-text">
                  {label(entry.id)}
                </div>
                <div className="truncate text-[11px] text-text-muted">
                  {isSystemBoardNote(entry.note)
                    ? systemBoardName(boards, t, accountName)
                    : (entry.boardName ??
                      t("workspace.trash.deletedBoard"))}{" "}
                  · {DATE_FMT.format(entry.deletedAt)}
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label={t("reviewGuidance.trash.restoreTarget", { name: label(entry.id) })}
                title={t("workspace.trash.restore")}
                onClick={() => void handleRestore(entry.id)}
                className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-text-muted transition-colors hover:bg-bg hover:text-text"
              >
                <RestoreIcon />
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label={t("reviewGuidance.trash.purgeTarget", { name: label(entry.id) })}
                title={t("workspace.trash.purge")}
                onClick={() => void handlePurge(entry.id)}
                className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-text-muted transition-colors hover:bg-bg hover:text-text"
              >
                <PurgeIcon />
              </button>
            </div>
          ))
        )}
      </div>
      {/* 창에 translate 가 걸려 있어 fixed 좌표가 어긋난다 — body 에 그린다. */}
      {preview && createPortal(
        <div
          data-testid="trash-drag-preview"
          className="pointer-events-none fixed z-[var(--z-panel)] max-w-48 truncate rounded-md border border-border bg-bg px-2 py-1 text-sm text-text shadow-card-lift"
          style={{ left: preview.x + 12, top: preview.y + 12 }}
        >
          {preview.name}
        </div>,
        document.body,
      )}
    </div>
  );
}
