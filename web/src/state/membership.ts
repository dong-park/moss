"use client";

/**
 * FEAT-collab-auth n9 — 공유 해제·내보내기·다른 기기 (D11·D13).
 *
 * - 해제·연결 거절(4403) 신호를 받으면 편집자 기기의 로컬 사본(y-indexeddb + Dexie
 *   파생 행)을 0건으로 만들고 "공유가 끝난 보드예요"를 한 번 띄운다 (AC-13·AC-14).
 * - 소유자 기기는 보드를 남기고 혼자 쓰기(local)로 되돌린다.
 * - 로그인 직후·앱 시작 때 `GET /me/boards`로 공유 보드를 받아 목록에 추가한다(D13·AC-17).
 *   혼자 쓰는 보드는 건드리지 않는다.
 *
 * 순수 로직은 deps 주입으로 테스트하고, 실경로는 기본 deps가 Ktor·Dexie·y-indexeddb를 탄다.
 */
import { t } from "@/i18n";
import { AuthRequestError, useAuth } from "./auth";
import { uploadBoardDoc } from "./collab";
import type { BoardSummary } from "./auth/types";
import { getDB, type Board, type ServerDeleteMark } from "./db/schema";
import { useToasts } from "./notifications";
import { realShareApi, type ShareApi } from "./share/api";
import { askMemberDelete } from "./share/memberDeleteConfirm";
import { reconcileDeviceShared, useShare } from "./share/store";
import { useStorage } from "./storage";
import { isSystemBoardNote } from "./boardIds";
import {
  SYSTEM_BOARD_ID,
  __internal,
  aspectForKind,
  encodeSubcanvas,
  useWorkspace,
  widthForKind,
} from "./workspace";
import { deleteBoardDoc } from "./ydoc/activeDoc";
import { deleteNoteRecord, writeNoteRecord } from "./ydoc/writeThrough";
import { UNTRACKED_ORIGIN } from "./ydoc/origin";

export interface MembershipDeps {
  api: ShareApi;
  /** y-indexeddb 문서 삭제. 테스트는 디스크를 건드리지 않게 대체한다. */
  deleteDoc: (boardId: string) => Promise<void>;
  /**
   * 새로 공유된 파일함의 로컬 Y.Doc을 서버로 한 번 올린다 — 사용자가 열지 않아도
   * 다른 멤버가 내용을 본다 (spec/share-subboards.md).
   */
  uploadDoc: (boardId: string, accessToken: string) => Promise<void>;
  notify: (message: string) => void;
  /**
   * D9: 다른 멤버가 있는 보드를 지우기 전에 묻는다. `others`는 소유자 말고 멤버 수,
   * null이면 멤버를 확인하지 못했다. 거절하면 false.
   */
  confirmMemberDelete: (others: number | null) => Promise<boolean>;
}

const defaultDeps: MembershipDeps = {
  api: realShareApi,
  deleteDoc: (boardId) => deleteBoardDoc(boardId),
  uploadDoc: (boardId, accessToken) => uploadBoardDoc(boardId, accessToken),
  notify: (message) => {
    useToasts.getState().push({ tone: "calm", title: message });
  },
  confirmMemberDelete: (others) => askMemberDelete(others),
};

let deps: MembershipDeps = defaultDeps;

export function configureMembership(next: Partial<MembershipDeps>): void {
  deps = { ...deps, ...next };
}

export function resetMembershipDeps(): void {
  deps = defaultDeps;
  notified.clear();
  tooLargeBoards.clear();
  removing.clear();
}

/** 같은 보드의 해제 알림을 한 번만 띄운다 (AC-13 "한 번"). */
const notified = new Set<string>();

/**
 * 편집자 기기의 보드 사본을 지운다. y-indexeddb 문서 + Dexie 파생 행
 * (notes·connections·embeddings·trash·trashConnections) + board 행. 벽 획은 문서에 있어 문서와 함께 간다.
 */
export async function purgeLocalBoardCopy(boardId: string): Promise<void> {
  await deps.deleteDoc(boardId);
  const db = getDB();
  const noteIds = (await db.notes.where("boardId").equals(boardId).primaryKeys()) as string[];
  await db.transaction(
    "rw",
    [
      db.notes,
      db.connections,
      db.embeddings,
      db.trash,
      db.trashConnections,
      db.boards,
    ],
    async () => {
      if (noteIds.length > 0) {
        const incident = (await db.connections
          .where("sourceNoteId")
          .anyOf(noteIds)
          .or("targetNoteId")
          .anyOf(noteIds)
          .primaryKeys()) as string[];
        await db.connections.bulkDelete(incident);
        await db.embeddings.bulkDelete(noteIds);
        await db.notes.bulkDelete(noteIds);

        const trashed = (await db.trash.toArray())
          .filter((e) => e.note.boardId === boardId)
          .map((e) => e.id);
        if (trashed.length > 0) {
          const parked = (await db.trashConnections
            .where("sourceNoteId")
            .anyOf(trashed)
            .or("targetNoteId")
            .anyOf(trashed)
            .primaryKeys()) as string[];
          await db.trashConnections.bulkDelete(parked);
          await db.trash.bulkDelete(trashed);
        }
      }
      await db.boards.delete(boardId);
    },
  );
  await removeSystemBoardCards(boardId);
}

