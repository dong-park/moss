"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "@/i18n/Provider";
import { useAuth } from "@/state/auth";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { sharedFolderOf } from "@/state/folders";
import { absoluteInviteUrl, buildInvitePath } from "@/state/share";
import { useShare } from "@/state/share/store";
import { systemBoardName } from "@/state/systemBoardName";
import { useWorkspace } from "@/state/workspace";
import {
  canDropOn,
  childrenOf,
  folderPath,
  isReceivedBoard,
  isReceivedFolder,
  itemCount,
  receivedTops,
  type FinderBoard,
  type FinderData,
  type FinderFolder,
  type FinderItem,
} from "./finderModel";
import { useFinder } from "./finderStore";
import { isCommitEnter } from "@/components/workspace/ime";
import { useCompactControls } from "@/components/workspace/useCompactControls";
import { MobileFinder } from "./MobileFinder";

/**
 * finder-folders N6: 캔버스 위에 뜨는 Finder 창(설계 `spec/finder-folders.md` 「Finder 창」).
 *
 * - 왼쪽 사이드바: 위 「공유받은 폴더」(공유한 사람 이름), 아래 「위치」 root 트리.
 * - 오른쪽: 고른 폴더의 폴더와 캔버스 아이콘 보기.
 * - 새 폴더·새 캔버스·이름 바꾸기·삭제·끌어 옮기기·폴더 공유.
 * - 캔버스 더블클릭은 그 캔버스를 연다(N7 탭 줄이 들어오면 탭을 연다).
 * - 끌어 놓기는 HTML5 drag 이벤트다 — 캔버스의 OS 파일 드롭("Files")과 섞이지 않게 자기 형식만 받는다.
 */

const DRAG_TYPE = "application/x-moss-finder-item";
const WINDOW_W = 760;
const WINDOW_H = 460;

