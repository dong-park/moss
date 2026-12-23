"use client";

/**
 * local-promise n5 (T15) — 첫 벽 공유.
 *
 * 첫 벽은 시스템 보드다. 모든 기기가 같은 고정 UUID를 쓰므로 그대로 서버에 올리면 다른 사람의
 * 첫 벽과 행이 겹친다. 그래서 공유하는 순간 같은 내용을 새 id의 새 벽으로 옮겨 그 벽을 공유하고,
 * 첫 벽은 이 기기에만 남는다.
 *
 * 순서: 로그인 확인 → 새 벽 만들기 → 메모·연결선 옮기기 → 새 벽 공유 시작 → 새 벽으로 이동.
 * 로그인을 가장 먼저 받아 실패하면 아무것도 건드리지 않는다. 공유가 실패하면 옮긴 것을 되돌리고
 * 새 벽을 지운다 — 내용은 첫 벽에 그대로 있다.
 *
 * "복사 후 비움" 대신 "옮기고 되돌림"을 고른 이유: 복사는 메모 id를 새로 매겨야 해서 판·연결선
 * 참조를 전부 다시 이어야 하고, 같은 첨부 파일을 두 메모가 가리키게 된다. 옮기기는 같은 id를
 * 그대로 두므로 어느 순간에 끊겨도 메모는 둘 중 한 보드에 한 벌로 남는다.
 */
