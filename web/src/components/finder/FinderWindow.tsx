"use client";

import * as ContextMenu from "@radix-ui/react-context-menu";
import { MoleNotice } from "@/components/workspace/MoleNotice";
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
  agoOf,
  canDropOn,
  childrenOf,
  folderPath,
  isReceivedBoard,
  isReceivedFolder,
  itemCount,
  receivedTops,
  recentBoards,
  searchItems,
  sortBoardsBy,
  type FinderBoard,
  type FinderData,
  type FinderFolder,
  type FinderItem,
} from "./finderModel";
import { useFinder } from "./finderStore";
import { BoardThumb } from "./BoardThumb";
import { CanvasGlyph, FolderGlyph, SharedBadge } from "./glyphs";
import { isCommitEnter } from "@/components/workspace/ime";
import { useCompactControls } from "@/components/workspace/useCompactControls";
import { MobileFinder } from "./MobileFinder";

/**
 * finder-folders N6: 캔버스 위에 뜨는 Finder 창(설계 `spec/finder-folders.md` 「Finder 창」).
 * 2026-12-13: 피그마 파일 브라우저 모양으로 바꿨다(시안 `analysis/asis-tobe/2026-12-13-finder-figma`).
 *
 * - 왼쪽: 검색, 보기 셋(최근·내 캔버스·공유받은 항목), 내 폴더 트리, 공유받은 폴더.
 * - 오른쪽: 경로 제목, 「새로 만들기」, 정렬·격자/목록, 미리보기 카드.
 * - 고르면 이름 바꾸기·공유·삭제 단추가 뜬다. 우클릭 메뉴와 Enter·Delete 도 같다.
 * - 캔버스 더블클릭은 그 캔버스를 연다.
 * - 끌어 놓기는 HTML5 drag 이벤트다 — 캔버스의 OS 파일 드롭("Files")과 섞이지 않게 자기 형식만 받는다.
 */

const DRAG_TYPE = "application/x-moss-finder-item";
const WINDOW_W = 960;
const WINDOW_H = 600;