/** 창 왼쪽 위를 화면 안에 묶는다 — 제목 막대가 화면 밖으로 사라지지 않게. */
function clampPosition(x: number, y: number): { x: number; y: number } {
  if (typeof window === "undefined") return { x, y };
  const maxX = Math.max(0, window.innerWidth - 120);
  const maxY = Math.max(0, window.innerHeight - 40);
  return { x: Math.min(Math.max(x, 120 - WINDOW_W), maxX), y: Math.min(Math.max(y, 0), maxY) };
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const sameItem = (a: FinderItem | null, b: FinderItem | null) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id;

export function FinderWindow() {
  const open = useFinder((s) => s.open);
  // finder-folders N10: 좁은 화면은 화면 전체를 덮는 목록(iOS 파일 앱)으로 연다.
  const compact = useCompactControls();
  // N11: openFinderAt 마다 새로 연다 — 이미 열려 있어도 고른 폴더에서 다시 시작한다.
  const openSeq = useFinder((s) => s.openSeq);
  if (!open) return null;
  return compact ? <MobileFinder key={openSeq} /> : <FinderWindowBody key={openSeq} />;
}

function FinderWindowBody() {
  const t = useT();
  const closeFinder = useFinder((s) => s.closeFinder);
  const position = useFinder((s) => s.position);
  const setPosition = useFinder((s) => s.setPosition);
  const folders = useWorkspace((s) => s.folders);
  const storeBoards = useWorkspace((s) => s.boards);
  const byBoard = useShare((s) => s.byBoard);

  // 기본 캔버스 행이 아직 없을 수 있다(첫 실행) — root 에는 늘 보인다.
  const boards = useMemo<FinderBoard[]>(() => {
    if (storeBoards.some((b) => b.id === SYSTEM_BOARD_ID)) return storeBoards;
    return [{ id: SYSTEM_BOARD_ID, name: "", isSystem: true, folderId: null }, ...storeBoards];
  }, [storeBoards]);
  const data = useMemo<FinderData>(
    () => ({ folders, boards, isOwnBoard: (id) => byBoard[id]?.role === "owner" }),
    [folders, boards, byBoard],
  );

  /** 고른 폴더. null 이면 root. 지워졌으면(다른 멤버 정리·삭제) root 로 본다. */
  // N11: 폴더 초대를 받고 열면 그 폴더에서 시작한다(openFinderAt). 받아 오기 전이면 root 로 보이다가 생기면 그 폴더다.
  const [pickedLocation, setLocation] = useState<string | null>(() => useFinder.getState().startFolder);
  useEffect(() => {
    if (useFinder.getState().startFolder !== null) useFinder.setState({ startFolder: null });
  }, []);
  const location = pickedLocation !== null && folders.some((f) => f.id === pickedLocation) ? pickedLocation : null;
  const [back, setBack] = useState<(string | null)[]>([]);
  const [forward, setForward] = useState<(string | null)[]>([]);
  const [selected, setSelected] = useState<FinderItem | null>(null);
  const [renaming, setRenaming] = useState<FinderItem | null>(null);
  /** 트리에서 손으로 펼친 것과 접은 것. 지금 폴더까지의 줄은 접지 않았으면 펼쳐 보인다. */
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [dragItem, setDragItem] = useState<FinderItem | null>(null);
  /** 끌어 놓을 곳 강조 — "root" 거나 폴더 id. */
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [deleteFolderId, setDeleteFolderId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const pathIds = useMemo(() => new Set(folderPath(data, location).map((f) => f.id)), [data, location]);
  const isExpanded = (id: string) => opened.has(id) || (pathIds.has(id) && !collapsed.has(id));

  const go = useCallback(
    (folderId: string | null) => {
      if (folderId === location) return;
      setBack((b) => [...b, location]);
      setForward([]);
      setLocation(folderId);
      setSelected(null);
      setRenaming(null);
    },
    [location],
  );

  const boardLabel = useCallback(
    (b: FinderBoard) => {
      if (b.id === SYSTEM_BOARD_ID || b.isSystem) return systemBoardName(boards, t);
      return b.name.trim() === "" ? t("workspace.boardPicker.unnamed") : b.name;
    },
    [boards, t],
  );

  const fail = useCallback(
    (kind: "move" | "action", err: unknown) =>
      setNotice(
        kind === "move"
          ? t("finder.moveFailed", { reason: messageOf(err) })
          : t("finder.actionFailed", { reason: messageOf(err) }),
      ),
    [t],
  );

  /* ─ 끌어 옮기기 ─ */
  const moveItem = useCallback(
    async (item: FinderItem, target: string | null) => {
      if (!canDropOn(data, item, target)) return;
      const ws = useWorkspace.getState();
      try {
        if (item.kind === "folder") await ws.moveFolder(item.id, target);
        else await ws.moveBoardToFolder(item.id, target);
        setNotice(null);
      } catch (err) {
        fail("move", err);
      }
    },
    [data, fail],
  );

  const dragProps = (item: FinderItem) => ({
    draggable: renaming === null,
    onDragStart: (e: React.DragEvent) => {
      e.stopPropagation();
      e.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(item));
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      setDragItem(item);
    },
    onDragEnd: () => {
      setDragItem(null);
      setDropTarget(null);
    },
  });

  /** target(null=root) 에 놓을 수 있는 곳의 drag 이벤트. 놓을 수 없으면 drop 을 받지 않는다. */
  const dropProps = (target: string | null) => {
    const key = target ?? "root";
    return {
      "data-drop-target": dragItem && dropTarget === key ? "true" : undefined,
      onDragOver: (e: React.DragEvent) => {
        if (!dragItem || !canDropOn(data, dragItem, target)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        if (dropTarget !== key) setDropTarget(key);
      },
      onDragLeave: (e: React.DragEvent) => {
        e.stopPropagation();
        if (dropTarget === key) setDropTarget(null);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const item = dragItem;
        setDragItem(null);
        setDropTarget(null);
        if (item) void moveItem(item, target);
      },
    };
  };

  /* ─ 만들기·이름 바꾸기·삭제·공유 ─ */
  const newFolder = async () => {
    try {
      const id = await useWorkspace.getState().createFolder(t("finder.newFolderName"), location);
      setSelected({ kind: "folder", id });
      setRenaming({ kind: "folder", id });
    } catch (err) {
      fail("action", err);
    }
  };

  const newCanvas = async () => {
    const before = new Set(useWorkspace.getState().boards.map((b) => b.id));
    try {
      const id = await useWorkspace
        .getState()
        .createBoard(t("finder.newCanvasName"), { folderId: location, navigate: false });
      if (before.has(id)) return; // 만들지 못했다(서버 한도·이전 중)
      setSelected({ kind: "board", id });
      setRenaming({ kind: "board", id });
    } catch (err) {
      fail("action", err);
    }
  };

  const commitRename = async (item: FinderItem, name: string) => {
    setRenaming(null);
    const trimmed = name.trim();
    if (trimmed === "") return;
    const ws = useWorkspace.getState();
    try {
      if (item.kind === "folder") {
        if (folders.find((f) => f.id === item.id)?.name !== trimmed) await ws.renameFolder(item.id, trimmed);
      } else if (boards.find((b) => b.id === item.id)?.name !== trimmed) {
        await ws.renameBoard(item.id, trimmed);
      }
    } catch (err) {
      fail("action", err);
    }
  };

  const selectedFolder = selected?.kind === "folder" ? folders.find((f) => f.id === selected.id) : undefined;
  const selectedBoard = selected?.kind === "board" ? boards.find((b) => b.id === selected.id) : undefined;
  const isSystemSel = !!selectedBoard && (selectedBoard.id === SYSTEM_BOARD_ID || selectedBoard.isSystem);
  /** 공유받은 꼭대기 폴더와 따로 공유받은 캔버스는 여기서 이름·삭제를 바꾸지 않는다(공유한 사람 것). */
  const isReceivedTopSel =
    (!!selectedFolder && selectedFolder.remote && !selectedFolder.parentFolderId) ||
    (!!selectedBoard && isReceivedBoard(data, selectedBoard) && !isReceivedFolder(data, selectedBoard.folderId ?? ""));
  const canEditSel = !!selected && !isReceivedTopSel;
  const canDeleteSel = canEditSel && !isSystemSel;
  const canShareSel =
    !!selectedFolder &&
    !selectedFolder.remote &&
    !isReceivedFolder(data, selectedFolder.id) &&
    !sharedFolderOf(folders, selectedFolder.parentFolderId);

  const deleteSelected = () => {
    if (!canDeleteSel || !selected) return;
    if (selected.kind === "folder") setDeleteFolderId(selected.id);
    else useWorkspace.getState().openDeleteDialog(selected.id);
  };

  const shareSelected = async () => {
    if (!canShareSel || !selectedFolder) return;
    try {
      const token = await (await import("@/state/membership")).folderInviteToken(selectedFolder.id);
      const ownerName = useAuth.getState().user?.name ?? "";
      await navigator.clipboard?.writeText(absoluteInviteUrl(buildInvitePath(token, selectedFolder.name, ownerName)));
      setNotice(t("finder.inviteCopied"));
    } catch (err) {
      const notLoggedIn = !useAuth.getState().user;
      setNotice(notLoggedIn ? t("finder.shareNeedsLogin") : t("finder.shareFailed", { reason: messageOf(err) }));
    }
  };

  /** 사이드바 캔버스를 고르면 그 캔버스가 든 폴더를 오른쪽에 연다 — 이름 바꾸기 입력칸이 오른쪽 목록에 뜬다. */
  const selectBoardFromTree = (b: FinderBoard) => {
    const folderId = b.folderId ?? null;
    const visibleThere =
      folderId === null ? childrenOf(data, null).boards.some((x) => x.id === b.id) : folders.some((f) => f.id === folderId);
    if (visibleThere && folderId !== location) go(folderId);
    setRenaming(null);
    setSelected({ kind: "board", id: b.id });
  };

  const openItem = (item: FinderItem) => {
    if (item.kind === "folder") {
      go(item.id);
      return;
    }
    // N7 탭 줄 전에는 그 캔버스로 이동한다(구현 계획 N6).
    void useWorkspace.getState().navigateToBoard(item.id);
  };

  /* ─ 창 끌기 ─ */
  const windowRef = useRef<HTMLDivElement>(null);
  // 창이 키보드 포커스를 쥔다 — Delete·Esc 가 아래 캔버스(선택된 메모 지우기)로 새지 않게.
  useEffect(() => {
    windowRef.current?.focus({ preventScroll: true });
  }, []);
  const startWindowDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input")) return;
    const rect = windowRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    const dx = e.clientX - rect.left;
    const dy = e.clientY - rect.top;
    const onMove = (ev: PointerEvent) => setPosition(clampPosition(ev.clientX - dx, ev.clientY - dy));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // 캔버스 단축키(글자 도구·Delete·Esc)가 Finder 안 입력에 끼지 않게 여기서 멈춘다.
    e.stopPropagation();
    if (renaming) return;
    if (e.key === "Escape") {
      if (selected) setSelected(null);
      else closeFinder();
    } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
      e.preventDefault();
      deleteSelected();
    } else if (isCommitEnter(e) && selected && canEditSel) {
      e.preventDefault();
      setRenaming(selected);
    }
  };

  const here = childrenOf(data, location);
  const received = receivedTops(data);
  const currentFolder = location ? folders.find((f) => f.id === location) : undefined;
  const title = currentFolder?.name ?? t("finder.root");
  const style = position
    ? { left: position.x, top: position.y }
    : { left: `calc(50% - ${WINDOW_W / 2}px)`, top: `max(24px, calc(50% - ${WINDOW_H / 2 + 40}px))` };

  /* ─ 사이드바 트리 ─ */
  const canvasDropId = useWorkspace((s) => s.dropTargetCanvasId);
  const toggle = (id: string) => {
    const open = isExpanded(id);
    const without = (prev: Set<string>) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    };
    const withId = (prev: Set<string>) => new Set(prev).add(id);
    setOpened(open ? without : withId);
    setCollapsed(open ? withId : without);
  };

  const renderTreeBoard = (b: FinderBoard, depth: number) => (
    <li key={`b:${b.id}`}>
      <div
        role="treeitem"
        aria-selected={sameItem(selected, { kind: "board", id: b.id })}
        data-finder-tree-board={b.id}
        data-canvas-drop-board-id={b.id}
        data-canvas-drop={canvasDropId === b.id ? "true" : undefined}
        {...dragProps({ kind: "board", id: b.id })}
        onClick={() => selectBoardFromTree(b)}
        onDoubleClick={() => openItem({ kind: "board", id: b.id })}
        className="flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-[13px] text-white/85 hover:bg-white/5 data-[canvas-drop=true]:bg-[#0a84ff]/50"
        style={{ paddingLeft: 8 + depth * 14 + 14 }}
      >
        <CanvasGlyph system={b.id === SYSTEM_BOARD_ID || b.isSystem} small />
        <span className="truncate">{boardLabel(b)}</span>
      </div>
    </li>
  );

  const renderTreeFolder = (f: FinderFolder, depth: number, ownerName?: string): React.ReactNode => {
    const kids = childrenOf(data, f.id);
    const hasKids = kids.folders.length + kids.boards.length > 0;
    const isOpen = isExpanded(f.id);
    const active = location === f.id;
    return (
      <li key={`f:${f.id}`}>
        <div
          role="treeitem"
          aria-expanded={hasKids ? isOpen : undefined}
          aria-selected={active}
          data-finder-tree-folder={f.id}
          {...dragProps({ kind: "folder", id: f.id })}
          {...dropProps(f.id)}
          onClick={() => go(f.id)}
          className={[
            "flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-[13px] text-white/85",
            active ? "bg-white/15" : "hover:bg-white/5",
            "data-[drop-target=true]:bg-[#0a84ff]/50",
          ].join(" ")}
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label={f.name}
            onClick={(e) => {
              e.stopPropagation();
              toggle(f.id);
            }}
            className={`w-3 text-[9px] text-white/50 ${hasKids ? "" : "invisible"}`}
          >
            {isOpen ? "▼" : "▶"}
          </button>
          <FolderGlyph small />
          <span className="truncate">{f.name}</span>
          {ownerName && <span className="ml-1 shrink-0 text-[11px] text-white/45">{ownerName}</span>}
          {f.share && !f.remote && <SharedBadge label={t("finder.sharedBadge")} />}
        </div>
        {hasKids && isOpen && (
          <ul role="group">
            {kids.folders.map((k) => renderTreeFolder(k, depth + 1))}
            {kids.boards.map((b) => renderTreeBoard(b, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  const rootKids = childrenOf(data, null);
  const rootOpen = !collapsed.has("__root");

  return (
    <div
      ref={windowRef}
      role="dialog"
      aria-label={t("finder.title")}
      data-finder-window
      data-canvas-control="finder"
      tabIndex={-1}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest("input")) windowRef.current?.focus({ preventScroll: true });
      }}
      onKeyDown={onKeyDown}
      onWheel={(e) => e.stopPropagation()}
      // 놓을 수 없는 곳(공유받은 항목 → root 트리 등)은 dragover 를 받지 않는다 — 창 전체에서 막지 않는다.
      onDrop={() => {
        setDragItem(null);
        setDropTarget(null);
      }}
      className="fixed z-[41] flex select-none outline-none flex-col overflow-hidden rounded-xl border border-black/60 bg-[#1e1e1f]/95 text-white shadow-[0_24px_70px_rgba(0,0,0,0.45)] backdrop-blur-xl"
      style={{ ...style, width: WINDOW_W, height: WINDOW_H, maxWidth: "calc(100vw - 16px)" }}
    >
      <div className="flex min-h-0 flex-1">
        {/* 사이드바 */}
        <nav
          aria-label={t("finder.title")}
          className="flex w-[210px] shrink-0 flex-col bg-[#2a2a2c]/90 pb-3"
          onPointerDown={startWindowDrag}
        >
          <div className="flex h-12 shrink-0 items-center gap-2 px-4">
            <button
              type="button"
              aria-label={t("finder.close")}
              onClick={closeFinder}
              data-finder-close
              className="h-3 w-3 rounded-full bg-[#ff5f57] ring-1 ring-black/20"
            />
            <span aria-hidden="true" className="h-3 w-3 rounded-full bg-[#febc2e] ring-1 ring-black/20" />
            <span aria-hidden="true" className="h-3 w-3 rounded-full bg-[#28c840] ring-1 ring-black/20" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2" onPointerDown={(e) => e.stopPropagation()}>
            <h3 className="px-2 pb-1 pt-1 text-[11px] font-semibold text-white/40">{t("finder.shared")}</h3>
            <ul role="tree" aria-label={t("finder.shared")} data-finder-shared>
              {received.folders.map((f) => renderTreeFolder(f, 0, f.share?.ownerName))}
              {received.boards.map((b) => renderTreeBoard(b, -1))}
              {received.folders.length + received.boards.length === 0 && (
                <li className="px-2 py-1 text-[12px] text-white/30">{t("finder.sharedEmpty")}</li>
              )}
            </ul>
            <h3 className="px-2 pb-1 pt-4 text-[11px] font-semibold text-white/40">{t("finder.locations")}</h3>
            <ul role="tree" aria-label={t("finder.locations")} data-finder-locations>
              <li>
                <div
                  role="treeitem"
                  aria-expanded={rootOpen}
                  aria-selected={location === null}
                  data-finder-tree-root
                  {...dropProps(null)}
                  onClick={() => go(null)}
                  className={[
                    "flex h-7 cursor-default items-center gap-1.5 rounded-md px-2 text-[13px] text-white/85",
                    location === null ? "bg-white/15" : "hover:bg-white/5",
                    "data-[drop-target=true]:bg-[#0a84ff]/50",
                  ].join(" ")}
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t("finder.root")}
                    onClick={(e) => {
                      e.stopPropagation();
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (!next.delete("__root")) next.add("__root");
                        return next;
                      });
                    }}
                    className="w-3 text-[9px] text-white/50"
                  >
                    {rootOpen ? "▼" : "▶"}
                  </button>
                  <span>{t("finder.root")}</span>
                </div>
                {rootOpen && (
                  <ul role="group">
                    {rootKids.boards.filter((b) => b.id === SYSTEM_BOARD_ID || b.isSystem).map((b) => renderTreeBoard(b, 1))}
                    {rootKids.folders.map((f) => renderTreeFolder(f, 1))}
                    {rootKids.boards.filter((b) => !(b.id === SYSTEM_BOARD_ID || b.isSystem)).map((b) => renderTreeBoard(b, 1))}
                  </ul>
                )}
              </li>
            </ul>
          </div>
        </nav>

        {/* 오른쪽: 제목 막대 + 아이콘 보기 */}
        <section className="flex min-w-0 flex-1 flex-col">
          <header
            className="flex h-12 shrink-0 items-center gap-1 border-b border-black/40 px-3"
            onPointerDown={startWindowDrag}
          >
            <ToolbarButton
              label={t("finder.back")}
              disabled={back.length === 0}
              onClick={() => {
                const prev = back[back.length - 1];
                setBack((b) => b.slice(0, -1));
                setForward((f) => [location, ...f]);
                setLocation(prev ?? null);
                setSelected(null);
              }}
            >
              ‹
            </ToolbarButton>
            <ToolbarButton
              label={t("finder.forward")}
              disabled={forward.length === 0}
              onClick={() => {
                const next = forward[0];
                setForward((f) => f.slice(1));
                setBack((b) => [...b, location]);
                setLocation(next ?? null);
                setSelected(null);
              }}
            >
              ›
            </ToolbarButton>
            <h2 className="ml-1 min-w-0 flex-1 truncate text-[14px] font-semibold text-white/90" data-finder-title>
              {title}
            </h2>
            <ToolbarButton label={t("finder.newFolder")} onClick={() => void newFolder()} data-finder-action="new-folder">
              <FolderGlyph small plus />
            </ToolbarButton>
            <ToolbarButton label={t("finder.newCanvas")} onClick={() => void newCanvas()} data-finder-action="new-canvas">
              <CanvasGlyph small plus />
            </ToolbarButton>
            <ToolbarButton
              label={t("finder.rename")}
              disabled={!canEditSel}
              onClick={() => selected && setRenaming(selected)}
              data-finder-action="rename"
            >
              ✎
            </ToolbarButton>
            <ToolbarButton
              label={t("finder.share")}
              disabled={!canShareSel}
              onClick={() => void shareSelected()}
              data-finder-action="share"
            >
              ⇪
            </ToolbarButton>
            <ToolbarButton
              label={t("finder.delete")}
              disabled={!canDeleteSel}
              onClick={deleteSelected}
              data-finder-action="delete"
            >
              🗑
            </ToolbarButton>
          </header>

          <div
            role="listbox"
            aria-label={title}
            data-finder-items
            {...dropProps(location)}
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelected(null);
            }}
            className="grid min-h-0 flex-1 auto-rows-[112px] content-start gap-2 overflow-y-auto p-4 data-[drop-target=true]:bg-[#0a84ff]/10"
            style={{ gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))" }}
          >
            {here.folders.map((f) => {
              const item: FinderItem = { kind: "folder", id: f.id };
              return (
                <FinderIcon
                  key={`f:${f.id}`}
                  item={item}
                  name={f.name}
                  sub={t("finder.items", { count: itemCount(data, f.id) })}
                  badge={f.share && !f.remote ? t("finder.sharedBadge") : undefined}
                  owner={f.remote && !f.parentFolderId ? f.share?.ownerName : undefined}
                  selected={sameItem(selected, item)}
                  renaming={sameItem(renaming, item)}
                  onSelect={() => setSelected(item)}
                  onOpen={() => openItem(item)}
                  onRename={(name) => void commitRename(item, name)}
                  onCancelRename={() => setRenaming(null)}
                  drag={dragProps(item)}
                  drop={dropProps(f.id)}
                >
                  <FolderGlyph />
                </FinderIcon>
              );
            })}
            {here.boards.map((b) => {
              const item: FinderItem = { kind: "board", id: b.id };
              const system = b.id === SYSTEM_BOARD_ID || b.isSystem;
              return (
                <FinderIcon
                  key={`b:${b.id}`}
                  item={item}
                  name={boardLabel(b)}
                  sub={system ? t("finder.defaultCanvas") : t("finder.canvas")}
                  selected={sameItem(selected, item)}
                  renaming={sameItem(renaming, item)}
                  onSelect={() => setSelected(item)}
                  onOpen={() => openItem(item)}
                  onRename={(name) => void commitRename(item, name)}
                  onCancelRename={() => setRenaming(null)}
                  drag={system ? undefined : dragProps(item)}
                >
                  <CanvasGlyph system={system} />
                </FinderIcon>
              );
            })}
            {here.folders.length + here.boards.length === 0 && (
              <p className="col-span-full pt-16 text-center text-[13px] text-white/30">{t("finder.empty")}</p>
            )}
          </div>
          {notice && (
            <div
              role="status"
              data-finder-notice
              className="flex shrink-0 items-center gap-2 border-t border-black/40 px-4 py-2 text-[12px] text-white/70"
            >
              <span className="min-w-0 flex-1 truncate">{notice}</span>
              <button type="button" aria-label="dismiss" onClick={() => setNotice(null)} className="text-white/40">
                ×
              </button>
            </div>
          )}
        </section>
      </div>

      <FolderDeleteDialog
        folder={deleteFolderId ? folders.find((f) => f.id === deleteFolderId) ?? null : null}
        onClose={() => setDeleteFolderId(null)}
        onConfirm={async (id) => {
          setDeleteFolderId(null);
          setSelected(null);
          try {
            await useWorkspace.getState().removeFolderWithUndo(id);
          } catch (err) {
            fail("action", err);
          }
        }}
      />
    </div>
  );
}