/** 시스템 보드에서 이 보드를 가리키는 함 카드 id들. */
async function systemBoardCardIds(boardId: string): Promise<string[]> {
  const content = encodeSubcanvas(boardId);
  return (await getDB()
    .notes.filter(
      (n) => isSystemBoardNote(n) && n.kind === "board" && n.content === content,
    )
    .primaryKeys()) as string[];
}

/**
 * 시스템 보드에서 기존 카드와 겹치지 않는 자리. (40,40)에서 카드 크기+간격만큼
 * 오른쪽 아래로 민다.
 */
async function freeSystemBoardSpot(): Promise<{ x: number; y: number }> {
  const w = widthForKind("board");
  const h = w / aspectForKind("board");
  const gap = 24;
  const taken = await getDB()
    .notes.filter(isSystemBoardNote)
    .toArray();
  // ponytail: 대각선 선형 탐색 — 카드 수백 개면 O(n²)지만 시스템 보드는 작다.
  for (let i = 0; ; i++) {
    const x = 40 + i * (w + gap);
    const y = 40 + i * (h + gap);
    const hit = taken.some(
      (n) =>
        x < n.x + (n.width || w) && n.x < x + w && y < n.y + (n.height ?? h) && n.y < y + h,
    );
    if (!hit) return { x, y };
  }
}

/**
 * 이 기기에 없던 공유 보드는 들어갈 입구가 없다 — 시스템 보드에 함 카드를 하나 만든다
 * (AC-17). 이미 있으면 만들지 않는다. 노트 행 모양은 브리지 notes.createBoard와 같다.
 */
async function ensureSystemBoardCard(boardId: string): Promise<void> {
  if ((await systemBoardCardIds(boardId)).length > 0) return;
  const { x, y } = await freeSystemBoardSpot();
  const note = await useStorage.getState().saveNote({
    id: `c-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`,
    boardId: SYSTEM_BOARD_ID,
    kind: "board",
    content: encodeSubcanvas(boardId),
    x,
    y,
    aiOptOut: false,
    rotation: 0,
  });
  // cmd-z-undo n4: 멤버십 동기화 쓰기는 기록 안 하는 origin.
  await writeNoteRecord(note, UNTRACKED_ORIGIN);
  if (useWorkspace.getState().currentBoardId === SYSTEM_BOARD_ID) {
    const card = __internal.decodeNoteToCard(note);
    useWorkspace.setState((s) => ({ cards: [...s.cards, card] }));
  }
}

async function removeSystemBoardCards(boardId: string): Promise<void> {
  const ids = await systemBoardCardIds(boardId);
  if (ids.length === 0) return;
  await getDB().notes.bulkDelete(ids);
  for (const id of ids) await deleteNoteRecord(id, SYSTEM_BOARD_ID, UNTRACKED_ORIGIN);
  const gone = new Set(ids);
  useWorkspace.setState((s) => ({ cards: s.cards.filter((c) => !gone.has(c.id)) }));
}

/** 보드를 목록에서 빼고, 보고 있던 보드면 시스템 보드로 돌린다. */
async function removeBoardFromList(boardId: string): Promise<void> {
  const ws = useWorkspace.getState();
  if (ws.currentBoardId === boardId) {
    await ws.navigateToBoard(SYSTEM_BOARD_ID);
  }
  const boards = await useStorage.getState().loadBoards();
  useWorkspace.setState({ boards });
}

/** 해제·내보내기 신호 — 사본 삭제 + 한 번 알림 (AC-13·AC-14). */
export async function handleBoardRevoked(boardId: string): Promise<void> {
  // 소유자는 자기가 해제한 보드를 잃지 않는다(AC-13) — 서버가 그 보드의 모든 연결을
  // 4403으로 끊으므로 소유자 기기도 이 신호를 받는다. 혼자 쓰는 보드로 되돌리기만 한다.
  const info = useShare.getState().byBoard[boardId];
  if (info?.role === "owner") {
    useShare.getState().forgetBoard(boardId);
    return;
  }
  // 주인을 모르는 기기 기록으로는 사본을 지우지 않는다 — 남의 계정으로 받은 신호일 수 있다.
  if (info?.unconfirmed) return;
  await purgeLocalBoardCopy(boardId);
  await removeBoardFromList(boardId);
  useShare.getState().forgetBoard(boardId);
  if (!notified.has(boardId)) {
    notified.add(boardId);
    deps.notify(t("collab.share.revoked"));
  }
}

/** 편집자가 스스로 나간다 — 서버 자격은 그대로 두고 기기 사본만 지운다. */
export async function leaveBoard(boardId: string): Promise<void> {
  await purgeLocalBoardCopy(boardId);
  await removeBoardFromList(boardId);
}

/**
 * `GET /me/boards`로 이 계정의 공유 보드를 이 기기에 연다 (D13·AC-17).
 * 로그인 안 한 기기는 네트워크 0건(AC-1), 서버에서 사라진 공유 보드는 정리한다.
 */
