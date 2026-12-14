"use client";

import * as ContextMenu from "@radix-ui/react-context-menu";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { systemBoardName, useAccountName } from "@/state/systemBoardName";
import { useCanvasTabs } from "@/state/canvasTabs";
import { useExportStore } from "@/state/exportStore";
import type { Board } from "@/state/db/schema";
import { BoardPicker } from "./BoardPicker";
import { CanvasGlyph } from "@/components/finder/glyphs";
import { isCommitEnter, useImeSafeBlur } from "./ime";

/**
 * finder-folders N7 — 헤더의 캔버스 탭 줄. 예전 `BoardPicker` 드롭다운 자리를 대신한다.
 * - 탭에는 캔버스만 열린다. 지금 연 캔버스(주소의 보드)는 늘 탭으로 있다.
 * - 열린 탭·순서·마지막 탭은 이 기기에 기억한다(`useCanvasTabs`).
 * - 탭을 다 닫으면 기본 캔버스를 연다. 기본 캔버스 하나만 남으면 닫기 버튼을 숨긴다.
 * - 탭 더블클릭 = 이름 편집, 우클릭 = 이름 변경·내보내기·삭제.
 * - 끝의 "+"는 예전 보드 목록(다른 캔버스 열기·새 캔버스·내보내기/가져오기)이다.
 *   Finder 창(N6)이 생기면 캔버스는 거기서 연다.
 */