type Nav = "recent" | "mine" | "shared";
type SortBy = "recent" | "name";
type Layout = "grid" | "list";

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
  const userName = useAuth((s) => s.user?.name ?? "");

  // 기본 캔버스 행이 아직 없을 수 있다(첫 실행) — 내 캔버스에는 늘 보인다.
  const boards = useMemo<FinderBoard[]>(() => {
    if (storeBoards.some((b) => b.id === SYSTEM_BOARD_ID)) return storeBoards;
    return [{ id: SYSTEM_BOARD_ID, name: "", isSystem: true, folderId: null }, ...storeBoards];
  }, [storeBoards]);
  const data = useMemo<FinderData>(
    () => ({ folders, boards, isOwnBoard: (id) => byBoard[id]?.role === "owner" }),
    [folders, boards, byBoard],
  );

  // N11: 폴더 초대를 받고 열면 그 폴더에서 시작한다(openFinderAt). 받아 오기 전이면 내 캔버스로 보이다가 생기면 그 폴더다.
  const [startFolder] = useState<string | null>(() => useFinder.getState().startFolder);
  useEffect(() => {
    if (useFinder.getState().startFolder !== null) useFinder.setState({ startFolder: null });
  }, []);
  const [pickedNav, setNav] = useState<Nav>(startFolder !== null ? "mine" : "recent");
  /** 고른 폴더. null 이면 보기의 맨 위. 지워졌으면(다른 멤버 정리·삭제) 맨 위로 본다. */
  const [pickedLocation, setLocation] = useState<string | null>(startFolder);
  const location = pickedLocation !== null && folders.some((f) => f.id === pickedLocation) ? pickedLocation : null;
  const nav: Nav = location !== null ? (isReceivedFolder(data, location) ? "shared" : "mine") : pickedNav;
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("recent");
  const [layout, setLayout] = useState<Layout>("grid");
  const [selected, setSelected] = useState<FinderItem | null>(null);
  const [renaming, setRenaming] = useState<FinderItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  /** 「N분 전」의 기준 시각. 창을 열 때 한 번 잡는다. */
  const [now] = useState(() => Date.now());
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

  const go = useCallback((nextNav: Nav, folderId: string | null) => {
    setNav(nextNav);
    setLocation(folderId);
    setQuery("");
    setSelected(null);
    setRenaming(null);
  }, []);
  const goFolder = (folderId: string) => go(isReceivedFolder(data, folderId) ? "shared" : "mine", folderId);

  const boardLabel = useCallback(
    (b: FinderBoard) => {
      if (b.id === SYSTEM_BOARD_ID || b.isSystem) return systemBoardName(boards, t);
      return b.name.trim() === "" ? t("workspace.boardPicker.unnamed") : b.name;
    },
    [boards, t],
  );

  const folderLabel = (f: FinderFolder) => (f.name.trim() === "" ? t("finder.unnamedFolder") : f.name);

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

  /** target(null=내 root) 에 놓을 수 있는 곳의 drag 이벤트. 놓을 수 없으면 drop 을 받지 않는다. */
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
  /** 만든 것이 보이는 보기로 옮긴다 — 폴더 밖에서 만들면 내 캔버스 맨 위다. */
  const showCreated = () => {
    setQuery("");
    if (location === null) setNav("mine");
  };

  const newFolder = async () => {
    setCreateOpen(false);
    try {
      const id = await useWorkspace.getState().createFolder(t("finder.newFolderName"), location);
      showCreated();
      setSelected({ kind: "folder", id });
      setRenaming({ kind: "folder", id });
    } catch (err) {
      fail("action", err);
    }
  };

  const newCanvas = async () => {
    setCreateOpen(false);
    const before = new Set(useWorkspace.getState().boards.map((b) => b.id));
    try {
      const id = await useWorkspace
        .getState()
        .createBoard(t("finder.newCanvasName"), { folderId: location, navigate: false });
      if (before.has(id)) return; // 만들지 못했다(서버 한도·이전 중)
      showCreated();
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

  /** 항목마다 할 수 있는 일. 공유받은 꼭대기 폴더와 따로 공유받은 캔버스는 이름·삭제를 바꾸지 않는다(공유한 사람 것). */
  const abilities = (item: FinderItem | null) => {
    const folder = item?.kind === "folder" ? folders.find((f) => f.id === item.id) : undefined;
    const board = item?.kind === "board" ? boards.find((b) => b.id === item.id) : undefined;
    const system = !!board && (board.id === SYSTEM_BOARD_ID || board.isSystem);
    const receivedTop =
      (!!folder && folder.remote && !folder.parentFolderId) ||
      (!!board && isReceivedBoard(data, board) && !isReceivedFolder(data, board.folderId ?? ""));
    const canEdit = (!!folder || !!board) && !receivedTop;
    return {
      folder,
      canEdit,
      canDelete: canEdit && !system,
      canShare:
        !!folder && !folder.remote && !isReceivedFolder(data, folder.id) && !sharedFolderOf(folders, folder.parentFolderId),
    };
  };
  const sel = abilities(selected);

  const deleteItem = (item: FinderItem | null) => {
    if (!item || !abilities(item).canDelete) return;
    if (item.kind === "folder") setDeleteFolderId(item.id);
    else useWorkspace.getState().openDeleteDialog(item.id);
  };

  const shareFolder = async (item: FinderItem | null) => {
    const { canShare, folder } = abilities(item);
    if (!canShare || !folder) return;
    try {
      const token = await (await import("@/state/membership")).folderInviteToken(folder.id);
      const ownerName = useAuth.getState().user?.name ?? "";
      await navigator.clipboard?.writeText(absoluteInviteUrl(buildInvitePath(token, folder.name, ownerName)));
      setNotice(t("finder.inviteCopied"));
    } catch (err) {
      const notLoggedIn = !useAuth.getState().user;
      setNotice(notLoggedIn ? t("finder.shareNeedsLogin") : t("finder.shareFailed", { reason: messageOf(err) }));
    }
  };

  const openItem = (item: FinderItem) => {
    if (item.kind === "folder") {
      goFolder(item.id);
      return;
    }
    closeFinder();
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
    if ((e.target as HTMLElement).closest("button, input, select, [role=treeitem], [data-finder-crumb]")) return;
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
    if ((e.target as HTMLElement).closest("input")) return;
    if (e.key === "Escape") {
      if (createOpen) setCreateOpen(false);
      else if (selected) setSelected(null);
      else closeFinder();
    } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
      e.preventDefault();
      deleteItem(selected);
    } else if (isCommitEnter(e) && selected && sel.canEdit) {
      e.preventDefault();
      setRenaming(selected);
    }
  };

  /* ─ 보이는 항목 ─ */
  const searching = query.trim() !== "";
  const navLabel = t(nav === "recent" ? "finder.nav.recent" : nav === "mine" ? "finder.nav.mine" : "finder.nav.shared");
  const listed = searching
    ? searchItems(data, query, boardLabel)
    : location !== null
      ? childrenOf(data, location)
      : nav === "recent"
        ? { folders: [], boards: recentBoards(data) }
        : nav === "shared"
          ? receivedTops(data)
          : childrenOf(data, null);
  const shownFolders = listed.folders;
  const shownBoards = nav === "recent" && !searching && location === null ? listed.boards : sortBoardsBy(listed.boards, sortBy);
  /** 빈 곳에 놓으면 옮길 폴더. undefined 면 놓을 수 없는 보기다. */
  const areaTarget: string | null | undefined = searching ? undefined : location !== null ? location : nav === "mine" ? null : undefined;
  const crumbs: { key: string; label: string; target?: string | null; onClick?: () => void }[] = searching
    ? [{ key: "search", label: t("finder.searchResults") }]
    : [
        {
          key: nav,
          label: navLabel,
          target: nav === "mine" ? null : undefined,
          onClick: location !== null ? () => go(nav, null) : undefined,
        },
        ...folderPath(data, location).map((f) => ({
          key: f.id,
          label: folderLabel(f),
          target: f.id,
          onClick: f.id !== location ? () => goFolder(f.id) : undefined,
        })),
      ];
  const title = crumbs[crumbs.length - 1].label;
  const agoText = (at: number) => {
    const a = agoOf(at, now);
    if (a.key === "justNow") return t("finder.ago.justNow");
    if (a.key === "date") return t("finder.ago.date", { month: a.month, day: a.day });
    return t(`finder.ago.${a.key}`, { count: a.count });
  };
  const style = position
    ? { left: position.x, top: position.y }
    : { left: `max(8px, calc(50% - ${WINDOW_W / 2}px))`, top: `max(16px, calc(50% - ${WINDOW_H / 2 + 30}px))` };

  /* ─ 사이드바 폴더 트리 ─ */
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

  const renderTreeFolder = (f: FinderFolder, depth: number, ownerName?: string): React.ReactNode => {
    const kids = childrenOf(data, f.id).folders;
    const hasKids = kids.length > 0;
    const isOpen = isExpanded(f.id);
    const active = location === f.id && !searching;
    return (
      <li key={`f:${f.id}`}>
        <div
          role="treeitem"
          aria-expanded={hasKids ? isOpen : undefined}
          aria-selected={active}
          data-finder-tree-folder={f.id}
          {...dragProps({ kind: "folder", id: f.id })}
          {...dropProps(f.id)}
          onClick={() => goFolder(f.id)}
          className={[
            "flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-[12.5px]",
            active ? "bg-black/[0.08] font-semibold text-[#1e1e1e]" : "text-[#3b3b39] hover:bg-black/[0.04]",
            "data-[drop-target=true]:bg-accent-blue/20",
          ].join(" ")}
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          {/* 하위 폴더가 있을 때만 펼침 단추를 둔다 — 없으면 빈 자리도 남기지 않는다. */}
          {hasKids && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={f.name}
              onClick={(e) => {
                e.stopPropagation();
                toggle(f.id);
              }}
              className="w-3 shrink-0 text-[8px] text-black/40"
            >
              {isOpen ? "▼" : "▶"}
            </button>
          )}
          <FolderGlyph small />
          <span className="truncate">{folderLabel(f)}</span>
          {ownerName && <span className="ml-auto shrink-0 pl-1 text-[11px] text-black/40">{ownerName}</span>}
          {f.share && !f.remote && <SharedBadge label={t("finder.sharedBadge")} />}
        </div>
        {hasKids && isOpen && <ul role="group">{kids.map((k) => renderTreeFolder(k, depth + 1))}</ul>}
      </li>
    );
  };

  const navItem = (key: Nav, icon: React.ReactNode, extra?: Record<string, unknown>) => {
    const active = nav === key && location === null && !searching;
    return (
      <button
        type="button"
        data-finder-nav={key}
        aria-current={active ? "page" : undefined}
        onClick={() => go(key, null)}
        {...extra}
        className={[
          "flex h-8 w-full cursor-default items-center gap-2.5 rounded-md px-2 text-left text-[13px]",
          active ? "bg-black/[0.08] font-semibold text-[#1e1e1e]" : "text-[#3b3b39] hover:bg-black/[0.04]",
          "data-[drop-target=true]:bg-accent-blue/20",
        ].join(" ")}
      >
        {icon}
        {t(`finder.nav.${key}`)}
      </button>
    );
  };

  const myFolders = childrenOf(data, null).folders;
  const received = receivedTops(data);

  const renderItem = (item: FinderItem) => {
    const isFolder = item.kind === "folder";
    const folder = isFolder ? folders.find((f) => f.id === item.id)! : undefined;
    const board = !isFolder ? boards.find((b) => b.id === item.id)! : undefined;
    const system = !!board && (board.id === SYSTEM_BOARD_ID || board.isSystem);
    const name = folder ? folderLabel(folder) : boardLabel(board!);
    const owner = folder && folder.remote && !folder.parentFolderId ? folder.share?.ownerName : undefined;
    const sub = folder
      ? owner
        ? t("finder.sharedBy", { name: owner })
        : t("finder.items", { count: itemCount(data, folder.id) })
      : system
        ? t("finder.defaultCanvas")
        : board!.lastOpenedAt
          ? t("finder.opened", { time: agoText(board!.lastOpenedAt) })
          : t("finder.canvas");
    const can = abilities(item);
    const thumb = folder ? (
      <FolderThumb boards={childrenOf(data, folder.id).boards} />
    ) : (
      <BoardThumb boardId={board!.id} wallMaterial={board!.wallMaterial} system={system} />
    );
    return (
      <ContextMenu.Root key={`${item.kind}:${item.id}`}>
        <ContextMenu.Trigger asChild>
          <FinderCard
            item={item}
            layout={layout}
            name={name}
            sub={sub}
            badge={folder?.share && !folder.remote ? t("finder.sharedBadge") : undefined}
            glyph={folder ? <FolderGlyph small /> : <CanvasGlyph small system={system} />}
            thumb={thumb}
            selected={sameItem(selected, item)}
            renaming={sameItem(renaming, item)}
            onSelect={() => setSelected(item)}
            onOpen={() => openItem(item)}
            onRename={(n) => void commitRename(item, n)}
            onCancelRename={() => setRenaming(null)}
            drag={system ? undefined : dragProps(item)}
            drop={folder ? dropProps(folder.id) : undefined}
          />
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content
            className="z-[var(--z-modal)] min-w-44 rounded-lg border border-black/10 bg-white p-1 text-[13px] text-[#1e1e1e] shadow-[0_8px_30px_rgba(0,0,0,0.18)]"
            onKeyDown={(e) => e.stopPropagation()}
          >
            <MenuItem onSelect={() => openItem(item)}>{t("finder.open")}</MenuItem>
            {can.canEdit && (
              <MenuItem onSelect={() => { setSelected(item); setRenaming(item); }}>{t("finder.rename")}</MenuItem>
            )}
            {can.canShare && <MenuItem onSelect={() => void shareFolder(item)}>{t("finder.share")}</MenuItem>}
            {can.canDelete && (
              <>
                <ContextMenu.Separator className="my-1 h-px bg-black/10" />
                <MenuItem danger onSelect={() => deleteItem(item)}>{t("finder.delete")}</MenuItem>
              </>
            )}
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    );
  };

  return (
    <div
      ref={windowRef}
      role="dialog"
      aria-label={t("finder.title")}
      data-finder-window
      data-canvas-control="finder"
      tabIndex={-1}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (createOpen && !target.closest("[data-finder-create], [data-finder-create-menu]")) setCreateOpen(false);
        if (!target.closest("input, select")) windowRef.current?.focus({ preventScroll: true });
      }}
      onKeyDown={onKeyDown}
      onWheel={(e) => e.stopPropagation()}
      // 놓을 수 없는 곳(공유받은 항목 → 내 캔버스 등)은 dragover 를 받지 않는다 — 창 전체에서 막지 않는다.
      onDrop={() => {
        setDragItem(null);
        setDropTarget(null);
      }}
      className="fixed z-[41] flex select-none flex-col overflow-hidden rounded-xl bg-white text-[#1e1e1e] outline-none shadow-[0_0_0_0.5px_rgba(0,0,0,0.18),0_24px_70px_rgba(20,30,60,0.28)]"
      style={{ ...style, width: WINDOW_W, height: WINDOW_H, maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100vh - 32px)" }}
    >
      <div className="flex min-h-0 flex-1">
        {/* 사이드바 */}
        <nav
          aria-label={t("finder.title")}
          className="flex w-[220px] shrink-0 flex-col border-r border-black/[0.07] bg-[#f7f7f6]"
          onPointerDown={startWindowDrag}
        >
          <div className="flex h-11 shrink-0 items-center gap-2 px-4">
            <button
              type="button"
              aria-label={t("finder.close")}
              onClick={closeFinder}
              data-finder-close
              className="h-3 w-3 rounded-full bg-[#ff5f57] ring-1 ring-black/10"
            />
            <span aria-hidden="true" className="h-3 w-3 rounded-full bg-[#febc2e] ring-1 ring-black/10" />
            <span aria-hidden="true" className="h-3 w-3 rounded-full bg-[#28c840] ring-1 ring-black/10" />
          </div>
          <div className="flex items-center gap-2 px-4 pb-2 text-[13px] font-bold">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#1e1e1e] text-[10px] text-white">
              {(userName.trim()[0] ?? "m").toUpperCase()}
            </span>
            <span className="truncate">{userName.trim() || t("meta.title")}</span>
          </div>
          <div className="px-3 pb-2" onPointerDown={(e) => e.stopPropagation()}>
            <label className="flex h-8 items-center gap-2 rounded-md border border-black/10 bg-white px-2 text-[12.5px] focus-within:border-accent-blue">
              <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" className="shrink-0 text-black/40">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                type="search"
                data-finder-search
                aria-label={t("finder.search")}
                placeholder={t("finder.search")}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelected(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.stopPropagation();
                    setQuery("");
                  }
                }}
                className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-black/35"
              />
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" onPointerDown={(e) => e.stopPropagation()}>
            <div className="flex flex-col gap-0.5">
              {navItem("recent", <ClockIcon />)}
              {navItem("mine", <SquareIcon />, { "data-finder-tree-root": "", ...dropProps(null) })}
              {navItem("shared", <PeopleIcon />)}
            </div>
            <h3 className="px-2 pb-1 pt-5 text-[11px] font-semibold text-black/45">{t("finder.folders")}</h3>
            <ul role="tree" aria-label={t("finder.folders")} data-finder-locations>
              {myFolders.map((f) => renderTreeFolder(f, 0))}
            </ul>
            <h3 className="px-2 pb-1 pt-5 text-[11px] font-semibold text-black/45">{t("finder.shared")}</h3>
            <ul role="tree" aria-label={t("finder.shared")} data-finder-shared>
              {received.folders.map((f) => renderTreeFolder(f, 0, f.share?.ownerName))}
              {received.folders.length === 0 && (
                <li className="px-2 py-1 text-[12px] text-black/35">{t("finder.sharedEmpty")}</li>
              )}
            </ul>
          </div>
        </nav>

        {/* 오른쪽 */}
        <section className="flex min-w-0 flex-1 flex-col">
          <header
            className="flex h-14 shrink-0 items-center gap-3 border-b border-black/[0.06] px-5"
            onPointerDown={startWindowDrag}
          >
            <h2 className="flex min-w-0 flex-1 items-center gap-1 text-[16px] font-extrabold">
              {crumbs.map((c, i) => {
                const last = i === crumbs.length - 1;
                return (
                  <span key={c.key} className="flex min-w-0 items-center gap-1">
                    {i > 0 && <span aria-hidden="true" className="font-normal text-black/30">›</span>}
                    {c.onClick ? (
                      <button
                        type="button"
                        data-finder-crumb
                        onClick={c.onClick}
                        {...(c.target !== undefined ? dropProps(c.target) : {})}
                        className="truncate rounded px-1 font-semibold text-black/45 hover:bg-black/[0.05] hover:text-[#1e1e1e] data-[drop-target=true]:bg-accent-blue/20"
                      >
                        {c.label}
                      </button>
                    ) : (
                      <span className="truncate px-1" data-finder-title={last ? "" : undefined}>
                        {c.label}
                      </span>
                    )}
                  </span>
                );
              })}
            </h2>
            <div className="relative" onPointerDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                data-finder-create
                aria-haspopup="menu"
                aria-expanded={createOpen}
                onClick={() => setCreateOpen((o) => !o)}
                className="flex h-8 items-center gap-1.5 rounded-md bg-accent-blue px-3 text-[13px] font-bold text-white hover:bg-[#0b8ae6]"
              >
                <span aria-hidden="true" className="text-[16px] leading-none">+</span>
                {t("finder.create")}
              </button>
              {createOpen && (
                <div
                  role="menu"
                  data-finder-create-menu
                  className="absolute right-0 top-10 z-10 min-w-44 rounded-lg border border-black/10 bg-white p-1 text-[13px] shadow-[0_8px_30px_rgba(0,0,0,0.18)]"
                >
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={t("finder.newCanvas")}
                    data-finder-action="new-canvas"
                    onClick={() => void newCanvas()}
                    className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left hover:bg-black/[0.05]"
                  >
                    <CanvasGlyph small />
                    {t("finder.newCanvas")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={t("finder.newFolder")}
                    data-finder-action="new-folder"
                    onClick={() => void newFolder()}
                    className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left hover:bg-black/[0.05]"
                  >
                    <FolderGlyph small />
                    {t("finder.newFolder")}
                  </button>
                </div>
              )}
            </div>
          </header>

          <div className="flex h-11 shrink-0 items-center gap-2 px-5 text-[12.5px] text-black/55">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {selected ? (
                <>
                  <ActionButton label={t("finder.rename")} disabled={!sel.canEdit} onClick={() => setRenaming(selected)} action="rename" />
                  {sel.canShare && (
                    <ActionButton label={t("finder.share")} onClick={() => void shareFolder(selected)} action="share" />
                  )}
                  <ActionButton label={t("finder.delete")} disabled={!sel.canDelete} onClick={() => deleteItem(selected)} action="delete" danger />
                </>
              ) : (
                <span>{t("finder.count", { count: shownFolders.length + shownBoards.length })}</span>
              )}
            </div>
            {!(nav === "recent" && location === null && !searching) && (
              <select
                aria-label={t("finder.sort")}
                data-finder-sort
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                className="h-7 cursor-pointer rounded-md bg-transparent px-1 text-[12.5px] text-black/60 outline-none hover:bg-black/[0.05]"
              >
                <option value="recent">{t("finder.sortRecent")}</option>
                <option value="name">{t("finder.sortName")}</option>
              </select>
            )}
            <div className="flex overflow-hidden rounded-md border border-black/10">
              <LayoutButton label={t("finder.grid")} active={layout === "grid"} onClick={() => setLayout("grid")}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="3" width="8" height="8" rx="1.5" /><rect x="3" y="13" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /></svg>
              </LayoutButton>
              <LayoutButton label={t("finder.list")} active={layout === "list"} onClick={() => setLayout("list")}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
              </LayoutButton>
            </div>
          </div>

          <div
            role="listbox"
            aria-label={title}
            data-finder-items
            data-finder-layout={layout}
            {...(areaTarget !== undefined ? dropProps(areaTarget) : {})}
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelected(null);
            }}
            className={[
              "min-h-0 flex-1 overflow-y-auto px-5 pb-5 data-[drop-target=true]:bg-accent-blue/[0.06]",
              layout === "grid" ? "grid content-start gap-x-4 gap-y-5 pt-1" : "flex flex-col pt-1",
            ].join(" ")}
            style={layout === "grid" ? { gridTemplateColumns: "repeat(auto-fill, minmax(176px, 1fr))" } : undefined}
          >
            {shownFolders.map((f) => renderItem({ kind: "folder", id: f.id }))}
            {shownBoards.map((b) => renderItem({ kind: "board", id: b.id }))}
            {shownFolders.length + shownBoards.length === 0 && (
              searching ? (
                <div className="col-span-full pt-14">
                  <MoleNotice pose="search" line={t("finder.noResults")} body={t("finder.noResultsBody")} />
                </div>
              ) : (
                <p className="col-span-full pt-20 text-center text-[13px] text-text-muted">{t("finder.empty")}</p>
              )
            )}
          </div>
          {notice && (
            <div
              role="status"
              data-finder-notice
              className="flex shrink-0 items-center gap-2 border-t border-black/[0.06] px-5 py-2 text-[12px] text-black/65"
            >
              <span className="min-w-0 flex-1 truncate">{notice}</span>
              <button type="button" aria-label="dismiss" onClick={() => setNotice(null)} className="text-black/40">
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

/** 폴더 카드 미리보기 — 안의 캔버스 넷까지 작게, 없으면 폴더 아이콘. */
function FolderThumb({ boards }: { boards: readonly FinderBoard[] }) {
  const four = boards.slice(0, 4);
  if (four.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#f4f4f2]">
        <FolderGlyph />
      </div>
    );
  }
  return (
    <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-1.5 bg-[#f4f4f2] p-2">
      {four.map((b) => (
        <div key={b.id} className="overflow-hidden rounded">
          <BoardThumb boardId={b.id} wallMaterial={b.wallMaterial} system={b.id === SYSTEM_BOARD_ID || b.isSystem} />
        </div>
      ))}
    </div>
  );
}

const FinderCard = ({
  item,
  layout,
  name,
  sub,
  badge,
  glyph,
  thumb,
  selected,
  renaming,
  onSelect,
  onOpen,
  onRename,
  onCancelRename,
  drag,
  drop,
  ...trigger
}: {
  item: FinderItem;
  layout: Layout;
  name: string;
  sub: string;
  badge?: string;
  glyph: React.ReactNode;
  thumb: React.ReactNode;
  selected: boolean;
  renaming: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onRename: (name: string) => void;
  onCancelRename: () => void;
  drag?: Record<string, unknown>;
  drop?: Record<string, unknown>;
} & React.HTMLAttributes<HTMLDivElement>) => {
  // finder-folders N8: 캔버스 카드를 끌어 이 캔버스 위에 떨구면 그 캔버스로 옮긴다.
  const canvasDrop = useWorkspace((s) => item.kind === "board" && s.dropTargetCanvasId === item.id);
  const label = renaming ? (
    <RenameInput initial={name} onCommit={onRename} onCancel={onCancelRename} />
  ) : (
    <span className="block truncate text-[13px] font-semibold text-[#1e1e1e]">{name}</span>
  );
  return (
    <div
      {...trigger}
      role="option"
      aria-selected={selected}
      aria-label={name}
      data-finder-item={`${item.kind}:${item.id}`}
      data-canvas-drop-board-id={item.kind === "board" ? item.id : undefined}
      data-canvas-drop={canvasDrop ? "true" : undefined}
      {...drag}
      {...drop}
      onContextMenu={(e) => {
        onSelect();
        trigger.onContextMenu?.(e);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!renaming) onOpen();
      }}
      className={
        layout === "grid"
          ? "group flex cursor-default flex-col gap-2 rounded-xl p-1 data-[drop-target=true]:bg-accent-blue/15 data-[canvas-drop=true]:bg-accent-blue/15"
          : [
              "group flex h-11 cursor-default items-center gap-3 rounded-md px-2",
              selected ? "bg-accent-blue/10" : "hover:bg-black/[0.03]",
              "data-[drop-target=true]:bg-accent-blue/15 data-[canvas-drop=true]:bg-accent-blue/15",
            ].join(" ")
      }
    >
      {layout === "grid" ? (
        <>
          <div
            className={[
              "aspect-[16/10] overflow-hidden rounded-lg transition-shadow",
              selected
                ? "shadow-[0_0_0_2px_var(--color-accent-blue)]"
                : "shadow-[0_0_0_1px_rgba(0,0,0,0.09)] group-hover:shadow-[0_0_0_1px_rgba(0,0,0,0.2)]",
            ].join(" ")}
          >
            {thumb}
          </div>
          <div className="flex min-w-0 items-start gap-2 px-0.5">
            <span className="mt-0.5 shrink-0">{glyph}</span>
            <div className="min-w-0 flex-1">
              {label}
              <span className="mt-0.5 flex items-center gap-1 truncate text-[11.5px] text-black/45">
                {sub}
                {badge && <SharedBadge label={badge} />}
              </span>
            </div>
          </div>
        </>
      ) : (
        <>
          <span className="shrink-0">{glyph}</span>
          <div className="min-w-0 flex-1">{label}</div>
          <span className="flex shrink-0 items-center gap-1 text-[12px] text-black/45">
            {sub}
            {badge && <SharedBadge label={badge} />}
          </span>
        </>
      )}
    </div>
  );
};

function MenuItem({ children, danger, onSelect }: { children: React.ReactNode; danger?: boolean; onSelect: () => void }) {
  return (
    <ContextMenu.Item
      onSelect={onSelect}
      className={`flex h-8 cursor-default items-center rounded-md px-2 outline-none data-[highlighted]:bg-accent-blue data-[highlighted]:text-white ${danger ? "text-red-600" : ""}`}
    >
      {children}
    </ContextMenu.Item>
  );
}

function ActionButton({
  label,
  disabled,
  onClick,
  action,
  danger,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  action: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      data-finder-action={action}
      className={`h-7 rounded-md px-2 text-[12.5px] font-semibold hover:bg-black/[0.05] disabled:opacity-35 disabled:hover:bg-transparent ${danger ? "text-red-600" : "text-[#1e1e1e]"}`}
    >
      {label}
    </button>
  );
}

function LayoutButton({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={`flex h-7 w-8 items-center justify-center ${active ? "bg-black/[0.07] text-[#1e1e1e]" : "text-black/45 hover:bg-black/[0.04]"}`}
    >
      {children}
    </button>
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
      className="w-full rounded border border-accent-blue bg-white px-1 text-[13px] font-semibold text-[#1e1e1e] outline-none"
    />
  );
}

const icon = { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, "aria-hidden": true } as const;
function ClockIcon() {
  return <svg {...icon}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
}
function SquareIcon() {
  return <svg {...icon}><rect x="4" y="4" width="16" height="16" rx="3" /></svg>;
}
function PeopleIcon() {
  return <svg {...icon}><circle cx="9" cy="9" r="3.5" /><circle cx="17" cy="11" r="2.5" /><path d="M3 20c0-3.5 3-5.5 6-5.5s6 2 6 5.5M15 15.5c3 0 6 1.5 6 4.5" /></svg>;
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
