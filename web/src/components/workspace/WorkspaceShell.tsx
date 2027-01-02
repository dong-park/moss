"use client";

import { FinderWindow } from "@/components/finder/FinderWindow";
import { takeFinderOpenRequest, useFinder } from "@/components/finder/finderStore";
import { FolderUndoToast } from "@/components/finder/FolderUndoToast";
import { MobileFinderButton } from "@/components/finder/MobileFinderButton";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { SaveFeedback } from "./SaveFeedback";
import { useCoarsePointer } from "./useCoarsePointer";
import { useCompactControls } from "./useCompactControls";
import { Canvas } from "@/components/workspace/Canvas";
import { MemoTable } from "@/components/workspace/table/MemoTable";
import { ViewToggle } from "@/components/workspace/table/ViewToggle";
import { CanvasTabs } from "@/components/workspace/CanvasTabs";
import { loadTabs } from "@/state/canvasTabs";
import { MemoExpandDialog } from "@/components/workspace/cards/MemoExpandDialog";
import { MemoPaperCache } from "@/components/workspace/cards/_shared/memoPaper";
import { BoardDeleteDialog } from "@/components/workspace/BoardDeleteDialog";
import { BoardUndoToast } from "@/components/workspace/BoardUndoToast";
import { MemberDeleteConfirmDialog } from "@/components/workspace/MemberDeleteConfirmDialog";
import { Dock } from "@/components/workspace/Dock";
import { SimpleModeToggle } from "@/components/workspace/SimpleModeToggle";
import { TabletUndoButton } from "@/components/workspace/TabletUndoButton";
import { DockDragPreview } from "@/components/workspace/DockDragPreview";
import { ShortcutsBinder } from "@/components/workspace/ShortcutsBinder";
import { AICallPreview } from "@/components/privacy/AICallPreview";
import { SignalsPanel } from "@/components/signals/SignalsPanel";
import { ExportModal } from "@/components/export/ExportModal";
import { ImportDialog } from "@/components/export/ImportDialog";
import { AuthBootstrap } from "@/components/auth/AuthBootstrap";
import { AuthSessionOverlay } from "@/components/auth/SessionExpiredCard";
import { WorkspaceGate } from "@/components/auth/WorkspaceGate";
import { CollabSession } from "@/components/collab/CollabSession";
import { ShareControlMount } from "@/components/share/ShareControlMount";
import { AccountMenu } from "@/components/auth/AccountMenu";
import { DesktopSettingsControl } from "@/components/workspace/DesktopSettingsDialog";
import { OfflineBadge } from "@/components/presence/OfflineBadge";
import { setBoardNavigator, useWorkspace } from "@/state/workspace";
import { useAuth } from "@/state/auth";
import { useCollab } from "@/state/collab";
import { useOnlineStatus } from "@/state/network";
import { boardSavePhase, useSaveFeedback } from "@/state/saveFeedback";
import { normalizeBoardId } from "@/state/boardIds";
import styles from "./canvasControls.module.css";
import {
  resolveBoardAccess,
  type BoardAccess,
} from "@/state/boardAccess";
import { BoardAccessCard } from "./BoardAccessCard";
import { BoardDocumentTitle } from "./BoardDocumentTitle";
import { StorageFailureNotice } from "./StorageFailureNotice";
import { navigateAfterMemoClose } from "./cards/memoHistory";
import {
  applyDesktopDocumentFlag,
  buildBoardUrl,
  createNoteFromDesktop,
  detectInitialDesktopMode,
  MOSS_CREATE_NOTE_EVENT,
  MOSS_OPEN_PALETTE_EVENT,
  syncDesktopUrlParam,
  type CreateNoteOptions,
} from "./desktopMode";

/** `/b/<id>` 경로에서 보드 id를 뽑는다. `/`거나 그 밖의 경로면 undefined. */
export function parseBoardId(pathname: string | null | undefined): string | undefined {
  if (!pathname) return undefined;
  const match = /^\/b\/([^/]+)\/?$/.exec(pathname);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}