export async function syncMyBoards(): Promise<void> {
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return; // 로그인 안 함 — 네트워크를 부르지 않는다 (AC-1)
  }

  // 기기에 남은 공유 기록이 이 계정의 것인지 먼저 가른다 — 다른 계정의 것이면 버려서
  // 이 계정의 서버 목록에 없다고 남의 원격 사본을 지우지 않는다.
  reconcileDeviceShared(session.user.id);

  let summaries: BoardSummary[];
  try {
    summaries = await deps.api.myBoards(session.accessToken);
  } catch {
    return; // 오프라인·5xx — 다음 기회에 다시 시도한다.
  }

  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const localBoards = await storage.loadBoards();
  const localIds = new Set(localBoards.map((b) => b.id));
  const serverIds = new Set(summaries.map((s) => s.id));

  // 이 기기에서 이 계정이 지운 보드는 서버 목록에 있어도 되살리지 않는다.
  const hidden = await settleServerDeletes(summaries, localIds, session);

  for (const summary of summaries) {
    if (hidden.has(summary.id)) continue;
    if (!localIds.has(summary.id)) {
      await saveRemoteBoard(summary);
    }
    useShare.getState().restoreShared(summary.id, summary.role);
  }

  // 서버에서 사라진 보드 정리 — 소유자 기기 로컬 보드는 남기고, 원격 사본은 지운다.
  const known = useShare.getState().byBoard;
  for (const [boardId, info] of Object.entries(known)) {
    if (info.status !== "shared") continue;
    if (info.unconfirmed) continue; // 주인을 모르는 기록은 지울 근거가 아니다.
    if (serverIds.has(boardId)) continue;
    const isRemote = localBoards.find((b) => b.id === boardId)?.remote === true;
    if (isRemote) {
      await purgeLocalBoardCopy(boardId);
      useShare.getState().forgetBoard(boardId);
    } else {
      // 소유자 기기의 로컬 보드 — 남기고 혼자 쓰기로 되돌린다 (D11).
      useShare.getState().setLocal(boardId);
    }
  }

  const fresh = await storage.loadBoards();
  useWorkspace.setState({ boards: fresh });
  await shareSubBoards();
  await registerNewBoards();
}

/** 원격 사본 행을 만든다. 공유 루트는 홈 아래 입구 카드를, 파일함은 부모 아래에 둔다. */
async function saveRemoteBoard(summary: BoardSummary): Promise<void> {
  const storage = useStorage.getState();
  await storage.saveBoard({
    id: summary.id,
    name: summary.name,
    remote: true,
    parentBoardId: summary.parentId ?? SYSTEM_BOARD_ID,
  });
  if (!summary.parentId) await ensureSystemBoardCard(summary.id);
}

/**
 * 공유 보드 안 파일함을 서버에 올린다 (spec/share-subboards.md).
 * 부모는 공유 중인데 자기는 아직인 로컬 보드를 parentId와 함께 등록한다.
 * 등록된 보드가 다시 부모가 되므로 더 늘지 않을 때까지 돈다.
 * 등록한 파일함은 내용도 함께 서버로 올린다 — 안 열어도 다른 멤버가 본다.
 */
export async function shareSubBoards(): Promise<void> {
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const boards = await storage.loadBoards();
  const registered: string[] = [];
  for (let progressed = true; progressed; ) {
    progressed = false;
    const byBoard = useShare.getState().byBoard;
    for (const board of boards) {
      if (!board.parentBoardId || byBoard[board.id]?.status === "shared") continue;
      if (byBoard[board.parentBoardId]?.status !== "shared") continue;
      if (tooLargeBoards.has(board.id)) continue;
      try {
        const summary = await deps.api.share(
          board.id,
          board.name,
          session.accessToken,
          board.parentBoardId,
        );
        useShare.getState().restoreShared(board.id, summary.role);
        registered.push(board.id);
        progressed = true;
      } catch (err) {
        // 저장 상한(413) — 이 파일함은 이 기기에만 남는다. 안내하고 더 시도하지 않는다.
        if (isQuotaExceeded(err)) {
          notifyLocalOnly(board.id, err.message);
          progressed = false;
          break;
        }
        // 크기 초과(413 too_large) — 이 파일함은 이 기기에만 남고 같은 세션에서 다시 올리지 않는다.
        if (isBoardTooLarge(err)) {
          skipTooLargeBoard(board.id, err);
          continue;
        }
        // 오프라인·권한 없음 — 다음 동기화 때 다시 시도한다.
      }
    }
  }
  // 등록만으로는 내용이 안 올라간다 — 각 파일함을 한 번 sync에 붙여 로컬 Y.Doc을
  // 서버로 민다. 실패는 삼킨다: 다음 동기화·그 보드를 열 때 다시 기회가 있다.
  await Promise.all(
    registered.map((id) =>
      deps.uploadDoc(id, session.accessToken).catch(() => {
        /* 업로드 실패는 치명적이지 않다 */
      }),
    ),
  );
}

