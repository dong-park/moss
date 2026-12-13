"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/i18n/Provider";
import { useAuth } from "@/state/auth";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { sharedFolderOf } from "@/state/folders";
import { absoluteInviteUrl, buildInvitePath } from "@/state/share";
import { useShare } from "@/state/share/store";
import { canEditCanvas } from "@/state/canvasEdit";
import { systemBoardName } from "@/state/systemBoardName";
import { useWorkspace } from "@/state/workspace";
import { isCommitEnter } from "@/components/workspace/ime";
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
import { FolderDeleteDialog, messageOf } from "./FinderWindow";
import { CanvasGlyph, FolderGlyph, SharedBadge } from "./glyphs";

/**
 * finder-folders N10: 좁은 화면의 Finder(설계 `spec/finder-folders.md` 「모바일」).
 *
 * - 화면 전체를 덮는 목록이다. 사이드바 트리 대신 폴더를 누르면 한 단계씩 들어가고, 위 ‹ 로 나온다(iOS 파일 앱).
 * - root 에는 「공유받은 폴더」와 「위치」(내 root) 두 칸이 위아래로 있다.
 * - 캔버스를 누르면 그 캔버스를 열고 Finder 를 닫는다.
 * - 끌어 놓기 대신 길게 눌러(또는 ⋯) 「열기·이름 바꾸기·옮기기…·폴더 공유·삭제」를 고른다.
 *   「옮기기…」는 폴더 고르기 화면을 띄운다(`FolderPicker`).
 */

const LONG_PRESS_MS = 500;
const MOVE_SLOP = 10;

/** Finder 가 보는 폴더·캔버스 목록. 기본 캔버스 행이 아직 없어도(첫 실행) root 에 보인다. */
export function useFinderData(): FinderData {
  const folders = useWorkspace((s) => s.folders);
  const storeBoards = useWorkspace((s) => s.boards);
  const byBoard = useShare((s) => s.byBoard);
  const boards = useMemo<FinderBoard[]>(() => {
    if (storeBoards.some((b) => b.id === SYSTEM_BOARD_ID)) return storeBoards;
    return [{ id: SYSTEM_BOARD_ID, name: "", isSystem: true, folderId: null }, ...storeBoards];
  }, [storeBoards]);
  return useMemo<FinderData>(
    () => ({ folders, boards, isOwnBoard: (id) => byBoard[id]?.role === "owner" }),
    [folders, boards, byBoard],
  );
}

export function useBoardLabel(data: FinderData) {
  const t = useT();
  return useCallback(
    (b: FinderBoard) => {
      if (b.id === SYSTEM_BOARD_ID || b.isSystem) return systemBoardName(data.boards, t);
      return b.name.trim() === "" ? t("workspace.boardPicker.unnamed") : b.name;
    },
    [data.boards, t],
  );
}

const isSystemBoard = (b: FinderBoard) => b.id === SYSTEM_BOARD_ID || !!b.isSystem;