export function CanvasTabs({
  activeBoardId,
  touch = false,
}: {
  /** finder-folders N10: 좁은 화면 — 손가락 크기 탭, 가로로 밀어 넘긴다. 지금 탭이 보이게 굴린다. */
  touch?: boolean;
  /**
   * 주소(`/b/[id]`)의 캔버스. URL이 보드 전환의 원본이고 스토어 `currentBoardId`는
   * 접근 확인·문서 열기 뒤에 늦게 따라온다. 늦은 값으로 탭을 고르면 방금 닫은 탭이
   * 되살아나므로 주소 값을 먼저 쓴다. 없으면(라우터 없는 테스트) 스토어 값을 쓴다.
   */
  activeBoardId?: string;
} = {}) {
  const t = useT();
  const boards = useWorkspace((s) => s.boards);
  const storeBoardId = useWorkspace((s) => s.currentBoardId);
  const currentBoardId = activeBoardId ?? storeBoardId;
  const bootstrapComplete = useWorkspace((s) => s.bootstrapComplete);
  const navigateToBoard = useWorkspace((s) => s.navigateToBoard);
  const renameBoard = useWorkspace((s) => s.renameBoard);
  const requestRenameBoard = useWorkspace((s) => s.requestRenameBoard);
  const openDeleteDialog = useWorkspace((s) => s.openDeleteDialog);
  const pendingRenameBoardId = useWorkspace((s) => s.pendingRenameBoardId);
  const clearRenameRequest = useWorkspace((s) => s.clearRenameRequest);
  const openExportModal = useExportStore((s) => s.openExportModal);
  const accountName = useAccountName();
  const tabIds = useCanvasTabs((s) => s.ids);
  const openTab = useCanvasTabs((s) => s.open);
  const closeTab = useCanvasTabs((s) => s.close);
  // finder-folders N8: 카드를 끌어 탭 위에 떨구면 그 캔버스로 옮긴다 — 끄는 중 강조.
  const canvasDropId = useWorkspace((s) => s.dropTargetCanvasId);

  // 지금 연 캔버스는 늘 탭으로 있다 — Finder·검색·주소 어디서 열었든.
  useEffect(() => {
    if (!bootstrapComplete) return;
    openTab(currentBoardId);
  }, [bootstrapComplete, currentBoardId, openTab]);

  const byId = new Map(boards.map((b) => [b.id, b]));
  // 지워졌거나 아직 안 받은 캔버스의 탭은 그리지 않는다(저장값은 남겨 둔다 — 공유 보드는 늦게 온다).
  const visible = tabIds
    .map((id) => byId.get(id))
    .filter((b): b is Board => b !== undefined);
  if (!visible.some((b) => b.id === currentBoardId)) {
    const cur = byId.get(currentBoardId);
    if (cur) visible.push(cur);
  }

  const labelFor = (board: Board): string =>
    board.id === SYSTEM_BOARD_ID
      ? systemBoardName(boards, t, accountName)
      : board.name.trim() === ""
        ? t("workspace.boardPicker.unnamed")
        : board.name;

  const onlyDefault = visible.length === 1 && visible[0].id === SYSTEM_BOARD_ID;

  // 좁은 화면: 지금 탭이 밀려 안 보이면 보이게 굴린다(Finder 에서 연 캔버스가 줄 끝에 붙는다).
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!touch) return;
    const el = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-canvas-tab-id]") ?? []).find(
      (x) => x.dataset.canvasTabId === currentBoardId,
    );
    (el?.closest<HTMLElement>("[data-canvas-tab-wrap]") ?? el)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [touch, currentBoardId, tabIds.length]);

  const close = (id: string) => {
    const next = closeTab(id, (x) => byId.has(x));
    if (next !== currentBoardId) void navigateToBoard(next);
  };

  // 탭 이름 편집
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

  const startEdit = (board: Board) => {
    setDraft(board.name);
    setEditingId(board.id);
  };

  // 우클릭 "이름 변경" → store가 그 캔버스로 간 뒤 신호를 준다.
  useEffect(() => {
    if (!pendingRenameBoardId || pendingRenameBoardId !== currentBoardId) return;
    const board = boards.find((b) => b.id === pendingRenameBoardId);
    if (!board) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft(board.name);
    setEditingId(board.id);
    clearRenameRequest();
  }, [pendingRenameBoardId, currentBoardId, boards, clearRenameRequest]);

  const commitEdit = async () => {
    const id = editingId;
    if (!id) return;
    setEditingId(null);
    const board = boards.find((b) => b.id === id);
    if (board && draft !== board.name) await renameBoard(id, draft);
  };
  const onRenameBlur = useImeSafeBlur<HTMLInputElement>(() => {
    void commitEdit();
  });

  return (
    <div
      data-canvas-tabs-panel={touch ? undefined : "true"}
      className={touch ? "flex min-w-0 items-center gap-1" : "flex h-10 min-w-0 items-center gap-0.5 rounded-[14px] px-1"}
      style={touch ? undefined : {
        // 아래 독과 같은 반투명 유리.
        background: "linear-gradient(rgba(255,255,255,0.86), rgba(255,255,255,0.7))",
        backdropFilter: "blur(24px) saturate(180%)",
        WebkitBackdropFilter: "blur(24px) saturate(180%)",
        boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,0.8), inset 0 1px 0 rgba(255,255,255,0.9), 0 0 0 0.5px rgba(0,0,0,0.12), 0 8px 24px rgba(20,30,60,0.12)",
      }}
    >
      <div
        ref={listRef}
        role="tablist"
        aria-label={t("workspace.canvasTabs.label")}
        className={`flex min-w-0 items-center overflow-x-auto [scrollbar-width:none] ${touch ? "gap-1" : "gap-0.5"}`}
      >
        {visible.map((board) => {
          const active = board.id === currentBoardId;
          const label = labelFor(board);
          return (
            <ContextMenu.Root key={board.id}>
              <ContextMenu.Trigger asChild>
                <div
                  data-canvas-tab-wrap
                  data-canvas-drop-board-id={board.id}
                  data-canvas-drop={canvasDropId === board.id ? "true" : undefined}
                  className={[
                    touch ? "group flex h-11 max-w-44 shrink-0 bg-bg/90" : "group flex h-7 max-w-48 shrink-0",
                    "items-center rounded-md border text-sm transition-colors",
                    "data-[canvas-drop=true]:border-accent-lime data-[canvas-drop=true]:bg-accent-lime/30 data-[canvas-drop=true]:ring-2 data-[canvas-drop=true]:ring-accent-lime/60",
                    !touch
                      ? active
                        ? "border-transparent bg-white font-semibold text-text shadow-[0_0_0_0.5px_rgba(0,0,0,0.1),0_1px_3px_rgba(20,30,60,0.12)]"
                        : "border-transparent text-text-muted hover:bg-black/[0.04] hover:text-text"
                      : active
                        ? "border-border bg-bg font-semibold text-text shadow-card"
                        : "border-transparent text-text-muted hover:bg-panel hover:text-text",
                  ].join(" ")}
                >
                  {editingId === board.id ? (
                    <input
                      ref={inputRef}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onBlur={onRenameBlur}
                      onKeyDown={(e) => {
                        if (isCommitEnter(e)) {
                          e.preventDefault();
                          void commitEdit();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingId(null);
                        }
                      }}
                      aria-label={t("workspace.boardPicker.renameInput")}
                      className="mx-1 w-32 rounded border border-border bg-bg px-1.5 py-0.5 text-sm text-text outline-none focus:border-accent-lime"
                    />
                  ) : (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-canvas-tab-id={board.id}
                      data-canvas-tab-name={label}
                      onClick={() => void navigateToBoard(board.id)}
                      onDoubleClick={() => startEdit(board)}
                      title={label}
                      className="flex min-w-0 cursor-pointer items-center gap-1.5 py-1 pl-2.5 pr-1.5"
                    >
                      <CanvasGlyph small system={board.id === SYSTEM_BOARD_ID || board.isSystem} />
                      <span className="truncate">{label}</span>
                    </button>
                  )}
                  {!onlyDefault && editingId !== board.id ? (
                    <button
                      type="button"
                      aria-label={t("workspace.canvasTabs.close", { name: label })}
                      data-tab-close={active ? "shown" : "hidden"}
                      onClick={(e) => {
                        e.stopPropagation();
                        close(board.id);
                      }}
                      className={[
                        "flex h-5 shrink-0 cursor-pointer items-center justify-center rounded text-xs text-text-soft transition-colors hover:bg-panel hover:text-text",
                        // 고르지 않은 탭의 ✕는 자리를 차지하지 않다가 올리거나 포커스하면 펼친다.
                        active
                          ? "mr-1 w-5"
                          : "mr-0 w-0 overflow-hidden group-hover:mr-1 group-hover:w-5 focus-visible:mr-1 focus-visible:w-5",
                      ].join(" ")}
                    >
                      ✕
                    </button>
                  ) : null}
                </div>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content className="z-[var(--z-panel)] min-w-40 rounded-lg border border-border bg-bg p-1 shadow-card-lift">
                  <ContextMenu.Item
                    className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                    onSelect={() => void requestRenameBoard(board.id)}
                  >
                    {t("workspace.boardPicker.rename")}
                  </ContextMenu.Item>
                  {board.id !== SYSTEM_BOARD_ID ? (
                    <>
                      <ContextMenu.Item
                        className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text outline-none transition-colors data-[highlighted]:bg-panel"
                        onSelect={() => openExportModal({ scope: "board", boardId: board.id })}
                      >
                        {t("export.menu.boardExport")}
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-red-600 outline-none transition-colors data-[highlighted]:bg-panel"
                        onSelect={() => openDeleteDialog(board.id)}
                      >
                        {t("workspace.boardPicker.delete")}
                      </ContextMenu.Item>
                    </>
                  ) : null}
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          );
        })}
      </div>
      <BoardPicker variant="add" />
    </div>
  );
}