/**
 * undo 만료·포기로 로컬에서 되살릴 수 없게 지워진 공유 파일함의 서버 행을 지운다
 * (spec/share-subboards.md "미룬 것" — 파일함을 지울 때 서버 행 정리).
 *
 * 되살릴 수 있는 단계에서 부르면 안 된다 — undo로 사본을 되돌려도 서버에서 먼저 사라진다.
 * 부모도 같이 지워졌으면 서버 cascade가 처리하므로 건너뛴다. 최상위 보드는 소유자 기기에서만
 * 지운다 — 서버에 저장된 사본이 /me/boards로 되살아나거나 저장 상한을 차지하지 않게 한다.
 * 다른 멤버가 있는 최상위 보드는 그 멤버가 D9 확인(confirmBoardDeletion) 때 있던 멤버일 때만
 * 지운다 — 확인 없이 생긴 멤버가 있으면 남겨 두어 멤버 모르게 사라지지 않게 한다.
 */
export async function unshareRemovedSubBoards(boards: Board[]): Promise<void> {
  if (boards.length === 0) return;
  const deleted = new Set(boards.map((b) => b.id));
  const targets = boards.filter((b) => {
    const info = useShare.getState().byBoard[b.id];
    if (info?.status !== "shared") return false;
    // 최상위 보드: 모든 보드가 서버에 있으니 지운 보드의 서버 사본도 지워야 /me/boards로 되살아나지 않고
    // 저장 상한이 비워진다. 소유자만 지울 수 있다 — 편집자의 사본은 건드리지 않는다.
    if (isTopLevel(b)) return info.role === "owner";
    return b.parentBoardId != null && !deleted.has(b.parentBoardId);
  });
  if (targets.length === 0) return;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return; // 로그인 안 한 기기는 서버를 부르지 않는다.
  }
  const marks = new Map((await loadMarks(session.user.id)).map((m) => [m.boardId, m]));
  for (const board of targets) {
    // 최상위 보드는 지금 멤버를 다시 본다. 멤버를 확인하지 못하면(오프라인) 지우지 않고
    // 다음 syncMyBoards가 다시 본다.
    if (isTopLevel(board) && (await checkMembers(board.id, marks.get(board.id), session)) !== "ok") {
      continue;
    }
    await deleteServerCopy(board.id, session);
  }
}

/**
 * 파일함 cascade가 행을 지우기 시작했지만 실행 취소 상태(pendingSubcanvasUndo)가 아직
 * 세워지지 않은 보드. 이 틈에 sync가 끼어도 서버 사본을 지우지 않는다. 단일 보드 삭제는
 * 실행 취소 상태를 행보다 먼저 세우므로 여기에 넣지 않는다.
 */
const removing = new Set<string>();

async function loadMarks(userId: string): Promise<ServerDeleteMark[]> {
  return getDB().serverDeletes.where("userId").equals(userId).toArray();
}

async function dropMarks(userId: string, boardIds: string[]): Promise<void> {
  if (boardIds.length === 0) return;
  await getDB().serverDeletes.bulkDelete(boardIds.map((id) => [userId, id] as [string, string]));
}

/** 서버 사본이 지워졌거나 이미 없다 — 표시와 공유 상태를 뺀다. 보드는 되살리지 않는다. */
async function forgetServerBoard(userId: string, boardId: string): Promise<void> {
  await dropMarks(userId, [boardId]);
  useShare.getState().forgetBoard(boardId);
}

/**
 * 보드 행을 지우기 직전에 부른다. 로그인한 계정의 "이 기기에서 지운 보드"로 남긴다 — 편집자로
 * 받은 최상위 보드는 서버에서 지울 수 없으니 남기지 않는다. hold면 돌려준 함수를 부를 때까지
 * (실행 취소 상태를 세울 때까지) 실행 취소 기간으로 본다. confirmBoardDeletion이 먼저 남긴
 * 승인 멤버(approvedMemberIds)는 그대로 둔다.
 */
export async function markServerDeletes(boards: Board[], hold: boolean): Promise<() => void> {
  const ids = boards.map((b) => b.id);
  if (hold) for (const id of ids) removing.add(id);
  const release = () => {
    if (hold) for (const id of ids) removing.delete(id);
  };
  const userId = useAuth.getState().session?.user.id;
  if (!userId) return release;
  const byBoard = useShare.getState().byBoard;
  const targets = boards.filter((b) => !(isTopLevel(b) && byBoard[b.id]?.role === "editor"));
  const db = getDB();
  await db.transaction("rw", db.serverDeletes, async () => {
    for (const board of targets) {
      const prev = await db.serverDeletes.get([userId, board.id]);
      await db.serverDeletes.put({
        userId,
        boardId: board.id,
        approvedMemberIds: prev?.approvedMemberIds ?? [],
      });
    }
  });
  return release;
}

/** 실행 취소로 보드가 돌아왔다 — 어느 계정의 표시든 뺀다. 서버 사본은 건드리지 않는다. */
export async function clearServerDeletes(boardIds: string[]): Promise<void> {
  if (boardIds.length === 0) return;
  await getDB().serverDeletes.where("boardId").anyOf(boardIds).delete();
}