import type { Board, Connection, Note, WallStroke } from "@/state/db/schema";
import { getDB } from "@/state/db/schema";
import { SYSTEM_BOARD_ID, isSystemBoardNote, newBoardId } from "@/state/boardIds";
import { flushAll } from "@/state/cardPersist";
import { useStorage } from "@/state/storage";
import { blockWallInput } from "@/state/marker/inputGate";
import { deleteBoardDoc, discardBoardDocByKey, docKeyForBoard, getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import {
  applyStrokeChanges,
  deleteConnection,
  deleteNote,
  putConnection,
  putNote,
  readConnections,
  readNotes,
  readStrokes,
  toSharedNote,
} from "@/state/ydoc/model";
import { forgetSharedSnapshot, setSharedSnapshot } from "@/state/ydoc/sharedSnapshot";
import { writeBoardRecord, writeToBoardDoc } from "@/state/ydoc/writeThrough";
import { isLegacyBoardNote, useWorkspace } from "@/state/workspace";
import {
  ShareStartError,
  assertDeviceOwner,
  cleanupStaleServerRows,
  ensureShareSession,
  useShare,
  type ShareLeftover,
} from "./store";
import { acquireShareStartLock } from "./startLock";

/** 첫 벽에서 새 벽으로 옮길 것. */
export interface FirstWallPlan {
  notes: Note[];
  connections: Connection[];
  /** wall-marker n1: 첫 벽에 그은 마카 획. 메모와 함께 새 벽으로 간다(획 id는 그대로, 보드만 바뀐다). */
  strokes: WallStroke[];
  /** 새 벽 이름 — 첫 벽 제목이 있으면 그 제목, 없으면 빈 문자열(= 이름 없는 보드). */
  name: string;
}

/**
 * 첫 벽에서 무엇이 새 벽으로 가는지 정한다. 읽기만 한다.
 *
 * 옛 파일함 카드는 옮기지 않는다 — 폴더는 Finder 안에만 있다.
 * 원본은 보드 문서이고 Dexie는 미러다 — 문서에 없는 옛 행은 미러로 채운다.
 */
export async function planFirstWallMove(): Promise<FirstWallPlan> {
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const db = getDB();

  const handle = getOrOpenBoardDoc(SYSTEM_BOARD_ID);
  try {
    await handle.whenLoaded;
  } catch (err) {
    discardBoardDocByKey(docKeyForBoard(SYSTEM_BOARD_ID));
    throw err;
  }

  const mirror = new Map<string, Note>();
  for (const row of await db.notes.filter(isSystemBoardNote).toArray()) mirror.set(row.id, row);
  const byId = new Map<string, Note>();
  for (const shared of readNotes(handle.doc)) {
    const local = mirror.get(shared.id);
    byId.set(shared.id, {
      ...local,
      ...shared,
      lastVisitedAt: local?.lastVisitedAt ?? shared.updatedAt,
    });
  }
  for (const [id, row] of mirror) if (!byId.has(id)) byId.set(id, row);

  const boards = await storage.loadBoards();
  const notes = [...byId.values()].filter((n) => !isLegacyBoardNote(n));

  // 연결선은 양 끝이 모두 옮겨지는 것만 함께 간다. 한쪽이 남으면 첫 벽에 그대로 둔다 — 화면은
  // 양 끝이 현재 카드일 때만 그리므로 남은 선은 보이지 않는다.
  const moved = new Set(notes.map((n) => n.id));
  const connections = new Map<string, Connection>();
  for (const c of readConnections(handle.doc)) connections.set(c.id, c);
  for (const c of await db.connections.toArray()) if (!connections.has(c.id)) connections.set(c.id, c);
  const wholeConnections = [...connections.values()].filter(
    (c) => moved.has(c.sourceNoteId) && moved.has(c.targetNoteId),
  );

  // 벽 획은 메모와 달리 서로 이어진 것이 없어 전부 간다. 원본은 문서 하나뿐이다(로컬 미러 없음).
  const strokes = readStrokes(handle.doc);

  const first = boards.find((b) => b.id === SYSTEM_BOARD_ID);
  return {
    notes,
    connections: wholeConnections,
    strokes,
    name: first?.name?.trim() ?? "",
  };
}

/** 메모·연결선·벽 획을 `from` 보드에서 `to` 보드로 옮긴다. 대상에 먼저 쓰고 원본에서 지운다. */
async function moveContents(plan: FirstWallPlan, fromId: string, toId: string): Promise<void> {
  if (plan.notes.length === 0 && plan.connections.length === 0 && plan.strokes.length === 0) return;
  const moved: Note[] = plan.notes.map((n) => ({ ...n, boardId: toId }));
  const movedStrokes: WallStroke[] = plan.strokes.map((st) => ({ ...st, boardId: toId }));

  // 메모는 미러 먼저 — 문서 쓰기가 끊겨도 메모는 둘 중 한 보드에 남는다. 벽 획은 문서만 있다.
  const db = getDB();
  await db.notes.bulkPut(moved);

  await writeToBoardDoc(toId, (doc) => {
    for (const note of moved) putNote(doc, note);
    for (const c of plan.connections) putConnection(doc, c);
    applyStrokeChanges(doc, { put: movedStrokes });
  });
  await writeToBoardDoc(fromId, (doc) => {
    for (const c of plan.connections) deleteConnection(doc, c.id);
    for (const note of plan.notes) deleteNote(doc, note.id);
    applyStrokeChanges(doc, { remove: plan.strokes.map((st) => st.id) });
  });
  for (const note of moved) {
    forgetSharedSnapshot(note.id);
    setSharedSnapshot(note.id, toSharedNote(note));
  }
}

/**
 * moss/160: 기본 캔버스가 계정 기본 캔버스로 서버에 있으면(로그인한 기기끼리 맞춘다) 옮기지 않고 복사한다.
 * 옮기면 기본 캔버스에서 지운 것이 계정 기본 캔버스 문서를 따라 같은 계정의 다른 기기에서도 사라진다.
 * 복사는 메모·연결선·벽 획에 새 id 를 매기고 연결선 끝과 메모판(frameId) 참조를 새 id 로 다시 잇는다.
 * 첨부는 같은 로컬 참조를 가리키고, 새 벽이 공유된 뒤 backfill 이 새 벽 경로로 올린다.
 */
export function copyPlan(plan: FirstWallPlan, makeId: (prefix: string) => string = freshId): FirstWallPlan {
  const ids = new Map<string, string>();
  for (const n of plan.notes) ids.set(n.id, makeId("c"));
  const remap = (id: string | undefined) => (id !== undefined ? ids.get(id) ?? id : undefined);
  return {
    name: plan.name,
    notes: plan.notes.map((n) => {
      const next: Note = { ...n, id: ids.get(n.id) as string };
      if (n.frameId !== undefined) next.frameId = remap(n.frameId);
      return next;
    }),
    connections: plan.connections.map((c) => ({
      ...c,
      id: makeId("k"),
      sourceNoteId: ids.get(c.sourceNoteId) as string,
      targetNoteId: ids.get(c.targetNoteId) as string,
    })),
    strokes: plan.strokes.map((st) => {
      const next: WallStroke = { ...st, id: makeId("s") };
      if (st.frameId !== undefined) next.frameId = remap(st.frameId);
      return next;
    }),
  };
}

function freshId(prefix: string): string {
  return `${prefix}-${newBoardId()}`;
}

/** 복사한 것만 대상 보드에 쓴다. 원본(기본 캔버스)은 건드리지 않는다. */
async function writeCopy(copy: FirstWallPlan, toId: string): Promise<void> {
  const notes: Note[] = copy.notes.map((n) => ({ ...n, boardId: toId }));
  const strokes: WallStroke[] = copy.strokes.map((st) => ({ ...st, boardId: toId }));
  await getDB().notes.bulkPut(notes);
  await writeToBoardDoc(toId, (doc) => {
    for (const note of notes) putNote(doc, note);
    for (const c of copy.connections) putConnection(doc, c);
    applyStrokeChanges(doc, { put: strokes });
  });
  for (const note of notes) setSharedSnapshot(note.id, toSharedNote(note));
}

/** 복사 실패를 되돌린다 — 기본 캔버스는 처음부터 그대로라 새 벽과 복사한 미러 행만 지운다. */
async function discardCopy(copy: FirstWallPlan, newId: string): Promise<void> {
  try {
    await getDB().notes.bulkDelete(copy.notes.map((n) => n.id));
    for (const n of copy.notes) forgetSharedSnapshot(n.id);
    await useStorage.getState().removeBoard(newId);
    await deleteBoardDoc(newId);
  } catch {
    /* 지우지 못한 새 벽은 남는다 — 기본 캔버스 내용은 그대로다 */
  }
  useShare.getState().forgetBoard(newId);
  try {
    await refreshBoards();
  } catch {
    /* 목록은 다음 갱신에 맞춰진다 */
  }
}

async function refreshBoards(): Promise<void> {
  const boards = await useStorage.getState().loadBoards();
  useWorkspace.setState({ boards });
}

/**
 * 옮기기를 되돌리고 새 벽을 지운다. 내용을 첫 벽에 되돌리지 못하면 새 벽은 지우지 않는다 —
 * 내용이 거기 있다. 되돌리기를 끝까지 마쳤는지 돌려준다.
 */
async function rollback(plan: FirstWallPlan, newId: string): Promise<boolean> {
  // 되돌리는 동안에도 벽 획 입력을 받지 않는다(옮기는 쪽이 읽은 목록과 어긋나지 않게).
  const release = blockWallInput();
  try {
    return await rollbackBlocked(plan, newId);
  } finally {
    release();
  }
}

async function rollbackBlocked(plan: FirstWallPlan, newId: string): Promise<boolean> {
  try {
    await moveContents(plan, newId, SYSTEM_BOARD_ID);
  } catch {
    return false;
  }
  try {
    await useStorage.getState().removeBoard(newId);
    await deleteBoardDoc(newId);
  } catch {
    /* 지우지 못한 빈 벽은 남는다 — 내용은 이미 첫 벽에 돌아와 있다 */
  }
  useShare.getState().forgetBoard(newId);
  try {
    await refreshBoards();
  } catch {
    /* 목록은 다음 갱신에 맞춰진다 */
  }
  return true;
}

/** 되돌리지 못했으면 내용이 있는 새 벽 id를 오류에 싣는다. 시트가 그 벽으로 가는 길을 준다. */
function notRestored(restored: boolean, newId: string): ShareLeftover {
  return restored ? {} : { contentNotRestored: true, contentBoardId: newId };
}

/** 기본 캔버스가 계정 기본 캔버스로 서버와 맞춰지는 중인가(moss/160). */
function isHomeSynced(): boolean {
  const info = useShare.getState().byBoard[SYSTEM_BOARD_ID];
  return info?.status === "shared" && !info.unconfirmed;
}

let running: Promise<string> | null = null;

/**
 * 탭 사이에서 첫 벽 공유를 한 번에 하나로 묶는 락 키. 새 벽 id는 탭마다 새로 만들어져서 벽별
 * 시작 락(`startShare`)이 두 탭을 겹쳐 주지 못한다 — 두 탭이 같은 메모를 서버 벽 두 개에 올리고,
 * 실패한 쪽의 되돌리기가 다른 쪽이 옮긴 내용을 되돌린다. 그래서 첫 벽 자체에 고정 키를 쓴다.
 */
const FIRST_WALL_LOCK_KEY = "first-wall";

/**
 * 첫 벽을 새 벽으로 옮겨 공유한다. 서버가 받은 뒤 새 벽 id를 돌려주고, 그 벽으로 이동해 둔다.
 * 실패하면 `ShareStartError`를 던지고 첫 벽은 손대기 전 그대로다. 이미 진행 중이면 같은 결과를 기다린다.
 * 다른 탭이 첫 보드를 공유하는 중이면 아무것도 건드리지 않고 `elsewhere` 이유로 멈춘다.
 */
export function shareFirstWall(): Promise<string> {
  if (running) return running;
  running = runLocked().finally(() => {
    running = null;
  });
  return running;
}

async function runLocked(): Promise<string> {
  const lock = acquireShareStartLock(FIRST_WALL_LOCK_KEY);
  if (!lock) {
    throw new ShareStartError("elsewhere", new Error("다른 창에서 첫 보드를 공유하는 중이에요"));
  }
  // 락을 얻은 뒤에는 이 try 밖에서 던지는 길이 없다 — 락과 heartbeat 가 새지 않는다.
  try {
    return await run();
  } finally {
    lock.release();
  }
}

async function run(): Promise<string> {
  // 1. 로그인 — 실패하면 벽도 서버도 건드리지 않는다.
  let session;
  try {
    session = await ensureShareSession(true);
  } catch (err) {
    throw new ShareStartError("login", err);
  }
  // 다른 계정의 첫 벽이면 옮기기 전에 멈춘다 — `account` 이유로 던진다.
  await assertDeviceOwner(session);
  // 지난 시도가 남긴 서버 행을 먼저 정리한다. 이번 공유는 새 id를 쓰므로 못 지워도 막지 않는다.
  await cleanupStaleServerRows(session).catch(() => []);

  // 2. 대기 중인 카드 저장을 먼저 비운다 — 옮긴 뒤에 옛 보드로 다시 쓰이지 않게.
  //    읽기(plan)부터 옮기기 끝까지 벽 획 입력을 받지 않는다 — 읽은 뒤에 그은 획이 첫 벽에 남지 않게.
  const unblock = blockWallInput();
  let plan: FirstWallPlan;
  try {
    await flushAll();
    plan = await planFirstWallMove();
  } catch (err) {
    unblock();
    throw err;
  }

  // 3. 새 벽을 만든다.
  const storage = useStorage.getState();
  const newId = newBoardId();
  // moss/160: 계정 기본 캔버스로 동기화 중이면 옮기지 않고 복사한다(다른 기기의 기본 캔버스를 비우지 않게).
  const copy = isHomeSynced() ? copyPlan(plan) : null;
  let created = false;
  try {
    await storage.saveBoard({ id: newId, name: plan.name, isSystem: false });
    created = true;
    const board = (await storage.loadBoards()).find((b) => b.id === newId) as Board;
    await writeBoardRecord(board);
    await refreshBoards();

    // 4. 내용을 옮긴다(동기화 중이면 복사한다).
    if (copy) await writeCopy(copy, newId);
    else await moveContents(plan, SYSTEM_BOARD_ID, newId);
  } catch (err) {
    let restored = true;
    if (created && copy) await discardCopy(copy, newId);
    else if (created) restored = await rollback(plan, newId);
    unblock();
    throw new ShareStartError("share", err, notRestored(restored, newId));
  }
  unblock();

  // 5. 새 벽을 공유한다. 로그인은 위에서 끝났다.
  try {
    await useShare.getState().startShare(newId, plan.name, { login: true });
    if (useShare.getState().byBoard[newId]?.status !== "shared") {
      throw new Error("공유가 시작되지 않았어요");
    }
  } catch (err) {
    if (copy) {
      // 복사였다 — 기본 캔버스는 그대로다. 새 벽만 지운다.
      await discardCopy(copy, newId);
      if (err instanceof ShareStartError) throw err;
      throw new ShareStartError("share", err);
    }
    const restored = await rollback(plan, newId);
    if (err instanceof ShareStartError) {
      if (restored) throw err;
      throw new ShareStartError(err.reason, err, {
        serverRowLeft: err.serverRowLeft,
        contentUnconfirmed: err.contentUnconfirmed,
        ...notRestored(false, newId),
      });
    }
    throw new ShareStartError("share", err, notRestored(restored, newId));
  }

  // 6. 새 벽으로 이동한다. 첫 벽은 비어 이 기기에 남는다(동기화 중이면 복사라 그대로 남는다).
  await useWorkspace.getState().navigateToBoard(newId);
  return newId;
}