/** 보드 주소(`/b/[boardId]`)를 보드 전환의 원본으로 잇는 배선 (n3 D8).
 *
 * - 스토어의 보드 전환 요청(navigateToBoard)이 오면 네이티브 history.pushState로 URL을
 *   바꾼다. Next 16은 네이티브 history 호출을 `usePathname`과 동기화하므로 RSC 왕복 없이
 *   경로가 바뀌고, 오프라인에서도 이동한다(P1). 상태 반영은 새 boardId가 내려온 뒤
 *   아래 effect가 setCurrentBoard로 한다 — 원본이 둘이 아니다.
 * - 부팅(마이그레이션)이 끝나기 전에는 열지 않는다. 이전 중 보드를 열면 빈/낡은
 *   문서를 읽는다(AC-12). 부팅이 끝나면 effect가 다시 돌아 URL의 보드를 연다.
 * - n5: URL의 보드가 로컬에 없으면 resolveBoardAccess가 먼저 판정한다. 열 수 없으면
 *   setCurrentBoard를 부르지 않고 카드로 안내한다 — 빈 보드 행을 만들지 않는다(AC-8).
 */
export function RouteBoardSync({ boardId }: { boardId: string }) {
  const bootstrapComplete = useWorkspace((s) => s.bootstrapComplete);
  const migrationPending = useWorkspace((s) => s.migrationPending);
  const [blocked, setBlocked] = useState<{
    boardId: string;
    access: Extract<BoardAccess, { kind: "not-found" | "no-access" | "offline" }>;
  } | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    setBoardNavigator((id) => {
      if (typeof window === "undefined") return;
      const target = buildBoardUrl(
        id,
        window.location.search,
        useWorkspace.getState().desktopMode,
      );
      const current = `${window.location.pathname}${window.location.search}`;
      if (current === target) return;
      navigateAfterMemoClose(() => window.history.pushState(null, "", target));
    });
    return () => setBoardNavigator(null);
  }, []);

  useEffect(() => {
    if (!bootstrapComplete || migrationPending) return;
    // 첫 보드가 열렸거나 열 수 없다고 정해졌다 — 만들기를 받는다.
    const settleFirstBoard = () => {
      if (useWorkspace.getState().firstBoardPending) useWorkspace.setState({ firstBoardPending: false });
    };
    if (useWorkspace.getState().currentBoardId === boardId) {
      // 다른 보드로 가던 중에 되돌아왔을 수 있다 — 그 전환을 취소한다.
      void useWorkspace.getState().setCurrentBoard(boardId);
      settleFirstBoard();
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const result = await resolveBoardAccess(boardId);
        if (cancelled) return;
        if (result.kind === "open" || result.kind === "shared") {
          setBlocked(null);
          await useWorkspace.getState().setCurrentBoard(boardId);
        } else {
          setBlocked({ boardId, access: result });
        }
      } finally {
        if (!cancelled) settleFirstBoard();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boardId, bootstrapComplete, migrationPending, nonce]);

  if (blocked && blocked.boardId === boardId) {
    return (
      <BoardAccessCard
        access={blocked.access}
        onRetry={() => setNonce((n) => n + 1)}
      />
    );
  }
  return null;
}

/** `/`는 화면이 아니라 갈림길이다 (D4). 마지막으로 연 보드로 replace한다.
 * 뒤로 가기에도 `/`가 남지 않는다(AC-6). 사용자 보드가 하나도 없어도 고르기 화면 없이
 * 시스템 보드(첫 벽)로 보낸다 — 처음 온 사람은 아무것도 고르지 않고 빈 벽을 만난다.
 * P1: `router.replace` 대신 네이티브 replaceState — RSC 왕복과 워크스페이스 재마운트를 없앤다.
 */