/** 실행 취소 기간(5초) 안에 있는 보드. 이 동안은 서버 사본을 지우지 않는다. */
function inUndoWindow(boardId: string): boolean {
  const ws = useWorkspace.getState();
  return (
    removing.has(boardId) ||
    ws.pendingBoardUndo?.board.id === boardId ||
    ws.pendingSubcanvasUndo?.boards.some((b) => b.id === boardId) === true ||
    ws.pendingFolderUndo?.boards.some((b) => b.id === boardId) === true
  );
}

/**
 * 서버 사본을 지운다. 성공하거나 404(이미 없음)면 표시를 빼고 보드는 숨긴 채 둔다. 403(소유자가
 * 아님)이면 표시를 빼고 보통 보드로 되돌린다.
 * 돌려주는 값: "deleted" 지웠거나 이미 없다 · "normal" 표시를 빼고 보통 보드로 다룬다 · "retry" 일시 오류.
 */
async function deleteServerCopy(
  boardId: string,
  session: { accessToken: string; user: { id: string } },
): Promise<"deleted" | "normal" | "retry"> {
  try {
    await deps.api.unshare(boardId, session.accessToken);
  } catch (err) {
    if (err instanceof AuthRequestError && err.status === 404) {
      await forgetServerBoard(session.user.id, boardId);
      return "deleted";
    }
    if (err instanceof AuthRequestError && err.status === 403) {
      await dropMarks(session.user.id, [boardId]);
      return "normal";
    }
    console.warn("[moss] 서버 보드 지우기 재시도 대기", boardId, statusOf(err));
    return "retry";
  }
  await forgetServerBoard(session.user.id, boardId);
  return "deleted";
}

/**
 * 최상위 보드의 서버 사본을 지우기 직전에 지금 멤버를 서버에 묻는다(캐시된 목록은 늦을 수 있다).
 * D9 승인은 확인 당시 멤버에 대한 것이라, 소유자 말고 승인에 없던 멤버가 있으면 표시를 빼고 보통
 * 보드로 둔다. 확인 없이 지운 보드는 승인 멤버가 비어 있어 소유자 혼자일 때만 지운다.
 * 돌려주는 값: "ok" 지워도 된다 · "normal" 보통 보드로 둔다 · "gone" 서버에 이미 없다 · "retry" 일시 오류.
 */
async function checkMembers(
  boardId: string,
  mark: ServerDeleteMark | undefined,
  session: { accessToken: string; user: { id: string } },
): Promise<"ok" | "normal" | "gone" | "retry"> {
  let others: string[];
  try {
    others = otherMemberIds(await deps.api.members(boardId, session.accessToken));
  } catch (err) {
    if (err instanceof AuthRequestError && err.status === 404) {
      await forgetServerBoard(session.user.id, boardId);
      return "gone";
    }
    console.warn("[moss] 서버 보드 멤버 확인 실패", boardId, statusOf(err));
    return "retry";
  }
  const approved = new Set(mark?.approvedMemberIds ?? []);
  if (others.every((id) => approved.has(id))) return "ok";
  await dropMarks(session.user.id, [boardId]);
  return "normal";
}

function otherMemberIds(members: { id: string; role: string }[]): string[] {
  return members.filter((m) => m.role !== "owner").map((m) => m.id);
}

function statusOf(err: unknown): number | string {
  return err instanceof AuthRequestError ? err.status : "network";
}

/**
 * syncMyBoards 앞단: 이 계정이 이 기기에서 지운 보드(serverDeletes)를 정리한다.
 * 돌려주는 id는 이번 동기화에서 되살리지 않을 보드다. 서버에 없는 표시는 빼고, 로컬에 행이
 * 있는 보드(지우는 중이거나 되살아난 보드)는 건드리지 않는다. 실행 취소 기간이 아니면 서버 사본
 * 지우기를 다시 시도한다. 404(이미 없음)면 표시를 빼고 숨긴 채 두고, 403이거나 승인에 없던 멤버가
 * 있으면 표시를 빼고 보통 보드처럼 되살린다.
 */
async function settleServerDeletes(
  summaries: BoardSummary[],
  localIds: Set<string>,
  session: { accessToken: string; user: { id: string } },
): Promise<Set<string>> {
  const hidden = new Set<string>();
  const marks = await loadMarks(session.user.id);
  if (marks.length === 0) return hidden;
  const onServer = new Map(summaries.map((s) => [s.id, s]));
  const markedIds = new Set(marks.map((m) => m.boardId));
  const gone: string[] = [];
  for (const mark of marks) {
    const id = mark.boardId;
    const summary = onServer.get(id);
    if (!summary) {
      gone.push(id);
      continue;
    }
    if (localIds.has(id)) continue;
    hidden.add(id);
    if (inUndoWindow(id)) continue;
    // 부모도 지웠으면 부모를 지울 때 서버가 같이 지운다.
    if (summary.parentId && markedIds.has(summary.parentId)) continue;
    if (!summary.parentId) {
      const check = await checkMembers(id, mark, session);
      if (check === "normal") hidden.delete(id); // 승인 없이 생긴 멤버 — 멤버 모르게 지우지 않는다.
      if (check !== "ok") continue;
    }
    if ((await deleteServerCopy(id, session)) === "normal") hidden.delete(id);
  }
  await dropMarks(session.user.id, gone);
  return hidden;
}

