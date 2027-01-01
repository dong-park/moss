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
import { applyUpdate } from "yjs";
import { t } from "@/i18n";
import { AuthRequestError, useAuth } from "./auth";
import { pullBoardDoc, uploadBoardDoc } from "./collab";
import type { AuthSession, BoardSummary, FolderSummary } from "./auth/types";
import { getDB, type Board, type Folder, type FolderShare, type ServerDeleteMark } from "./db/schema";
import {
  canMoveBoardTo,
  canMoveFolderTo,
  folderSubtreeIds,
  sharedFolderOf,
  unsharedChainUnder,
} from "./folders";
import { useToasts } from "./notifications";
import { realFolderApi, realShareApi, type FolderApi, type ShareApi } from "./share/api";
import { askMemberDelete } from "./share/memberDeleteConfirm";
import { resolveLocalOwner } from "./auth/localOwner";
import { accountHomeBoardId } from "./share/accountHome";
import { reconcileDeviceShared, useShare } from "./share/store";
import { useStorage } from "./storage";
import { systemBoardName } from "./systemBoardName";
import { SYSTEM_BOARD_ID, useWorkspace } from "./workspace";
import { deleteBoardDoc } from "./ydoc/activeDoc";
import { readConnections, readDocFile, readNotes } from "./ydoc/model";
import { readBoardContents, writeToBoardDoc } from "./ydoc/writeThrough";
import { trackUsage } from "@/state/usage";

export interface MembershipDeps {
  api: ShareApi;
  /** finder-folders N5: 공유 폴더 API. */
  folderApi: FolderApi;
  /** y-indexeddb 문서 삭제. 테스트는 디스크를 건드리지 않게 대체한다. */
  deleteDoc: (boardId: string) => Promise<void>;
  /**
   * 새로 공유된 캔버스의 로컬 Y.Doc을 서버로 한 번 올린다 — 사용자가 열지 않아도
   * 다른 멤버가 내용을 본다 (spec/share-subboards.md).
   */
  uploadDoc: (boardId: string, accessToken: string) => Promise<void>;
  /**
   * 지운 보드의 서버 사본을 지우기 직전에 부른다. 이 기기에 없던 메모(다른 멤버가 썼거나 열어 본 적
   * 없는 보드)와 첨부를 받아 휴지통에 남긴다. 던지면 서버 사본을 지우지 않는다.
   */
  rescueDoc: (boardId: string, accessToken: string) => Promise<void>;
  notify: (message: string) => void;
  /**
   * D9: 다른 멤버가 있는 보드를 지우기 전에 묻는다. `others`는 소유자 말고 멤버 수,
   * null이면 멤버를 확인하지 못했다. 거절하면 false.
   */
  confirmMemberDelete: (others: number | null) => Promise<boolean>;
}