export function RootBoardRedirect() {
  const bootstrapComplete = useWorkspace((s) => s.bootstrapComplete);
  const migrationPending = useWorkspace((s) => s.migrationPending);
  const boards = useWorkspace((s) => s.boards);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!bootstrapComplete || migrationPending) return;
    // finder-folders N7: 이 기기에서 마지막으로 고른 탭이 있으면 그 캔버스, 없으면 마지막으로 연 보드.
    const savedTab = loadTabs().active;
    const last = boards.find((b) => b.id === savedTab) ?? boards[0];
    if (!last) return;
    const target = buildBoardUrl(
      last.id,
      window.location.search,
      useWorkspace.getState().desktopMode,
    );
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === target) return;
    window.history.replaceState(null, "", target);
  }, [bootstrapComplete, migrationPending, boards]);

  return null;
}

/**
 * 주소에서 보드 id를 구독한다. Next가 네이티브 history·popstate를 pathname에 반영하면
 * 그 값을 따르고, 반영이 늦거나 빠지는 환경을 위해 popstate 리스너로 `window.location`을
 * 한 번 더 읽는다(안전망). 뒤로/앞으로가 주소를 바꾸면 이 훅이 boardId를 갱신한다.
 */
export function useBoardIdFromPath(): string | undefined {
  const pathname = usePathname();
  const [lastPath, setLastPath] = useState(pathname);
  const [boardId, setBoardId] = useState(() => parseBoardId(pathname));

  // pathname이 바뀌면 렌더 중 파생 상태를 맞춘다 — effect에서 setState하지 않는다.
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setBoardId(parseBoardId(pathname));
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = () => setBoardId(parseBoardId(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return boardId;
}

/**
 * 워크스페이스 본문. `app/page.tsx`(갈림길)와 `app/b/[boardId]/page.tsx`(보드 주소)가
 * 공유한다. 보드 주소를 prop이 아니라 `usePathname`에서 파싱한다 — 네이티브 history로
 * 바뀐 경로도 서버 페이지 prop 재전달 없이 그대로 반영된다(P1, 오프라인 이동).
 * 경로에 보드 id가 없으면 `/` 갈림길(RootBoardRedirect)로 동작한다.
 * 게이트는 로그인 여부와 상관없이 캔버스를 연다 — 로그인은 공유·초대 순간에만 묻는다.
 */
export function WorkspaceShell() {
  const boardId = useBoardIdFromPath();
  const [signalsOpen, setSignalsOpen] = useState(false);
  // FEAT-memo-table-view: 캔버스 ↔ 표. 표 모드에선 Canvas·Dock·캔버스 단축키를
  // 숨긴다(spec §4 — 표에서 캔버스 단축키가 먹지 않게).
  const isCanvas = useWorkspace((s) => s.view) === "canvas";
  // first-wall n5: 저장소를 못 열면 빈 화면 대신 안내 + 다시 시도.
  const bootstrapFailed = useWorkspace((s) => s.bootstrapFailed);
  // spec/simple-mode: 간편모드면 화면 고정 UI(도구 줄·경로·독)를 그리지 않는다.
  const simpleMode = useWorkspace((s) => s.simpleMode);
  // moss/140: 탭 줄(데스크톱·모바일)과 Finder(창·화면 전체)가 같은 좁은 화면 판정을 쓴다.
  const compactControls = useCompactControls();
  // macOS 데스크톱 오버레이 모드(?desktop=1): 캔버스 투명 + 간편모드 유지 + 구석 버튼 숨김.
  const desktopMode = useWorkspace((s) => s.desktopMode);
  const currentBoardId = useWorkspace((s) => s.currentBoardId);
  const savePhase = boardSavePhase(
    useSaveFeedback((s) => s.boards[normalizeBoardId(currentBoardId)]),
  );
  const online = useOnlineStatus();
  // 폰은 접는 막대가 없어 오프라인 글자를 그대로 띄운다. 그 밖에는 계정 단추의 점으로 알린다.
  const forceExpandTopBar = savePhase === "error" || (compactControls && !online);
  const offlineDot = useCollab((s) => s.boardId !== null) && !online && !compactControls;
  // 계정 단추가 없으면(로그인 전) 펼칠 손잡이가 없으므로 접지 않는다.
  const signedIn = useAuth((s) => s.user !== null);
  const touchTopBar = useCoarsePointer() && signedIn && !compactControls;
  const topBarRef = useRef<HTMLDivElement>(null);
  const [topBarOpen, setTopBarOpen] = useState(false);
  const topBarExpanded = forceExpandTopBar || (touchTopBar && topBarOpen);
  useEffect(() => {
    if (!topBarOpen) return;
    const close = (e: PointerEvent) => {
      if (!topBarRef.current?.contains(e.target as Node)) setTopBarOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [topBarOpen]);

  // spec/simple-mode AC-1 + macOS desktop overlay:
  // `?desktop=1`(또는 사전 주입 플래그)은 데스크톱 모드 + 간편모드를 함께 켠다.
  // `?simple=1` 단독은 간편모드만 켠다.
  useEffect(() => {
    if (detectInitialDesktopMode()) {
      useWorkspace.getState().setDesktopMode(true);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("simple") === "1") useWorkspace.getState().setSimpleMode(true);
  }, []);

  // N11: 폴더 초대를 수락하고 왔으면 Finder 를 그 폴더에서 연다.
  useEffect(() => {
    const folderId = takeFinderOpenRequest();
    if (folderId) useFinder.getState().openFinderAt(folderId);
  }, []);

  // `desktopMode` 상태를 `html[data-desktop="1"]` 속성과 동기화한다.
  // 초기 마운트 직후 위 effect가 켠 값을 잠깐 지우지 않도록 최신 스토어 상태를 읽는다.
  useEffect(() => {
    applyDesktopDocumentFlag(useWorkspace.getState().desktopMode);
  }, [desktopMode]);

  useEffect(() => {
    return () => applyDesktopDocumentFlag(false);
  }, []);

  // macOS 트레이·네이티브 메뉴 연동 브리지 (`window.__mossDesktop` + `moss:create-note`).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const bridge = {
      createNote: (opts?: CreateNoteOptions) => createNoteFromDesktop(opts),
      openPalette: (opts?: CreateNoteOptions) => {
        window.dispatchEvent(
          new CustomEvent<CreateNoteOptions>(MOSS_OPEN_PALETTE_EVENT, {
            detail: opts ?? {},
          }),
        );
      },
      setDesktopMode: (enabled: boolean) => {
        useWorkspace.getState().setDesktopMode(enabled);
        applyDesktopDocumentFlag(enabled);
        syncDesktopUrlParam(enabled);
      },
      isDesktopMode: () => useWorkspace.getState().desktopMode,
    };
    window.__mossDesktop = bridge;
    const onCreateNote = (e: Event) => {
      const detail = (e as CustomEvent<CreateNoteOptions | undefined>).detail;
      createNoteFromDesktop(detail);
    };
    window.addEventListener(MOSS_CREATE_NOTE_EVENT, onCreateNote);
    return () => {
      window.removeEventListener(MOSS_CREATE_NOTE_EVENT, onCreateNote);
      if (window.__mossDesktop === bridge) {
        delete window.__mossDesktop;
      }
    };
  }, []);

  return (
    // FEAT-sticky-redesign n8: 사이드바 DOM 제거 — 캔버스가 화면 왼쪽 끝부터 시작한다(AC-1).
    <main className="grid h-dvh w-screen grid-cols-1 grid-rows-1">
      {/* 세션 복원은 게이트 밖에서 항상 돈다. 로그인은 공유할 때만 묻는다. */}
      <AuthBootstrap />
      <WorkspaceGate>
        {bootstrapFailed ? (
          <StorageFailureNotice />
        ) : boardId ? (
          <>
            <RouteBoardSync boardId={boardId} />
            <BoardDocumentTitle boardId={boardId} />
            <div className={isCanvas ? "contents" : "flex min-h-0 flex-col"}>
              {!simpleMode && (
                <div
                  ref={topBarRef}
                  data-workspace-editor-header
                  data-testid="workspace-controls"
                  data-expanded={isCanvas ? (topBarExpanded ? "true" : "false") : undefined}
                  data-touch={isCanvas && touchTopBar ? "true" : undefined}
                  data-offline={isCanvas && offlineDot ? "true" : undefined}
                  onKeyUp={(e) => {
                    if (e.key === "Tab" && touchTopBar) setTopBarOpen(true);
                  }}
                  data-compact={isCanvas && compactControls ? "true" : undefined}
                  className={
                    isCanvas
                      ? `fixed top-3 right-3 z-[var(--z-panel)] max-w-[calc(100vw-24px)] ${styles.topBar}`
                      : "flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-border p-3 [&_button]:min-h-11 [&_button]:min-w-11"
                  }
                >
                  <SaveFeedback compactSaved />
                  <OfflineBadge />
                  <ShareControlMount />
                  <ViewToggle />
                  <AccountMenu
                    onReveal={
                      isCanvas && touchTopBar && !topBarExpanded ? () => setTopBarOpen(true) : undefined
                    }
                  />
                </div>
              )}
              {isCanvas ? <Canvas /> : <MemoTable />}
            </div>
            <CollabSession />
            {isCanvas && (
              <>
                {/* finder-folders N7: 캔버스 탭 줄 — 좌상단 고정. 좁은 화면 탭 줄은 아래(N10).
                    moss/140: 좁은 화면 판정은 Finder 와 같은 useCompactControls 하나다(640~767px 겹침). */}
                {!simpleMode && !compactControls && (
                  <div
                    data-workspace-editor-header
                    data-testid="canvas-tabs"
                    className="fixed top-3 left-3 z-[var(--z-panel)] flex max-w-[calc(100vw-360px)]"
                  >
                    <CanvasTabs activeBoardId={boardId} />
                  </div>
                )}
                {/* 좁은 화면: 탭 줄 대신 왼쪽 위 캔버스 이름 하나. 누르면 Finder 가 열린다. */}
                {!simpleMode && compactControls && (
                  <div
                    data-workspace-editor-header
                    data-testid="canvas-tabs-mobile"
                    className="fixed top-3 left-3 z-[var(--z-panel)] flex max-w-[calc(100vw-88px)]"
                  >
                    <MobileFinderButton />
                  </div>
                )}
                {!simpleMode && (
                  <Dock
                    onSignalsClick={() => setSignalsOpen((v) => !v)}
                    signalsOpen={signalsOpen}
                  />
                )}
                <DockDragPreview />
                {/* finder-folders N6: 도크 폴더 도구·B 키가 여는 Finder 창. */}
                <FinderWindow />
                {!desktopMode && <SimpleModeToggle />}
                {!desktopMode && <TabletUndoButton />}
                <ShortcutsBinder />
              </>
            )}
            <AICallPreview />
            <SignalsPanel open={signalsOpen} onClose={() => setSignalsOpen(false)} />
            <MemoExpandDialog />
            <MemoPaperCache />
            <MemberDeleteConfirmDialog />
            {/* 탭 줄은 backdrop-filter 때문에 fixed 기준이 된다 — 확인창과 알림은 그 밖에 둔다. */}
            <BoardDeleteDialog />
            <BoardUndoToast />
            <FolderUndoToast />
            <ExportModal />
            <ImportDialog />
            <DesktopSettingsControl />
            <AuthSessionOverlay />
          </>
        ) : (
          <RootBoardRedirect />
        )}
      </WorkspaceGate>
    </main>
  );
}