/**
 * D9 → A: 소유자가 서버에 저장된 최상위 보드를 지우기 전에 부른다. 다른 멤버가 있으면
 * "멤버 N명의 보드에서도 사라집니다"를 묻고, 확정하면 그 자리에서 표시에 확인 당시 멤버
 * (approvedMemberIds)를 남긴다. undo 만료 뒤 지금 멤버가 그 안에 있을 때만 서버 사본을 지운다.
 * false면 호출자는 보드를 지우지 않는다. 멤버를 확인하지 못하면 수 없이 묻고, 승인 멤버를 남기지
 * 않는다 — 그 보드는 지울 때 소유자 혼자여야 서버 사본이 지워진다.
 */
export async function confirmBoardDeletion(boards: Board[]): Promise<boolean> {
  const byBoard = useShare.getState().byBoard;
  const targets = boards.filter((b) => {
    const info = byBoard[b.id];
    return isTopLevel(b) && info?.status === "shared" && info.role === "owner";
  });
  if (targets.length === 0) return true;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return true; // 로그인 안 함 — 서버 사본을 지우지 않으니 물을 것도 없다.
  }
  const approved = new Map<string, string[]>();
  let others: number | null;
  try {
    const ids = new Set<string>();
    for (const board of targets) {
      const boardOthers = otherMemberIds(await deps.api.members(board.id, session.accessToken));
      approved.set(board.id, boardOthers);
      for (const id of boardOthers) ids.add(id);
    }
    others = ids.size;
  } catch {
    others = null;
    approved.clear();
  }
  if (others === 0) return true;
  const ok = await deps.confirmMemberDelete(others);
  if (ok) await writeApprovals(session.user.id, approved);
  return ok;
}

/** D9 확인 당시 멤버를 표시에 바로 남긴다. 실패해도 지우기는 막지 않는다 — 승인 없는 표시로 다룬다. */
async function writeApprovals(userId: string, approved: Map<string, string[]>): Promise<void> {
  if (approved.size === 0) return;
  const db = getDB();
  try {
    await db.transaction("rw", db.serverDeletes, async () => {
      for (const [boardId, approvedMemberIds] of approved) {
        await db.serverDeletes.put({ userId, boardId, approvedMemberIds });
      }
    });
  } catch (err) {
    console.warn("[moss] 지운 보드 표시 실패", [...approved.keys()], err);
  }
}

function isTopLevel(board: Board): boolean {
  return !board.parentBoardId || board.parentBoardId === SYSTEM_BOARD_ID;
}

/**
 * 움직인 파일함의 서버 parent_id를 로컬 부모 변경에 맞춘다 (spec/share-subboards.md "미룬 것").
 *
 * - 새 부모가 공유 중이면 새 parentId로 다시 등록한다 — 서버가 parent_id를 바꾼다.
 * - 공유 밖으로 나갔으면(새 부모가 공유 아님) 서버에서 이 파일함과 자손을 지우고
 *   로컬에선 혼자 쓰는 보드로 되돌린다. 서버 DELETE 계약은 부모 체인 멤버면 허용한다.
 */
export async function syncMovedBoard(boardId: string, newParentId: string): Promise<void> {
  const share = useShare.getState();
  const newParentShared = share.byBoard[newParentId]?.status === "shared";
  const selfShared = share.byBoard[boardId]?.status === "shared";
  if (!newParentShared && !selfShared) return;

  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }

  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const board = (await storage.loadBoards()).find((b) => b.id === boardId);
  if (!board) return;

  if (newParentShared) {
    try {
      const summary = await deps.api.share(
        boardId,
        board.name,
        session.accessToken,
        newParentId,
      );
      useShare.getState().restoreShared(boardId, summary.role);
      // 혼자 쓰던 파일함을 공유 안으로 들였으면 내용도 올린다 — shareSubBoards는 이미 shared라 건너뛴다.
      if (!selfShared) {
        deps.uploadDoc(boardId, session.accessToken).catch(() => {
          /* 다음에 이 보드를 열면 sync가 올린다 */
        });
      }
    } catch {
      // 오프라인·권한 없음 — 다음 syncMyBoards의 shareSubBoards가 다시 시도한다.
    }
    return;
  }

  // 공유 밖으로 나갔다 — 서버에서 이 파일함과 자손을 지우고 혼자 쓰기로 되돌린다.
  try {
    await deps.api.unshare(boardId, session.accessToken);
  } catch {
    // 오프라인·권한 없음 — 다음 기회에 정리한다.
  }
  useShare.getState().setLocal(boardId);
}