const defaultDeps: MembershipDeps = {
  api: realShareApi,
  folderApi: realFolderApi,
  deleteDoc: (boardId) => deleteBoardDoc(boardId),
  uploadDoc: (boardId, accessToken) => uploadBoardDoc(boardId, accessToken),
  rescueDoc: (boardId, accessToken) => rescueBoardToTrash(boardId, accessToken),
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
  syncing = null;
  homePushedFor = null;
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
 * finder-folders N5: 이 기기에서 폴더를 옮겼지만 서버에 아직 못 알린 캔버스 id. 새로고침에도 남게
 * localStorage에 둔다. 이 표시가 있는 캔버스는 syncMyBoards가 서버 자리로 되돌리지 않고 다시 알린다.
 */
const PENDING_MOVES_KEY = "moss.finder.pendingBoardMoves";

/** 계정마다 따로 둔다 — 같은 기기에서 계정을 바꾸면 남의 표시로 share·unshare 를 부르지 않는다. */
function pendingKey(userId: string): string {
  return `${PENDING_MOVES_KEY}:${userId}`;
}

function pendingStore(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readPendingMoves(userId: string): Set<string> {
  try {
    const raw = pendingStore()?.getItem(pendingKey(userId));
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function writePendingMoves(userId: string, ids: Set<string>): void {
  const store = pendingStore();
  if (!store) return;
  if (ids.size === 0) store.removeItem(pendingKey(userId));
  else store.setItem(pendingKey(userId), JSON.stringify([...ids]));
}

function rememberPendingMove(userId: string, boardId: string): void {
  const ids = readPendingMoves(userId);
  if (ids.has(boardId)) return;
  ids.add(boardId);
  writePendingMoves(userId, ids);
}

function forgetPendingMove(userId: string, boardId: string): void {
  const ids = readPendingMoves(userId);
  if (ids.delete(boardId)) writePendingMoves(userId, ids);
}

/** 지금 도는 syncMyBoards. 앱 시작과 Finder 열기가 겹치면 하나만 돈다. */
let syncing: Promise<void> | null = null;

/**
 * `GET /me/folders`·`GET /me/boards`로 이 계정의 공유 폴더와 공유 보드를 이 기기에 연다 (D13·AC-17).
 * 로그인 안 한 기기는 네트워크 0건(AC-1), 서버에서 사라진 공유 폴더·보드는 정리한다.
 *
 * finder-folders N5: 앱을 열 때(CollabSession)와 Finder 를 열 때(N6) 부른다 — 다른 멤버가 공유 폴더를
 * 정리한 결과는 실시간이 아니라 이때 받는다. 이미 돌고 있으면 그 실행을 기다린다.
 */
export function syncMyBoards(): Promise<void> {
  if (!syncing) {
    syncing = runSyncMyBoards().finally(() => {
      syncing = null;
    });
  }
  return syncing;
}

async function runSyncMyBoards(): Promise<void> {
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
  let folderList: FolderSummary[] | null;
  try {
    summaries = await deps.api.myBoards(session.accessToken);
  } catch {
    return; // 오프라인·5xx — 다음 기회에 다시 시도한다.
  }
  try {
    folderList = await deps.folderApi.myFolders(session.accessToken);
  } catch {
    folderList = null; // 폴더 목록을 못 받으면 폴더는 건드리지 않는다 — 지울 근거가 없다.
  }

  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  // 폴더가 먼저다 — 공유 폴더 안 캔버스가 들어갈 자리가 있어야 한다.
  const folderRenames = folderList ? await applyServerFolders(folderList, session.user.id) : [];
  const localBoards = await storage.loadBoards();
  const localIds = new Set(localBoards.map((b) => b.id));
  const serverIds = new Set(summaries.map((s) => s.id));

  // 이 기기에서 이 계정이 지운 보드는 서버 목록에 있어도 되살리지 않는다.
  const hidden = await settleServerDeletes(summaries, localIds, session);

  const pending = readPendingMoves(session.user.id);
  const retryMoves: { id: string; from: string | null; to: string | null }[] = [];
  const renames: { id: string; name: string; folderId?: string }[] = [];
  for (const summary of summaries) {
    if (hidden.has(summary.id)) continue;
    if (summary.id === SYSTEM_BOARD_ID) {
      // moss/160: 계정 기본 캔버스는 이 기기의 기본 캔버스다 — 원격 사본을 만들지 않고, 이름은 기기마다
      // 표시 이름(systemBoardName)을 그대로 둔다. 폴더도 없다(언제나 root).
      // 이 기기의 기본 캔버스가 다른 계정의 것이면(mismatch) 붙이지 않는다 — shared 로 두면 CollabSession 이
      // 남의 기본 캔버스 문서를 이 계정의 계정 기본 캔버스에 붙여 두 계정 메모가 섞인다.
      if (homeSyncable(session.user.id)) useShare.getState().restoreShared(summary.id, summary.role);
      continue;
    }
    if (localIds.has(summary.id) && !pending.has(summary.id)) {
      // moss/130: 옮기기를 다시 알릴 캔버스는 그 호출이 이름도 올린다.
      const local = localBoards.find((b) => b.id === summary.id);
      if (local) {
        const merge = mergeSharedName(local, summary.name, {
          remote: local.remote === true,
          canPush: summary.folderId != null || summary.role === "owner",
        });
        if (merge === "push") renames.push({ id: summary.id, name: local.name, folderId: summary.folderId ?? undefined });
        else if (merge === "adopt") await storage.saveBoard({ id: summary.id, name: summary.name, serverName: summary.name });
        else if (merge === "record") await storage.saveBoard({ id: summary.id, serverName: summary.name });
      }
    }
    if (!localIds.has(summary.id)) {
      await saveRemoteBoard(summary);
    } else if (pending.has(summary.id)) {
      // 이 기기에서 옮겼는데 서버에 아직 못 알렸다 — 서버 자리로 되돌리지 않고 다시 알린다.
      const local = localBoards.find((b) => b.id === summary.id);
      retryMoves.push({ id: summary.id, from: summary.folderId ?? null, to: local?.folderId ?? null });
    } else if (summary.folderId) {
      // 다른 멤버가 공유 폴더 안에서 옮겼으면 따라간다. 서버의 null 은 "따로 공유"라 내 폴더 자리를 지우지 않는다.
      const local = localBoards.find((b) => b.id === summary.id);
      if ((local?.folderId ?? null) !== summary.folderId) {
        await storage.saveBoard({ id: summary.id, folderId: summary.folderId });
      }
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

  if (folderList) await dropGoneRemoteFolders(folderList, session.user.id, serverIds);
  // moss/140: 공유가 끝나 원격 사본 부모가 지워졌으면 그 안의 내 폴더·캔버스를 root 로 올린다.
  await storage.liftOrphans();
  for (const id of pending) if (!serverIds.has(id)) forgetPendingMove(session.user.id, id); // 서버에 없으면 알릴 것도 없다.
  for (const move of retryMoves) await syncMovedBoard(move.id, move.from, move.to);
  for (const r of folderRenames) await pushFolderName(session, r.id, r.parentId);
  for (const r of renames) await pushBoardName(session, r.id, r.folderId);

  const fresh = await storage.loadBoards();
  useWorkspace.setState({ boards: fresh, folders: await storage.loadFolders() });
  await shareFolderTrees(session, new Map(summaries.map((s) => [s.id, s.folderId ?? null])));
  await registerLocalBoards();
}

/**
 * finder-folders N5: `/me/folders` 를 로컬 폴더 목록에 맞춘다. 이 기기에 없는 폴더는 원격 사본
 * (`remote`)으로 만든다. 있는 폴더는 공유 정보를 새로 쓰고, 공유 폴더 안 폴더면 서버의 부모를 따른다.
 * 공유 꼭대기는 서버가 내 트리의 자리를 모르니 로컬 부모를 그대로 둔다.
 */
async function applyServerFolders(list: FolderSummary[], userId: string): Promise<FolderRename[]> {
  const db = getDB();
  const local = new Map((await db.folders.toArray()).map((f) => [f.id, f]));
  const now = Date.now();
  const rows: Folder[] = [];
  const renames: FolderRename[] = [];
  for (const f of list) {
    const share: FolderShare = {
      role: f.role,
      ownerName: f.ownerName,
      userId,
      top: !f.parentId,
    };
    const prev = local.get(f.id);
    if (!prev) {
      rows.push({
        id: f.id,
        name: f.name,
        parentFolderId: f.parentId ?? null,
        remote: true,
        share,
        serverName: f.name,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }
    const next: Folder = { ...prev, share };
    if (f.parentId) next.parentFolderId = f.parentId;
    // N11: 옛 원격 사본 보드를 Dexie 마이그레이션이 감싸 만든 폴더는 remote 표시 없이 생겨 내 root 트리에
    // 뜬다. 남이 연 공유 꼭대기(서버 parentId 없음, 내 역할이 소유자 아님)만 원격 사본으로 바꾼다.
    // 공유 폴더 안에 내가 만든 폴더는 편집자로 내려와도 내 원본이라 그대로 둔다 — 원격 사본이 되면
    // 공유가 끝날 때 dropGoneRemoteFolders 가 지운다.
    if (!f.parentId && f.role !== "owner") next.remote = true;
    // moss/130: 이름은 서버와 마지막으로 맞춘 이름(serverName)으로 누가 바꿨는지 가른다.
    // 공유 꼭대기는 소유자만 바꿀 수 있다 — 받은 꼭대기는 늘 서버 이름을 따른다.
    const merge = mergeSharedName(next, f.name, {
      remote: next.remote === true,
      canPush: f.parentId != null || f.role === "owner",
    });
    if (merge === "adopt") {
      next.name = f.name;
      next.serverName = f.name;
    } else if (merge === "record") {
      next.serverName = f.name;
    } else if (merge === "push") {
      renames.push({ id: f.id, name: next.name, parentId: f.parentId ?? undefined });
    }
    rows.push(next);
  }
  if (rows.length > 0) await db.folders.bulkPut(rows);
  return renames;
}

interface FolderRename {
  id: string;
  name: string;
  parentId?: string;
}

/**
 * moss/130: 공유 캔버스·폴더 이름을 서버 이름과 맞추는 방법을 고른다.
 * serverName 은 이 기기가 서버와 마지막으로 맞춘 이름이다.
 *
 * - same: 이미 같다 · record: 같은데 serverName 만 적는다
 * - adopt: 다른 멤버(다른 기기)가 바꿨다 — 서버 이름을 따른다
 * - push: 이 기기에서 바꿨는데 서버에 못 올렸다 — 로컬 이름을 올린다. 둘 다 바뀌었으면 이 기기 것이 이긴다.
 *
 * serverName 이 없는 옛 행은 원격 사본이면 서버를, 내 원본이면 로컬을 믿는다 — 이름을 서버에 올리지
 * 않던 때(moss/110)에 바꾼 원본 이름을 서버의 옛 이름으로 덮지 않는다.
 * canPush 가 아니면(서버가 거절할 사람) 늘 서버 이름을 따른다.
 */
export function mergeSharedName(
  local: { name: string; serverName?: string },
  server: string,
  opts: { remote: boolean; canPush: boolean },
): "same" | "record" | "adopt" | "push" {
  if (local.name === server) return local.serverName === server ? "same" : "record";
  if (!opts.canPush) return "adopt";
  if (local.serverName === undefined) return opts.remote ? "adopt" : "push";
  return local.name === local.serverName ? "adopt" : "push";
}

/** moss/130: 서버에 올린 이름을 이 기기의 기준(serverName)으로 적는다. 행이 사라졌으면 두고 간다. */
async function recordBoardServerName(boardId: string, name: string): Promise<void> {
  if (await getDB().boards.get(boardId)) await useStorage.getState().saveBoard({ id: boardId, serverName: name });
}

/**
 * moss/130: 같은 항목의 이름 올리기를 한 줄로 세운다. 연달아 바꿔도 앞 요청이 끝난 뒤 다음을 보내고,
 * 보낼 때 지금 이름을 다시 읽는다 — 서버에 옛 이름이 나중에 닿아 남지 않는다.
 */
const namePushes = new Map<string, Promise<void>>();

function queueNamePush(key: string, run: () => Promise<void>): Promise<void> {
  const next = (namePushes.get(key) ?? Promise.resolve()).then(run, run);
  namePushes.set(key, next);
  void next.finally(() => {
    if (namePushes.get(key) === next) namePushes.delete(key);
  });
  return next;
}

/** moss/130: 캔버스 이름을 서버에 올린다. 서버는 같은 자리로 다시 공유하면 이름만 바꾼다. 실패는 삼킨다. */
function pushBoardName(session: AuthSession, boardId: string, folderId?: string): Promise<void> {
  return queueNamePush(`board:${boardId}`, async () => {
    const board = await getDB().boards.get(boardId);
    if (!board || board.name === board.serverName) return;
    try {
      const res = await deps.api.share(boardId, board.name, session.accessToken, folderId);
      // 올리는 동안 또 바꿨으면 serverName 만 적는다 — 줄에 선 다음 올리기가 새 이름을 올린다.
      await recordBoardServerName(boardId, res.name);
    } catch {
      // 403·오프라인 — serverName 이 그대로라 다음 syncMyBoards가 다시 올린다.
    }
  });
}

/** moss/130: 폴더 이름을 서버에 올린다. 공유 폴더 안 폴더는 그 부모 id 와 함께 보낸다. 실패는 삼킨다. */
function pushFolderName(session: AuthSession, folderId: string, parentId?: string): Promise<void> {
  return queueNamePush(`folder:${folderId}`, async () => {
    const db = getDB();
    const folder = await db.folders.get(folderId);
    if (!folder || folder.name === folder.serverName) return;
    try {
      const res = await deps.folderApi.shareFolder(folderId, folder.name, session.accessToken, parentId);
      const now = await db.folders.get(folderId);
      if (now) await db.folders.put({ ...now, serverName: res.name });
    } catch {
      // 403·오프라인 — 다음 syncMyBoards가 다시 올린다.
    }
  });
}

/**
 * moss/130: 캔버스 이름을 바꾼 뒤 부른다. 서버에 있는 캔버스면 바뀐 이름을 올려 다른 멤버의 Finder·
 * `/me/boards` 에 보이게 한다. 공유 폴더 안이면 그 폴더 id 로 보낸다(서버가 이름만 바꾼다).
 * 서버에 아직 없는 캔버스는 부르지 않는다 — 올릴 때 지금 이름으로 올라간다.
 */
export async function syncRenamedBoard(boardId: string): Promise<void> {
  if (useShare.getState().byBoard[boardId]?.status !== "shared") return;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }
  const db = getDB();
  const board = await db.boards.get(boardId);
  if (!board) return;
  const folderId = board.folderId && sharedFolderOf(await db.folders.toArray(), board.folderId) ? board.folderId : undefined;
  await pushBoardName(session, boardId, folderId);
}

/**
 * moss/130: 폴더 이름을 바꾼 뒤 부른다. 서버 공유 줄에 있는 폴더면 바뀐 이름을 올린다.
 * 받은 공유 꼭대기는 소유자만 바꿀 수 있어 부르지 않는다 — 다음 동기화가 서버 이름으로 돌린다.
 */
export async function syncRenamedFolder(folderId: string): Promise<void> {
  const db = getDB();
  const folder = await db.folders.get(folderId);
  if (!folder?.share) return;
  if (folder.share.top && folder.share.role !== "owner") return;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }
  const parentId = folder.share.top ? undefined : (folder.parentFolderId ?? undefined);
  await pushFolderName(session, folderId, parentId);
}

/**
 * finder-folders N5: 이 계정의 서버 목록에서 사라진 공유 폴더를 정리한다. 원격 사본 폴더는 지우고,
 * 그 안에 남은 원격 사본 캔버스도 지운다. 내 기기 원본 폴더는 남기고 공유 정보만 뗀다.
 * 다른 계정이 받은 폴더는 건드리지 않는다.
 */
async function dropGoneRemoteFolders(
  list: FolderSummary[],
  userId: string,
  serverBoardIds: Set<string>,
): Promise<void> {
  const db = getDB();
  const onServer = new Set(list.map((f) => f.id));
  const gone = (await db.folders.toArray()).filter(
    (f) => f.share?.userId === userId && !onServer.has(f.id),
  );
  if (gone.length === 0) return;
  const goneRemote = gone.filter((f) => f.remote).map((f) => f.id);
  if (goneRemote.length > 0) {
    const leftovers = (await db.boards.where("folderId").anyOf(goneRemote).toArray()).filter(
      (b) => b.remote && !serverBoardIds.has(b.id),
    );
    for (const board of leftovers) {
      await purgeLocalBoardCopy(board.id);
      useShare.getState().forgetBoard(board.id);
    }
    await db.folders.bulkDelete(goneRemote);
  }
  const unshared = gone.filter((f) => !f.remote).map(withoutShare);
  if (unshared.length > 0) await db.folders.bulkPut(unshared);
}

/** 공유 정보를 뗀 폴더 행. */
function withoutShare(folder: Folder): Folder {
  const next = { ...folder };
  delete next.share;
  return next;
}

/** 폴더 공유 정보로 쓴다. 서버 응답 한 줄 → 로컬 행. */
function folderShareOf(summary: FolderSummary, userId: string): FolderShare {
  return { role: summary.role, ownerName: summary.ownerName, userId, top: !summary.parentId };
}

/**
 * finder-folders N5 (옛 shareSubBoards 자리): 공유 폴더 줄 안에 있지만 아직 서버에 없는 폴더와 캔버스를
 * 올린다. 폴더는 부모가 먼저 올라가게 위에서부터, 캔버스는 그 폴더 id 와 함께 올린다. 새로 올린 캔버스는
 * 내용도 한 번 올린다 — 안 열어도 다른 멤버가 본다.
 *
 * serverFolderOf: `/me/boards`가 알려 준 캔버스별 서버 폴더(없으면 null). 받은 값이 이미 같은 폴더면
 * 건너뛴다. 모르는 캔버스는 올려 본다 — 서버는 같은 폴더면 아무것도 바꾸지 않는다.
 */
async function shareFolderTrees(
  session: AuthSession,
  serverFolderOf?: Map<string, string | null>,
): Promise<void> {
  const db = getDB();
  const folders = await db.folders.toArray();
  const byId = new Map(folders.map((f) => [f.id, f]));
  // 폴더: 공유 줄 아래 서버에 없는 폴더를 위에서부터.
  for (const leaf of folders) {
    for (const f of unsharedChainUnder([...byId.values()], leaf.id)) {
      if (!f.parentFolderId) break;
      try {
        const res = await deps.folderApi.shareFolder(f.id, f.name, session.accessToken, f.parentFolderId);
        const next = { ...f, share: folderShareOf(res, session.user.id), serverName: res.name };
        byId.set(f.id, next);
        await db.folders.put(next);
      } catch {
        break; // 오프라인·권한 없음 — 아래 폴더도 못 올린다. 다음 동기화가 다시 시도한다.
      }
    }
  }
  // 캔버스: 공유 줄 안에 있고 서버 폴더가 다른 것.
  const all = [...byId.values()];
  const boards = (await db.boards.toArray()).filter(
    // 원격 사본은 서버가 이미 안다 — 옮기면 syncMovedBoard가 올린다.
    (b) =>
      !b.isSystem && !b.remote && b.id !== SYSTEM_BOARD_ID && b.folderId && sharedFolderOf(all, b.folderId),
  );
  const uploaded: string[] = [];
  for (const board of boards) {
    const folderId = board.folderId as string;
    if (serverFolderOf?.get(board.id) === folderId) continue;
    if (tooLargeBoards.has(board.id)) continue;
    const wasShared = useShare.getState().byBoard[board.id]?.status === "shared";
    try {
      const summary = await deps.api.share(board.id, board.name, session.accessToken, folderId);
      await recordBoardServerName(board.id, summary.name);
      useShare.getState().restoreShared(board.id, summary.role);
      if (!wasShared) uploaded.push(board.id);
    } catch (err) {
      if (isQuotaExceeded(err)) {
        notifyLocalOnly(board.id, err.message);
        break;
      }
      if (isBoardTooLarge(err)) skipTooLargeBoard(board.id, err);
      // 403(따로 공유 중)·오프라인 — 이 캔버스는 이 기기 자리에만 있다. 다음 동기화가 다시 본다.
    }
  }
  await Promise.all(
    uploaded.map((id) =>
      deps.uploadDoc(id, session.accessToken).catch(() => {
        /* 업로드 실패는 치명적이지 않다 — 그 보드를 열면 sync가 올린다 */
      }),
    ),
  );
  if (byId.size > 0) useWorkspace.setState({ folders: await useStorage.getState().loadFolders() });
}

/**
 * finder-folders N5: 내 폴더를 공유 꼭대기로 연다. 안의 폴더와 캔버스도 함께 서버에 올린다.
 * 서버 응답을 돌려준다. 로그인 안 함·서버 거절은 그대로 던진다 — 화면(N6)이 안내한다.
 * 공유받은 폴더나 이미 공유 줄 안에 있는 폴더는 따로 열지 않는다.
 */
export async function shareFolder(folderId: string): Promise<FolderSummary> {
  const session = await useAuth.getState().ensureSession();
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const db = getDB();
  const folders = await db.folders.toArray();
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) throw new Error(`없는 폴더입니다: ${folderId}`);
  if (folder.remote) throw new Error("공유받은 폴더는 다시 공유할 수 없어요");
  const inside = sharedFolderOf(folders, folder.parentFolderId);
  if (inside) throw new Error("이미 공유 중인 폴더 안에 있어요");
  const res = await deps.folderApi.shareFolder(folder.id, folder.name, session.accessToken);
  await db.folders.put({ ...folder, share: folderShareOf(res, session.user.id), serverName: res.name });
  await shareFolderTrees(session);
  useWorkspace.setState({
    folders: await storage.loadFolders(),
    boards: await storage.loadBoards(),
  });
  return res;
}

/**
 * finder-folders N6: Finder 「폴더 공유」. 아직 공유하지 않은 내 폴더면 공유 꼭대기로 열고,
 * 초대 링크 토큰을 (다시) 만들어 돌려준다. 로그인 안 함·서버 거절은 그대로 던진다.
 */
export async function folderInviteToken(folderId: string): Promise<string> {
  const session = await useAuth.getState().ensureSession();
  const folder = await getDB().folders.get(folderId);
  if (!folder) throw new Error(`없는 폴더입니다: ${folderId}`);
  if (!folder.share?.top) {
    await shareFolder(folderId);
    trackUsage("share_start", { target: "folder" });
  }
  return deps.folderApi.reissueFolderInvite(folderId, session.accessToken);
}

/** 공유 폴더 줄 아래 서버에 없는 폴더를 위에서부터 올린다. 하나라도 못 올리면 false. */
async function ensureFolderChain(session: AuthSession, folderId: string): Promise<boolean> {
  const db = getDB();
  for (const f of unsharedChainUnder(await db.folders.toArray(), folderId)) {
    if (!f.parentFolderId) return false;
    try {
      const res = await deps.folderApi.shareFolder(f.id, f.name, session.accessToken, f.parentFolderId);
      await db.folders.put({ ...f, share: folderShareOf(res, session.user.id), serverName: res.name });
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * 공유 폴더 줄에서 빠져 서버 사본이 지워진 캔버스를 혼자 쓰는 보드로 되돌린다. 로그인한 사용자의 보드는
 * 모두 서버에 둔다(remote-mcp n1·moss/160) — 따로 저장한 보드로 다시 올린다.
 */
async function returnToSolo(boardIds: string[]): Promise<void> {
  for (const id of boardIds) useShare.getState().setLocal(id);
  const userId = useAuth.getState().user?.id;
  if (!userId || boardIds.length === 0) return;
  if (resolveLocalOwner(useStorage.getState().settings?.ownerUserId, userId) === "mismatch") return;
  await registerBoards(boardIds);
}

/**
 * 원격 사본 행을 만든다. 공유 폴더 안 캔버스는 그 폴더에 둔다. 따로 공유받은 캔버스는 root 에
 * 두고 Finder 「공유받은 폴더」 칸이 보여 준다.
 */
async function saveRemoteBoard(summary: BoardSummary): Promise<void> {
  await useStorage.getState().saveBoard({
    id: summary.id,
    name: summary.name,
    serverName: summary.name,
    remote: true,
    folderId: summary.folderId ?? null,
  });
  // 지웠던 보드가 서버에서 다시 들어왔으면 그 메모는 보드에 있다 — 휴지통에도 남겨 두지 않는다.
  if (await getDB().trash.filter((e) => e.note.boardId === summary.id).first()) {
    const contents = await readBoardContents(summary.id);
    if (contents) {
      await useStorage.getState().reclaimBoardNotes(summary.id, contents.notes.map((n) => n.id));
      await useWorkspace.getState().refreshTrashCount();
    }
  }
}

/** 지운 보드의 마지막 서버 내용을 휴지통에, 첨부를 이 기기에 남긴다. */
async function rescueBoardToTrash(boardId: string, accessToken: string): Promise<void> {
  const { before, after, update } = await pullBoardDoc(boardId, accessToken, (doc) => {
    const notes = readNotes(doc);
    return { notes, connections: readConnections(doc), fileOf: (ref: string) => readDocFile(doc, ref) };
  });
  const held = new Set(
    await useStorage
      .getState()
      .trashLateNotes(boardId, new Set(before.notes.map((n) => n.id)), after),
  );
  // 휴지통에 넣은 뒤에야 이 기기 문서에 적는다 — 다음 시도가 이 메모들을 전부터 있던 것으로 본다.
  await writeToBoardDoc(boardId, (doc) => applyUpdate(doc, update));
  await useWorkspace.getState().refreshTrashCount();
  const { keepBoardAttachments, localRefsOf } = await import("./share/attachments");
  const refs = localRefsOf(after.notes.filter((n) => held.has(n.id)));
  await keepBoardAttachments(boardId, new Map(refs.map((r) => [r, after.fileOf(r)])), accessToken);
}

/**
 * undo 만료·포기로 로컬에서 되살릴 수 없게 지워진 공유 보드의 서버 행을 지운다.
 *
 * 되살릴 수 있는 단계에서 부르면 안 된다 — undo로 사본을 되돌려도 서버에서 먼저 사라진다.
 * 소유자 기기에서만 지운다 — 서버에 저장된 사본이 /me/boards로 되살아나거나 저장 상한을 차지하지
 * 않게 한다. 다른 멤버가 있는 보드는 그 멤버가 D9 확인(confirmBoardDeletion) 때 있던 멤버일 때만
 * 지운다 — 확인 없이 생긴 멤버가 있으면 남겨 두어 멤버 모르게 사라지지 않게 한다.
 */
export async function unshareRemovedBoards(boards: Board[]): Promise<void> {
  if (boards.length === 0) return;
  // 편집자의 사본은 건드리지 않는다.
  const targets = boards.filter((b) => {
    const info = useShare.getState().byBoard[b.id];
    return info?.status === "shared" && info.role === "owner";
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
    // 지금 멤버를 다시 본다. 멤버를 확인하지 못하면(오프라인) 지우지 않고 다음 syncMyBoards가 다시 본다.
    if ((await checkMembers(board.id, marks.get(board.id), session)) !== "ok") {
      continue;
    }
    await deleteServerCopy(board.id, session);
  }
}

/**
 * 폴더 지우기가 행을 지우기 시작했지만 실행 취소 상태(pendingFolderUndo)가 아직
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
 * 받은 보드는 서버에서 지울 수 없으니 남기지 않는다. hold면 돌려준 함수를 부를 때까지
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
  const targets = boards.filter((b) => byBoard[b.id]?.role !== "editor");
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
    await deps.rescueDoc(boardId, session.accessToken);
  } catch (err) {
    console.warn("[moss] 지운 보드의 서버 내용을 받지 못해 서버 지우기를 미룬다", boardId, statusOf(err));
    return "retry";
  }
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
 * 보드의 서버 사본을 지우기 직전에 지금 멤버를 서버에 묻는다(캐시된 목록은 늦을 수 있다).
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
    // 공유 폴더 안 캔버스는 폴더 멤버 누구나 지울 수 있다 — 따로 공유한 캔버스만 멤버를 다시 본다.
    if (!summary.folderId) {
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
 * D9 → A: 소유자가 서버에 저장된 보드를 지우기 전에 부른다. 다른 멤버가 있으면
 * "멤버 N명의 보드에서도 사라집니다"를 묻고, 확정하면 그 자리에서 표시에 확인 당시 멤버
 * (approvedMemberIds)를 남긴다. undo 만료 뒤 지금 멤버가 그 안에 있을 때만 서버 사본을 지운다.
 * false면 호출자는 보드를 지우지 않는다. 멤버를 확인하지 못하면 수 없이 묻고, 승인 멤버를 남기지
 * 않는다 — 그 보드는 지울 때 소유자 혼자여야 서버 사본이 지워진다.
 */
export async function confirmBoardDeletion(boards: Board[]): Promise<boolean> {
  const byBoard = useShare.getState().byBoard;
  const targets = boards.filter((b) => {
    const info = byBoard[b.id];
    return info?.status === "shared" && info.role === "owner";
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

/**
 * finder-folders N5: 캔버스를 다른 폴더로 옮긴 뒤 서버 공유를 맞춘다. 로컬 옮기기가 끝난 뒤 부른다.
 *
 * - 도착 폴더가 공유 폴더 줄 안이면 그 폴더 id로 올린다 — 서버가 폴더를 바꾸고 그 멤버에게 연다.
 *   도착 줄에 아직 서버에 없는 폴더가 있으면 먼저 올린다.
 * - 공유 폴더 줄 밖으로 나갔으면 서버에서 지워 그 멤버에게 닫는다. 혼자 쓰는 보드로 되돌린다.
 * - 둘 다 공유 줄 밖이면 네트워크를 부르지 않는다.
 * 실패(오프라인·권한 없음)는 삼킨다 — 다음 syncMyBoards가 공유 줄 안의 것을 다시 올린다.
 */
export async function syncMovedBoard(
  boardId: string,
  oldFolderId: string | null,
  newFolderId: string | null,
): Promise<void> {
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const db = getDB();
  const folders = await db.folders.toArray();
  const toShared = sharedFolderOf(folders, newFolderId) !== null;
  const fromShared = sharedFolderOf(folders, oldFolderId) !== null;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }
  const userId = session.user.id;
  const board = await db.boards.get(boardId);
  if ((!toShared && !fromShared) || !board) {
    forgetPendingMove(userId, boardId);
    return;
  }
  // 공유받은 캔버스를 공유 줄 밖으로 뺀 것은 부르지 않는다 — unshare 가 모든 멤버에게서 지운다.
  // workspace 옮기기가 먼저 거절한다. 여기는 다른 길로 들어온 호출을 막는 둘째 문이다.
  if (!canMoveBoardTo(folders, { remote: board.remote, folderId: oldFolderId }, newFolderId)) {
    forgetPendingMove(userId, boardId);
    return;
  }
  // 서버에 알리기 전까지 표시해 둔다 — 실패하면 다음 syncMyBoards가 서버 자리로 되돌리지 않고 다시 알린다.
  rememberPendingMove(userId, boardId);

  if (toShared && newFolderId) {
    if (!(await ensureFolderChain(session, newFolderId))) return;
    const wasShared = useShare.getState().byBoard[boardId]?.status === "shared";
    try {
      const summary = await deps.api.share(boardId, board.name, session.accessToken, newFolderId);
      forgetPendingMove(userId, boardId);
      await recordBoardServerName(boardId, summary.name);
      useShare.getState().restoreShared(boardId, summary.role);
      if (!wasShared || !fromShared) {
        deps.uploadDoc(boardId, session.accessToken).catch(() => {
          /* 다음에 이 보드를 열면 sync가 올린다 */
        });
      }
    } catch {
      // 403(따로 공유 중)·오프라인 — 다음 syncMyBoards가 다시 시도한다.
    }
    return;
  }

  // 공유 폴더 밖으로 나갔다 — 서버 사본을 지워 폴더 멤버에게 닫는다.
  try {
    await deps.api.unshare(boardId, session.accessToken);
  } catch (err) {
    if (!(err instanceof AuthRequestError && err.status === 404)) return; // 다음 syncMyBoards가 다시 알린다.
  }
  forgetPendingMove(userId, boardId);
  await returnToSolo([boardId]);
}

/**
 * finder-folders N5: 폴더를 옮긴 뒤 서버 공유를 맞춘다. 로컬 옮기기가 끝난 뒤 부른다.
 *
 * - 도착 부모가 공유 폴더 줄 안이면 그 부모 id로 올리고, 안의 폴더·캔버스 가운데 서버에 없는 것을 올린다.
 * - 공유 폴더 안 폴더가 공유 줄 밖으로 나갔으면 서버에서 지운다(서버가 아래 폴더·캔버스까지 지운다).
 *   로컬은 아래 폴더의 공유 정보를 떼고 캔버스를 혼자 쓰는 보드로 되돌린다.
 * - 따로 공유를 연 꼭대기 폴더는 내 트리 안에서 자리만 바뀐다 — 서버는 그 자리를 모른다.
 */
export async function syncMovedFolder(
  folderId: string,
  oldParentId: string | null,
  newParentId: string | null,
): Promise<void> {
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const db = getDB();
  const folders = await db.folders.toArray();
  const folder = folders.find((f) => f.id === folderId);
  if (!folder || folder.share?.top) return;
  // 공유받은 폴더를 그 공유 밖으로 뺀 것은 부르지 않는다 — 폴더 unshare 가 모든 멤버의 트리를 지운다.
  // 옮긴 뒤의 목록이라 옛 부모 자리로 되돌려 판정한다.
  const before = folders.map((f) => (f.id === folderId ? { ...f, parentFolderId: oldParentId } : f));
  if (!canMoveFolderTo(before, folder, newParentId)) return;
  const toShared = sharedFolderOf(folders, newParentId) !== null;
  const fromShared = folder.share != null || sharedFolderOf(folders, oldParentId) !== null;
  if (!toShared && !fromShared) return;

  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }

  if (toShared && newParentId) {
    if (!(await ensureFolderChain(session, newParentId))) return;
    try {
      const res = await deps.folderApi.shareFolder(folder.id, folder.name, session.accessToken, newParentId);
      await db.folders.put({ ...folder, share: folderShareOf(res, session.user.id), serverName: res.name });
    } catch {
      return; // 403·오프라인 — 다음 syncMyBoards가 다시 시도한다.
    }
    await shareFolderTrees(session);
    return;
  }

  if (folder.share) {
    try {
      await deps.folderApi.unshareFolder(folder.id, session.accessToken);
    } catch (err) {
      if (!(err instanceof AuthRequestError && err.status === 404)) return;
    }
  }
  const subtree = folderSubtreeIds(await db.folders.toArray(), [folder.id]);
  const subFolders = (await db.folders.bulkGet(subtree)).filter((f): f is Folder => f != null);
  await db.folders.bulkPut(subFolders.map(withoutShare));
  const boards = await db.boards.where("folderId").anyOf(subtree).toArray();
  await returnToSolo(
    boards.filter((b) => useShare.getState().byBoard[b.id]?.status === "shared").map((b) => b.id),
  );
  useWorkspace.setState({ folders: await storage.loadFolders() });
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
    // 공유 폴더 안 캔버스면 그 폴더 줄도 이 기기에 있어야 Finder 에 자리가 생긴다.
    if (summary.folderId) {
      try {
        await applyServerFolders(await deps.folderApi.myFolders(session.accessToken), session.user.id);
      } catch {
        /* 폴더를 못 받아도 캔버스는 연다 — 다음 syncMyBoards가 폴더를 채운다 */
      }
    }
    await saveRemoteBoard(summary);
  }
  useShare.getState().restoreShared(summary.id, summary.role);

  const fresh = await storage.loadBoards();
  useWorkspace.setState({ boards: fresh, folders: await storage.loadFolders() });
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

/**
 * 이 기기에만 있는 보드(기본 캔버스 포함).
 * 공유 폴더 줄 안의 캔버스도 아니다 — 따로 저장하면 그 폴더에 넣지 못한다. 폴더 공유가 올린다.
 */
export async function listUploadCandidates(): Promise<Board[]> {
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const byBoard = useShare.getState().byBoard;
  const folders = await getDB().folders.toArray();
  return (await storage.loadBoards()).filter(
    (b) =>
      // moss/160: 기본 캔버스도 올린다 — 서버에서는 계정 기본 캔버스 id 로 바뀐다(accountHome.ts).
      (!b.isSystem || b.id === SYSTEM_BOARD_ID) &&
      !b.remote &&
      byBoard[b.id]?.status !== "shared" &&
      !sharedFolderOf(folders, b.folderId),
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
    // moss/160: 기본 캔버스는 행이 없어도 있다(이름·재질을 바꾸기 전에는 행을 만들지 않는다).
    if ((!board && id !== SYSTEM_BOARD_ID) || useShare.getState().byBoard[id]?.status === "shared") continue;
    if (tooLargeBoards.has(id)) continue;
    // 기본 캔버스의 서버 이름은 화면에 보이는 이름이다 — 비어 있으면 서버가 "이름 없는 보드"로 적는다.
    const name = id === SYSTEM_BOARD_ID ? systemBoardName(boards) : (board as Board).name;
    try {
      await useShare.getState().registerBoard(id, name);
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
 * moss/160: 로그인한 기기의 개인 캔버스를 모두 서버에 저장한다 — 기본 캔버스도 함께다.
 * 캔버스마다 켜는 단추도, 처음 한 번 고르는 창도 없다(결정 2026-12-15). 다른 계정의 데이터가 남은
 * 기기(mismatch)는 올리지 않는다 — AccountOwnerGuard 가 먼저 안내한다. 주인 기록이 아직 없는 기기는
 * 지금 계정이 주인이 되므로(claim) 올린다.
 * 기본 캔버스는 이 기기의 내용이 계정 기본 캔버스에 더해지도록 세션마다 한 번 내용을 올린다 —
 * 다른 기기가 먼저 만든 계정 기본 캔버스는 서버에 이미 있어 등록으로는 올라가지 않는다.
 */
export async function registerLocalBoards(): Promise<void> {
  const userId = useAuth.getState().user?.id;
  if (!userId) return;
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  if (resolveLocalOwner(useStorage.getState().settings?.ownerUserId, userId) === "mismatch") return;
  const ids = (await listUploadCandidates()).map((b) => b.id).filter((id) => id !== SYSTEM_BOARD_ID);
  // 기본 캔버스 행이 아직 없는 기기도 기본 캔버스를 올린다.
  if (homeSyncable(userId) && useShare.getState().byBoard[SYSTEM_BOARD_ID]?.status !== "shared") {
    ids.unshift(SYSTEM_BOARD_ID);
  }
  const result = ids.length > 0 ? await registerBoards(ids) : null;
  await pushHomeOnce(userId, result?.registered.includes(SYSTEM_BOARD_ID) === true);
}

/**
 * 이 기기의 기본 캔버스를 이 계정의 계정 기본 캔버스로 맞춰도 되는가. 기기 데이터가 다른 계정의
 * 것(mismatch)이거나 계정 id 로 서버 id 를 못 정하면(UUID 아님) 맞추지 않는다.
 */
function homeSyncable(userId: string): boolean {
  if (accountHomeBoardId(userId) === null) return false;
  return resolveLocalOwner(useStorage.getState().settings?.ownerUserId, userId) !== "mismatch";
}

/** 이 세션에서 기본 캔버스 내용을 올린 계정. 계정이 바뀌면 다시 올린다. */
let homePushedFor: string | null = null;

async function pushHomeOnce(userId: string, justRegistered: boolean): Promise<void> {
  if (homePushedFor === userId) return;
  if (justRegistered) {
    homePushedFor = userId; // registerBoards 가 방금 올렸다.
    return;
  }
  const info = useShare.getState().byBoard[SYSTEM_BOARD_ID];
  if (info?.status !== "shared" || info.unconfirmed) return;
  let session;
  try {
    session = await useAuth.getState().ensureSession();
  } catch {
    return;
  }
  homePushedFor = userId;
  // 보고 있는 중이면 uploadDoc 은 건너뛴다 — CollabSession 연결이 같은 일을 한다.
  await deps.uploadDoc(SYSTEM_BOARD_ID, session.accessToken).catch(() => {
    homePushedFor = null; // 다음 동기화가 다시 올린다.
  });
}