function FinderIcon({
  item,
  name,
  sub,
  badge,
  owner,
  selected,
  renaming,
  onSelect,
  onOpen,
  onRename,
  onCancelRename,
  drag,
  drop,
  children,
}: {
  item: FinderItem;
  name: string;
  sub: string;
  badge?: string;
  owner?: string;
  selected: boolean;
  renaming: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onRename: (name: string) => void;
  onCancelRename: () => void;
  drag?: Record<string, unknown>;
  drop?: Record<string, unknown>;
  children: React.ReactNode;
}) {
  // finder-folders N8: 캔버스 카드를 끌어 이 캔버스 위에 떨구면 그 캔버스로 옮긴다.
  const canvasDrop = useWorkspace((s) => item.kind === "board" && s.dropTargetCanvasId === item.id);
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={name}
      data-finder-item={`${item.kind}:${item.id}`}
      data-canvas-drop-board-id={item.kind === "board" ? item.id : undefined}
      data-canvas-drop={canvasDrop ? "true" : undefined}
      {...drag}
      {...drop}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!renaming) onOpen();
      }}
      className="group flex cursor-default flex-col items-center gap-1 rounded-lg p-1.5 text-center data-[drop-target=true]:bg-[#0a84ff]/40 data-[canvas-drop=true]:bg-[#0a84ff]/40"
    >
      <span
        className={`flex h-14 w-16 items-center justify-center rounded-md ${selected ? "bg-white/15" : ""}`}
      >
        {children}
      </span>
      {renaming ? (
        <RenameInput initial={name} onCommit={onRename} onCancel={onCancelRename} />
      ) : (
        <span
          className={`max-w-full truncate rounded px-1 text-[12px] leading-4 ${selected ? "bg-[#0a64d8] text-white" : "text-white/90"}`}
        >
          {name}
        </span>
      )}
      <span className="flex max-w-full items-center gap-1 truncate text-[11px] leading-3 text-[#4ea1ff]">
        {owner ?? sub}
        {badge && <SharedBadge label={badge} />}
      </span>
    </div>
  );
}

function RenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    onCommit(value);
  };
  return (
    <input
      ref={ref}
      aria-label="name"
      data-finder-rename
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        // 한글 조합을 끝내는 Enter 로 이름을 확정하지 않는다.
        if (isCommitEnter(e)) commit();
        else if (e.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      className="w-full rounded border border-[#0a84ff] bg-[#1e1e1f] px-1 text-center text-[12px] text-white outline-none"
    />
  );
}

function ToolbarButton({
  label,
  disabled,
  onClick,
  children,
  ...rest
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
} & Record<`data-${string}`, string>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-[15px] text-white/75 hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent"
      {...rest}
    >
      {children}
    </button>
  );
}

export function SharedBadge({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded bg-[#2f6f3a] px-1 text-[10px] leading-4 text-[#b7f0c0]" data-finder-shared-badge>
      {label}
    </span>
  );
}

export function FolderGlyph({ small, plus }: { small?: boolean; plus?: boolean }) {
  const w = small ? 16 : 56;
  const h = small ? 13 : 44;
  return (
    <svg width={w} height={h} viewBox="0 0 56 44" aria-hidden="true">
      <path d="M2 6a4 4 0 0 1 4-4h14l5 5h25a4 4 0 0 1 4 4v3H2z" fill="#4a9ff0" />
      <rect x="2" y="11" width="52" height="31" rx="4" fill="#6bb6ff" />
      {plus && <path d="M28 18v18M19 27h18" stroke="#fff" strokeWidth="5" strokeLinecap="round" />}
    </svg>
  );
}

export function CanvasGlyph({ small, system, plus }: { small?: boolean; system?: boolean; plus?: boolean }) {
  const s = small ? 15 : 50;
  return (
    <svg width={s} height={s} viewBox="0 0 50 50" aria-hidden="true">
      <rect x="3" y="3" width="44" height="44" rx="6" fill={system ? "#f2f2f2" : "#c9955b"} />
      {!system && (
        <g fill="#a9773f">
          {[12, 22, 32, 40].flatMap((y) => [12, 22, 32, 40].map((x) => <circle key={`${x}-${y}`} cx={x - 2} cy={y - 2} r="1.6" />))}
        </g>
      )}
      {plus && <path d="M25 14v22M14 25h22" stroke={system ? "#333" : "#fff"} strokeWidth="5" strokeLinecap="round" />}
    </svg>
  );
}

export function FolderDeleteDialog({
  folder,
  onClose,
  onConfirm,
}: {
  folder: FinderFolder | null;
  onClose: () => void;
  onConfirm: (id: string) => void | Promise<void>;
}) {
  const t = useT();
  return (
    <Dialog.Root open={folder !== null} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[var(--z-overlay)] bg-black/30" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[var(--z-modal)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-bg p-5 shadow-card-lift focus:outline-none"
          aria-describedby={undefined}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Dialog.Title className="text-base font-semibold text-text">{t("finder.deleteFolderTitle")}</Dialog.Title>
          <Dialog.Description className="mt-2 max-w-sm text-sm text-text-muted">
            {t("finder.deleteFolderBody")}
          </Dialog.Description>
          {folder && (
            <p className="mt-3 text-sm text-text">
              <span className="text-text-soft">⇢ </span>
              <span className="font-medium">{folder.name}</span>
            </p>
          )}
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text-muted transition-colors hover:bg-panel"
            >
              {t("finder.deleteCancel")}
            </button>
            <button
              type="button"
              onClick={() => folder && void onConfirm(folder.id)}
              data-finder-delete-confirm
              className="cursor-pointer rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white transition-opacity hover:opacity-90"
            >
              {t("finder.deleteConfirm")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