/**
 * FEAT-onboarding-routes n5 — `/b/[boardId]`로 로컬에 없는 보드에 들어올 때,
 * 계정의 공유 보드 목록(`GET /me/boards`)에서 이 보드의 멤버십을 확인한다 (D6).
 *
 * - 멤버면 기기에 원격 사본 행 + 시스템 보드 입구 카드를 만들고 요약을 돌려준다(AC-9).
 * - 목록에 없으면 null — 멤버가 아니거나 서버에도 없는 경우를 구분하지 않는다(AC-10).
 * - 네트워크 실패는 그대로 던진다 — 호출자가 오프라인 카드로 구분한다(AC-13).
 *
 * `syncMyBoards`와 달리 이 보드 하나만 연다. 이미 로컬에 있으면 목록·멤버상태만 맞춘다.
 */
export async function openSharedBoard(boardId: string): Promise<BoardSummary | null> {
  const session = await useAuth.getState().ensureSession();
  const summaries = await deps.api.myBoards(session.accessToken);
  const summary = summaries.find((s) => s.id === boardId);
  if (!summary) return null;

  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const local = await storage.loadBoards();
  if (!local.some((b) => b.id === summary.id)) {
    // 파일함이면 부모 보드도 이 기기에 있어야 브레드크럼이 이어진다 — 없는 조상부터 연다.
    const chain: BoardSummary[] = [];
    for (let cur: BoardSummary | undefined = summary; cur; ) {
      chain.unshift(cur);
      const parentId: string | null | undefined = cur.parentId;
      cur = parentId && !local.some((b) => b.id === parentId)
        ? summaries.find((s) => s.id === parentId)
        : undefined;
    }
    for (const s of chain) {
      await saveRemoteBoard(s);
      useShare.getState().restoreShared(s.id, s.role);
    }
  }
  useShare.getState().restoreShared(summary.id, summary.role);

  const fresh = await storage.loadBoards();
  useWorkspace.setState({ boards: fresh });
  return summary;
}
/* ── remote-mcp n1: 로그인한 사용자의 보드는 모두 서버에 저장한다 ─────────────────── */

function isQuotaExceeded(err: unknown): err is AuthRequestError {
  // 413 too_large(크기 초과)는 계정 상한이 아니다 — isBoardTooLarge가 따로 다룬다.
  return err instanceof AuthRequestError && err.status === 413 && err.code === "quota_exceeded";
}

function isBoardTooLarge(err: unknown): err is AuthRequestError {
  return err instanceof AuthRequestError && err.status === 413 && err.code === "too_large";
}

/**
 * 보드 크기(500MB)가 한도를 넘어 서버가 거절한 보드. 같은 세션에서는 다시 올리지 않는다 —
 * 동기화마다 같은 보드를 올렸다 거절당하며 대역폭만 쓰기 때문이다. 앱을 다시 열면 한 번 더 시도한다.
 */
const tooLargeBoards = new Set<string>();

/** 크기 초과로 올리지 못한 보드를 기록하고 사용자에게 한 번 알린다. 그 보드는 이 기기에만 남는다. */
function skipTooLargeBoard(boardId: string, err: AuthRequestError): void {
  tooLargeBoards.add(boardId);
  notifyLocalOnly(boardId, err.message || t("collab.tooLarge"));
}

/**
 * 저장 상한(413)에 막혀 서버에 못 올린 보드를 알린다. 그 보드는 이 기기에만 남는다.
 * 다음 동기화가 같은 보드를 다시 시도해도 한 세션에 한 번만 띄운다.
 */
function notifyLocalOnly(boardId: string, reason: string): void {
  const key = `quota:${boardId}`;
  if (notified.has(key)) return;
  notified.add(key);
  deps.notify(t("collab.quota.localOnly", { reason: reason.replace(/[.。]\s*$/, "") }));
}

/** 용량을 사람이 읽는 단위로. 안내 문구에만 쓴다. */
function formatLimitBytes(bytes: number): string {
  const gb = 1024 * 1024 * 1024;
  return bytes >= gb ? `${Math.round(bytes / gb)}GB` : `${Math.round(bytes / (1024 * 1024))}MB`;
}

/**
 * T2: 새 보드를 만들기 전에 서버 저장 상한을 확인한다. 상한에 닿았으면 안내를 띄우고 false.
 * 로그인하지 않았거나 서버에 닿지 못하면 막지 않는다 — 로컬 보드는 계속 만들 수 있다.
 */
export async function canCreateBoard(): Promise<boolean> {
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return true;
  }
  let usage;
  try {
    usage = await deps.api.usage(session.accessToken);
  } catch {
    return true;
  }
  if (usage.boards >= usage.maxBoards) {
    deps.notify(t("collab.quota.boards", { max: usage.maxBoards }));
    return false;
  }
  if (usage.fileBytes >= usage.maxFileBytes) {
    deps.notify(t("collab.quota.storage", { limit: formatLimitBytes(usage.maxFileBytes) }));
    return false;
  }
  return true;
}

/** 이 기기에만 있는 최상위 보드. 파일함은 부모를 따라 올라가므로 고르는 대상이 아니다. */
export async function listUploadCandidates(): Promise<Board[]> {
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const byBoard = useShare.getState().byBoard;
  return (await storage.loadBoards()).filter(
    (b) =>
      !b.isSystem &&
      !b.remote &&
      (!b.parentBoardId || b.parentBoardId === SYSTEM_BOARD_ID) &&
      byBoard[b.id]?.status !== "shared",
  );
}