export function MobileFinder() {
  const t = useT();
  const closeFinder = useFinder((s) => s.closeFinder);
  const data = useFinderData();
  const { folders, boards } = data;
  const boardLabel = useBoardLabel(data);

  /** 지금 폴더. null 이면 root. 지워졌으면 root 로 본다. */
  // N11: 폴더 초대를 받고 열면 그 폴더에서 시작한다(openFinderAt). 받아 오기 전이면 root 로 보이다가 생기면 그 폴더다.
  const [picked, setLocation] = useState<string | null>(() => useFinder.getState().startFolder);
  useEffect(() => {
    if (useFinder.getState().startFolder !== null) useFinder.setState({ startFolder: null });
  }, []);
  const location = picked !== null && folders.some((f) => f.id === picked) ? picked : null;
  const [menuFor, setMenuFor] = useState<FinderItem | null>(null);
  const [moving, setMoving] = useState<FinderItem | null>(null);
  const [renaming, setRenaming] = useState<FinderItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteFolderId, setDeleteFolderId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sheetRef.current?.focus({ preventScroll: true });
  }, []);

  const go = (folderId: string | null) => {
    setLocation(folderId);
    setMenuFor(null);
    setRenaming(null);
  };

  const fail = (err: unknown) => setNotice(t("finder.actionFailed", { reason: messageOf(err) }));

  const openItem = (item: FinderItem) => {
    if (item.kind === "folder") {
      go(item.id);
      return;
    }
    closeFinder();
    void useWorkspace.getState().navigateToBoard(item.id);
  };

  const moveTo = async (item: FinderItem, target: string | null) => {
    setMoving(null);
    if (!canDropOn(data, item, target)) return;
    const ws = useWorkspace.getState();
    try {
      if (item.kind === "folder") await ws.moveFolder(item.id, target);
      else await ws.moveBoardToFolder(item.id, target);
      setNotice(null);
    } catch (err) {
      setNotice(t("finder.moveFailed", { reason: messageOf(err) }));
    }
  };

  const newFolder = async () => {
    setCreateOpen(false);
    try {
      const id = await useWorkspace.getState().createFolder(t("finder.newFolderName"), location);
      setRenaming({ kind: "folder", id });
    } catch (err) {
      fail(err);
    }
  };

  const newCanvas = async () => {
    setCreateOpen(false);
    const before = new Set(useWorkspace.getState().boards.map((b) => b.id));
    try {
      const id = await useWorkspace
        .getState()
        .createBoard(t("finder.newCanvasName"), { folderId: location, navigate: false });
      if (before.has(id)) return;
      setRenaming({ kind: "board", id });
    } catch (err) {
      fail(err);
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
      fail(err);
    }
  };

  /** 메뉴에 무엇을 보일지 — 데스크톱 창의 도구 막대와 같은 규칙. */
  const abilities = (item: FinderItem) => {
    const folder = item.kind === "folder" ? folders.find((f) => f.id === item.id) : undefined;
    const board = item.kind === "board" ? boards.find((b) => b.id === item.id) : undefined;
    const system = !!board && isSystemBoard(board);
    const receivedTop =
      (!!folder && !!folder.remote && !folder.parentFolderId) ||
      (!!board && isReceivedBoard(data, board) && !isReceivedFolder(data, board.folderId ?? ""));
    const canEdit = !receivedTop;
    return {
      rename: canEdit,
      delete: canEdit && !system,
      move: !system && !(!!board && receivedTop),
      share:
        !!folder && !folder.remote && !isReceivedFolder(data, folder.id) && !sharedFolderOf(folders, folder.parentFolderId),
      name: folder?.name ?? (board ? boardLabel(board) : ""),
    };
  };

  const share = async (folderId: string) => {
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return;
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

  const remove = (item: FinderItem) => {
    if (item.kind === "folder") setDeleteFolderId(item.id);
    else useWorkspace.getState().openDeleteDialog(item.id);
  };

  const path = folderPath(data, location);
  const current = path[path.length - 1];
  const parent = path.length >= 2 ? path[path.length - 2] : undefined;
  const title = current?.name ?? t("finder.root");
  const backLabel = parent?.name ?? t("finder.root");
  const here = childrenOf(data, location);
  const received = location === null ? receivedTops(data) : { folders: [], boards: [] };

  const renderFolder = (f: FinderFolder) => {
    const item: FinderItem = { kind: "folder", id: f.id };
    return (
      <FinderRow
        key={`f:${f.id}`}
        item={item}
        name={f.name}
        sub={f.remote && !f.parentFolderId && f.share?.ownerName ? f.share.ownerName : t("finder.items", { count: itemCount(data, f.id) })}
        badge={f.share && !f.remote ? t("finder.sharedBadge") : undefined}
        icon={<FolderGlyph small />}
        chevron
        renaming={renaming?.kind === "folder" && renaming.id === f.id}
        onOpen={() => openItem(item)}
        onMenu={() => setMenuFor(item)}
        onRename={(name) => void commitRename(item, name)}
        onCancelRename={() => setRenaming(null)}
      />
    );
  };
  const renderBoard = (b: FinderBoard) => {
    const item: FinderItem = { kind: "board", id: b.id };
    const system = isSystemBoard(b);
    return (
      <FinderRow
        key={`b:${b.id}`}
        item={item}
        name={boardLabel(b)}
        sub={system ? t("finder.defaultCanvas") : t("finder.canvas")}
        icon={<CanvasGlyph small system={system} />}
        renaming={renaming?.kind === "board" && renaming.id === b.id}
        onOpen={() => openItem(item)}
        onMenu={() => setMenuFor(item)}
        onRename={(name) => void commitRename(item, name)}
        onCancelRename={() => setRenaming(null)}
      />
    );
  };

  const menu = menuFor ? abilities(menuFor) : null;

  return (
    <div
      ref={sheetRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("finder.title")}
      data-finder-window
      data-finder-mobile="true"
      data-canvas-control="finder"
      tabIndex={-1}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !renaming) {
          if (menuFor) setMenuFor(null);
          else closeFinder();
        }
      }}
      onWheel={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed inset-0 z-[41] flex flex-col bg-bg text-text outline-none [-webkit-touch-callout:none] select-none"
      style={{ paddingTop: "env(safe-area-inset-top, 0px)", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <SheetHeader
        back={location !== null ? { label: backLabel, onClick: () => go(parent?.id ?? null), aria: t("finder.mobile.backTo", { name: backLabel }) } : undefined}
        title={title}
        right={
          <>
            <button
              type="button"
              aria-label={t("finder.mobile.create")}
              aria-haspopup="menu"
              onClick={() => setCreateOpen(true)}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-2xl text-accent-blue"
            >
              +
            </button>
            <button
              type="button"
              onClick={closeFinder}
              data-finder-close
              className="flex h-11 items-center rounded-lg px-2 text-[15px] font-semibold text-accent-blue"
            >
              {t("finder.close")}
            </button>
          </>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6" data-finder-items>
        {location === null && received.folders.length + received.boards.length > 0 && (
          <Section label={t("finder.shared")}>
            {received.folders.map(renderFolder)}
            {received.boards.map(renderBoard)}
          </Section>
        )}
        <Section label={location === null ? t("finder.locations") : undefined}>
          {here.folders.map(renderFolder)}
          {here.boards.map(renderBoard)}
          {here.folders.length + here.boards.length === 0 && (
            <li className="px-4 py-10 text-center text-[14px] text-text-muted">{t("finder.empty")}</li>
          )}
        </Section>
      </div>

      {notice && (
        <div role="status" data-finder-notice className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-3 text-[13px] text-text-muted">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" aria-label="dismiss" onClick={() => setNotice(null)} className="h-8 w-8 text-text-soft">
            ×
          </button>
        </div>
      )}

      {menuFor && menu && (
        <ActionSheet label={menu.name} onClose={() => setMenuFor(null)}>
          <ActionItem onSelect={() => { setMenuFor(null); openItem(menuFor); }}>{t("finder.mobile.open")}</ActionItem>
          {menu.rename && <ActionItem onSelect={() => { setMenuFor(null); setRenaming(menuFor); }}>{t("finder.rename")}</ActionItem>}
          {menu.move && <ActionItem strong onSelect={() => { setMenuFor(null); setMoving(menuFor); }}>{t("finder.mobile.move")}</ActionItem>}
          {menu.share && <ActionItem onSelect={() => { setMenuFor(null); void share(menuFor.id); }}>{t("finder.share")}</ActionItem>}
          {menu.delete && <ActionItem danger onSelect={() => { setMenuFor(null); remove(menuFor); }}>{t("finder.delete")}</ActionItem>}
        </ActionSheet>
      )}

      {createOpen && (
        <ActionSheet label={t("finder.mobile.create")} onClose={() => setCreateOpen(false)}>
          <ActionItem onSelect={() => void newFolder()}>{t("finder.newFolder")}</ActionItem>
          <ActionItem onSelect={() => void newCanvas()}>{t("finder.newCanvas")}</ActionItem>
        </ActionSheet>
      )}

      {moving && (
        <FolderPicker
          mode="folder"
          data={data}
          item={moving}
          start={location}
          onCancel={() => setMoving(null)}
          onPickFolder={(target) => void moveTo(moving, target)}
        />
      )}

      <FolderDeleteDialog
        folder={deleteFolderId ? folders.find((f) => f.id === deleteFolderId) ?? null : null}
        onClose={() => setDeleteFolderId(null)}
        onConfirm={async (id) => {
          setDeleteFolderId(null);
          try {
            await useWorkspace.getState().removeFolderWithUndo(id);
          } catch (err) {
            fail(err);
          }
        }}
      />
    </div>
  );
}

/* ─────────── 폴더·캔버스 고르기 ─────────── */

type PickerProps =
  | {
      /** 항목을 옮길 폴더를 고른다. 폴더만 보이고 아래 「여기로 옮기기」로 정한다. */
      mode: "folder";
      data: FinderData;
      item: FinderItem;
      start: string | null;
      onCancel: () => void;
      onPickFolder: (folderId: string | null) => void;
    }
  | {
      /** 카드를 보낼 캔버스를 고른다. 폴더로 들어가 캔버스를 누르면 정해진다. */
      mode: "canvas";
      data: FinderData;
      currentBoardId: string;
      start: string | null;
      onCancel: () => void;
      onPickCanvas: (boardId: string) => void;
    };

/**
 * 화면 전체를 덮는 폴더 고르기. Finder 「옮기기…」와 카드 메뉴 「다른 캔버스로 옮기기」가 같이 쓴다.
 * 문서 끝에 포털로 붙는다 — 카드 도구 막대 안에서 열어도 캔버스 위를 덮는다.
 */
export function FolderPicker(props: PickerProps) {
  const t = useT();
  const { data, mode } = props;
  const boardLabel = useBoardLabel(data);
  // moss/140: 공유 역할이 바뀌면 보기 전용 표시를 다시 그린다.
  useShare((s) => s.byBoard);
  const [picked, setLocation] = useState<string | null>(() =>
    props.start !== null && data.folders.some((f) => f.id === props.start) ? props.start : null,
  );
  const location = picked !== null && data.folders.some((f) => f.id === picked) ? picked : null;
  const path = folderPath(data, location);
  const parent = path.length >= 2 ? path[path.length - 2] : undefined;
  const title = path[path.length - 1]?.name ?? t("finder.root");
  const backLabel = parent?.name ?? t("finder.root");
  const here = childrenOf(data, location);
  const received = location === null ? receivedTops(data) : { folders: [], boards: [] };

  /** 폴더 모드: 옮기는 폴더 자신과 그 아래로는 들어가지 않는다. */
  const blockedFolder = (f: FinderFolder) =>
    mode === "folder" && props.item.kind === "folder" && folderPath(data, f.id).some((p) => p.id === props.item.id);

  const folderRow = (f: FinderFolder) => (
    <li key={`f:${f.id}`}>
      <button
        type="button"
        aria-label={`${f.name} ${t("finder.items", { count: itemCount(data, f.id) })}`}
        disabled={blockedFolder(f)}
        onClick={() => setLocation(f.id)}
        className="flex min-h-14 w-full items-center gap-3 px-4 text-left active:bg-panel disabled:opacity-35"
      >
        <FolderGlyph small />
        <span className="min-w-0 flex-1 truncate text-[16px]">{f.name}</span>
        <span aria-hidden className="text-xl text-text-soft">›</span>
      </button>
    </li>
  );
  const boardRow = (b: FinderBoard) => {
    if (mode !== "canvas") return null;
    const here = b.id === props.currentBoardId;
    // moss/140: 출발이나 도착이 보기 전용이면 고를 수 없다.
    const viewOnly = !here && (!canEditCanvas(b.id) || !canEditCanvas(props.currentBoardId));
    return (
      <li key={`b:${b.id}`}>
        <button
          type="button"
          aria-label={boardLabel(b)}
          disabled={here || viewOnly}
          data-view-only={viewOnly ? "true" : undefined}
          onClick={() => props.onPickCanvas(b.id)}
          className="flex min-h-14 w-full items-center gap-3 px-4 text-left active:bg-panel disabled:opacity-35"
        >
          <CanvasGlyph small system={isSystemBoard(b)} />
          <span className="min-w-0 flex-1 truncate text-[16px]">{boardLabel(b)}</span>
          {here && <span className="shrink-0 text-[12px] text-text-muted">{t("finder.mobile.currentCanvas")}</span>}
          {viewOnly && <span className="shrink-0 text-[12px] text-text-muted">{t("workspace.canvasMove.viewOnlyShort")}</span>}
        </button>
      </li>
    );
  };

  const canMoveHere = mode === "folder" && canDropOn(data, props.item, location);
  const heading = mode === "folder" ? t("finder.mobile.moveTitle") : t("finder.mobile.toCanvasTitle");
  const empty =
    here.folders.length + (mode === "canvas" ? here.boards.length : 0) + received.folders.length +
      (mode === "canvas" ? received.boards.length : 0) ===
    0;

  const body = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      data-folder-picker={mode}
      data-canvas-control="finder"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") props.onCancel();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      className="fixed inset-0 z-[var(--z-modal)] flex flex-col bg-bg text-text select-none"
      style={{ paddingTop: "env(safe-area-inset-top, 0px)", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <p className="shrink-0 pt-3 text-center text-[13px] font-semibold text-text-muted">{heading}</p>
      <SheetHeader
        back={location !== null ? { label: backLabel, onClick: () => setLocation(parent?.id ?? null), aria: t("finder.mobile.backTo", { name: backLabel }) } : undefined}
        title={title}
        right={
          <button type="button" onClick={props.onCancel} className="flex h-11 items-center rounded-lg px-2 text-[15px] text-accent-blue">
            {t("finder.deleteCancel")}
          </button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {location === null && received.folders.length + (mode === "canvas" ? received.boards.length : 0) > 0 && (
          <Section label={t("finder.shared")}>
            {received.folders.map(folderRow)}
            {received.boards.map(boardRow)}
          </Section>
        )}
        <Section label={location === null ? t("finder.locations") : undefined}>
          {here.folders.map(folderRow)}
          {here.boards.map(boardRow)}
          {empty && <li className="px-4 py-10 text-center text-[14px] text-text-muted">{t("finder.empty")}</li>}
        </Section>
      </div>
      {mode === "folder" && (
        <div className="shrink-0 border-t border-border p-3">
          <button
            type="button"
            disabled={!canMoveHere}
            onClick={() => props.onPickFolder(location)}
            className="h-12 w-full rounded-xl bg-accent-blue text-[16px] font-semibold text-white disabled:opacity-35"
          >
            {t("finder.mobile.moveHere")}
          </button>
        </div>
      )}
    </div>
  );
  return typeof document === "undefined" ? body : createPortal(body, document.body);
}

/* ─────────── 조각 ─────────── */

function SheetHeader({
  back,
  title,
  right,
}: {
  back?: { label: string; aria: string; onClick: () => void };
  title: string;
  right: React.ReactNode;
}) {
  return (
    <header className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 border-b border-border px-2">
      <div className="min-w-0">
        {back && (
          <button
            type="button"
            aria-label={back.aria}
            onClick={back.onClick}
            className="flex h-11 max-w-full items-center gap-0.5 rounded-lg pl-1 pr-2 text-[16px] text-accent-blue"
          >
            <span aria-hidden className="text-2xl leading-none">‹</span>
            <span className="truncate">{back.label}</span>
          </button>
        )}
      </div>
      <h2 data-finder-title className="max-w-[45vw] truncate text-center text-[17px] font-semibold">
        {title}
      </h2>
      <div className="flex min-w-0 items-center justify-end">{right}</div>
    </header>
  );
}

function Section({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <section className="pt-3">
      {label && <h3 className="px-4 pb-1 text-[13px] font-semibold text-text-muted">{label}</h3>}
      <ul className="divide-y divide-border border-y border-border">{children}</ul>
    </section>
  );
}

/** 목록 한 줄. 누르면 열고, 길게 누르거나 ⋯ 를 누르면 메뉴를 연다. */
function FinderRow({
  item,
  name,
  sub,
  badge,
  icon,
  chevron,
  renaming,
  onOpen,
  onMenu,
  onRename,
  onCancelRename,
}: {
  item: FinderItem;
  name: string;
  sub: string;
  badge?: string;
  icon: React.ReactNode;
  chevron?: boolean;
  renaming: boolean;
  onOpen: () => void;
  onMenu: () => void;
  onRename: (name: string) => void;
  onCancelRename: () => void;
}) {
  const t = useT();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  /** 길게 눌러 메뉴를 열었으면 뒤따르는 click 으로 열지 않는다. */
  const fired = useRef(false);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  useEffect(() => cancel, []);

  if (renaming) {
    return (
      <li className="flex min-h-14 items-center gap-3 px-4">
        {icon}
        <RowRenameInput initial={name} onCommit={onRename} onCancel={onCancelRename} />
      </li>
    );
  }
  return (
    <li className="flex items-center" data-finder-item={`${item.kind}:${item.id}`}>
      <button
        type="button"
        aria-label={`${name} ${sub}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          fired.current = false;
          start.current = { x: e.clientX, y: e.clientY };
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            timer.current = null;
            fired.current = true;
            navigator.vibrate?.(10);
            onMenu();
          }, LONG_PRESS_MS);
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_SLOP) cancel();
        }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onContextMenu={(e) => {
          // 안드로이드·마우스 우클릭의 길게 누르기 — 브라우저 메뉴 대신 우리 메뉴.
          e.preventDefault();
          cancel();
          if (!fired.current) onMenu();
          fired.current = true;
        }}
        onClick={() => {
          if (fired.current) {
            fired.current = false;
            return;
          }
          onOpen();
        }}
        className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left active:bg-panel [-webkit-touch-callout:none]"
      >
        <span className="flex w-6 shrink-0 justify-center">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[16px]">{name}</span>
            {badge && <SharedBadge label={badge} />}
          </span>
          <span className="truncate text-[12px] text-text-muted">{sub}</span>
        </span>
        {chevron && <span aria-hidden className="text-xl text-text-soft">›</span>}
      </button>
      <button
        type="button"
        aria-label={t("finder.mobile.more", { name })}
        aria-haspopup="menu"
        onClick={onMenu}
        className="flex h-14 w-12 shrink-0 items-center justify-center text-lg text-text-soft"
      >
        ⋯
      </button>
    </li>
  );
}

function RowRenameInput({ initial, onCommit, onCancel }: { initial: string; onCommit: (name: string) => void; onCancel: () => void }) {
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
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isCommitEnter(e)) commit();
        else if (e.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      className="h-10 min-w-0 flex-1 rounded-lg border border-accent-blue bg-bg px-2 text-[16px] text-text outline-none"
    />
  );
}

/** 아래에서 올라오는 메뉴(iOS 동작 시트). 바깥을 누르면 닫힌다. */
function ActionSheet({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const t = useT();
  // 길게 눌러 열면 손가락을 뗄 때의 click 이 방금 덮인 바탕에 떨어진다 — 바탕에서 눌렀다 뗄 때만 닫는다.
  // 메뉴 항목도 같다 — 연 뒤 새로 누른 것만 받는다(키보드 click 은 detail 0 이라 받는다).
  const downOnBackdrop = useRef(false);
  const armed = useRef(false);
  return (
    <div
      className="fixed inset-0 z-[var(--z-overlay)] flex flex-col justify-end bg-black/30"
      onPointerDownCapture={() => {
        armed.current = true;
      }}
      onClickCapture={(e) => {
        if (!armed.current && e.detail !== 0) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnBackdrop.current) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div
        role="menu"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        className="mx-2 mb-2 overflow-hidden rounded-2xl bg-bg shadow-card-lift"
        style={{ marginBottom: "calc(8px + env(safe-area-inset-bottom, 0px))" }}
      >
        <p className="truncate border-b border-border px-4 py-2.5 text-center text-[13px] text-text-muted">{label}</p>
        <div className="divide-y divide-border">{children}</div>
        <button
          type="button"
          onClick={onClose}
          className="h-14 w-full border-t-8 border-panel text-[17px] font-semibold text-accent-blue"
        >
          {t("finder.deleteCancel")}
        </button>
      </div>
    </div>
  );
}

function ActionItem({
  onSelect,
  strong,
  danger,
  children,
}: {
  onSelect: () => void;
  strong?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className={`flex h-14 w-full items-center px-5 text-left text-[17px] active:bg-panel ${strong ? "font-semibold" : ""} ${danger ? "text-red-600" : "text-text"}`}
    >
      {children}
    </button>
  );
}