export interface RegisterResult {
  registered: string[];
  /** 오프라인 같은 일시 오류로 못 올린 보드. 다시 시도할 수 있다. */
  failed: string[];
  /** 저장 상한에 막혔으면 서버 안내 문구. 첫 번째 막힘에서 멈추고, 남은 보드는 이 기기에만 있다. */
  blocked: string | null;
}

/**
 * 보드들을 서버에 저장한다(초대 링크 없이). 상한(413)에 닿으면 거기서 멈추고 안내를 띄운다.
 * 오프라인 같은 일시 오류는 그 보드만 건너뛴다. 열려 있지 않은 보드는 내용도 한 번 올린다.
 */
export async function registerBoards(boardIds: string[]): Promise<RegisterResult> {
  const result: RegisterResult = { registered: [], failed: [], blocked: null };
  let blockedId: string | null = null;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return result; // 로그인 안 한 기기는 서버를 부르지 않는다 (AC-1).
  }
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const boards = await storage.loadBoards();
  for (const id of boardIds) {
    const board = boards.find((b) => b.id === id);
    if (!board || useShare.getState().byBoard[id]?.status === "shared") continue;
    if (tooLargeBoards.has(id)) continue;
    try {
      await useShare.getState().registerBoard(id, board.name);
    } catch (err) {
      if (isQuotaExceeded(err)) {
        result.blocked = err.message;
        blockedId = id;
        break;
      }
      if (isBoardTooLarge(err)) {
        skipTooLargeBoard(id, err); // 실패가 아니다 — 다시 시도해도 같은 답이라 고르기 창도 붙잡지 않는다.
        continue;
      }
      result.failed.push(id); // 오프라인·일시 장애 — 다음 기회에 다시 시도한다.
      continue;
    }
    if (useShare.getState().byBoard[id]?.status === "shared") result.registered.push(id);
  }
  await Promise.all(
    result.registered.map((id) =>
      deps.uploadDoc(id, session.accessToken).catch(() => {
        /* 업로드 실패는 치명적이지 않다 — 그 보드를 열면 sync가 올린다 */
      }),
    ),
  );
  if (result.blocked && blockedId) notifyLocalOnly(blockedId, result.blocked);
  return result;
}

/**
 * 고르기를 끝낸 계정이면, 그 뒤에 만든 로컬 보드를 서버에 저장한다 (T1).
 * 고르기 전이면 아무것도 하지 않는다 — 고르지 않은 보드는 올리지 않는다 (D1).
 */
export async function registerNewBoards(): Promise<void> {
  const userId = useAuth.getState().user?.id;
  if (!userId) return;
  const since = useStorage.getState().settings?.serverStoreSince?.[userId];
  if (since == null) return;
  const fresh = (await listUploadCandidates()).filter((b) => b.createdAt >= since);
  if (fresh.length === 0) return;
  await registerBoards(fresh.map((b) => b.id));
}

const preparingChoice = new Set<string>();

/**
 * D1: 처음 로그인한 계정에게 보여 줄 "올릴 보드 고르기" 대상을 준비한다.
 * 계정의 서버 보드를 먼저 받아 이미 올라간 보드를 뺀다. 고를 보드가 없으면 창 없이 끝낸다.
 * 이미 끝낸 계정이거나 준비 중이면 null.
 */
export async function prepareUploadChoice(
  userId: string,
): Promise<{ boards: Board[]; since: number } | null> {
  if (useStorage.getState().settings?.serverStoreSince?.[userId] != null) return null;
  if (preparingChoice.has(userId)) return null;
  preparingChoice.add(userId);
  try {
    await syncMyBoards();
    // syncMyBoards는 로그인이 풀렸거나 오프라인이면 아무것도 못 한다 — 그때 고르기를 끝내지 않는다.
    try {
      await useAuth.getState().ensureSession();
    } catch {
      return null;
    }
    const since = Date.now();
    const boards = await listUploadCandidates();
    if (boards.length === 0) {
      await markUploadChoiceDone(userId, since);
      return null;
    }
    return { boards, since };
  } finally {
    preparingChoice.delete(userId);
  }
}

async function markUploadChoiceDone(userId: string, since: number): Promise<void> {
  const current = useStorage.getState().settings?.serverStoreSince ?? {};
  await useStorage.getState().updateSettings({ serverStoreSince: { ...current, [userId]: since } });
}

/** 고른 보드를 올리고 이 계정의 고르기를 끝낸다. 고르지 않은 보드는 이 기기에만 남는다. */
export async function finishUploadChoice(
  userId: string,
  since: number,
  selectedIds: string[],
): Promise<RegisterResult> {
  const result: RegisterResult =
    selectedIds.length > 0
      ? await registerBoards(selectedIds)
      : { registered: [], failed: [], blocked: null };
  // 일시 오류로 못 올린 보드가 있으면 끝내지 않는다 — 창이 열린 채 다시 시도할 수 있다.
  if (result.failed.length === 0) await markUploadChoiceDone(userId, since);
  return result;
}
