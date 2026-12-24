"use client";

/**
 * 새 주소 쪽: 옛 주소의 자료를 하나씩 받아 합친다.
 *
 * - 보드 내용은 Yjs 로 합친다. 새 주소에서 고치거나 지운 것이 이긴다.
 * - 보드·폴더·휴지통은 한 번 옮긴 id 를 적어 둔다. 새 주소에서 지운 것을 다시 눌러도 되살리지 않는다.
 * - 쓴 뒤 저장소를 다시 읽어 확인한 것만 옮긴 것으로 센다.
 */
import * as Y from "yjs";
import { normalizeBoardId } from "@/state/boardIds";
import { resolveLocalOwner } from "@/state/auth/localOwner";
import { useAuth } from "@/state/auth";
import { getDB, type Board, type Folder } from "@/state/db/schema";
import { listBlobs, putBlob } from "@/state/db/opfs";
import { syncMyBoards } from "@/state/membership";
import { useStorage } from "@/state/storage";
import { readConnections, readNotes, strokesMap } from "@/state/ydoc/model";
import { UNTRACKED_ORIGIN } from "@/state/ydoc/origin";
import { writeToBoardDoc } from "@/state/ydoc/writeThrough";
import { MoveDisconnectedError, type MoveManifest, type MoveRequest } from "./protocol";
import { coversUpdate, readStoredBoardUpdate } from "./storedDoc";

export const MOVE_KINDS = ["boards", "cards", "lines", "strokes", "files", "trash", "folders"] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];
export type MoveCounts = Record<MoveKind, { moved: number; total: number }>;

export interface MoveReport {
  counts: MoveCounts;
  complete: boolean;
}

export class MoveAccountError extends Error {
  constructor() {
    super("옛 주소와 새 주소의 계정이 달라요");
    this.name = "MoveAccountError";
  }
}

const LEDGER_KEY = "moss:moveLedger";
/** 옮기는 동안 옛 주소가 바뀌면 처음부터 다시 받는다. 이만큼 되풀이해도 바뀌면 덜 끝난 것으로 둔다. */
const MAX_PASSES = 3;

function readLedger(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(LEDGER_KEY) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function emptyCounts(): MoveCounts {
  return Object.fromEntries(MOVE_KINDS.map((k) => [k, { moved: 0, total: 0 }])) as MoveCounts;
}

export function isComplete(counts: MoveCounts): boolean {
  return MOVE_KINDS.every((k) => counts[k].moved === counts[k].total);
}

export async function receiveMove(
  request: MoveRequest,
  onProgress: (counts: MoveCounts) => void = () => {},
): Promise<MoveReport> {
  const session = await useAuth.getState().ensureSession();
  for (let pass = 1; ; pass++) {
    const manifest = await request("manifest", null);
    const counts = await receiveOnce(manifest, session.user.id, request, onProgress);
    const complete = isComplete(counts);
    const { changed } = await request("finish", { complete });
    if (!changed) return { counts, complete };
    if (pass >= MAX_PASSES) return { counts, complete: false };
  }
}

async function receiveOnce(
  manifest: MoveManifest,
  userId: string,
  request: MoveRequest,
  onProgress: (counts: MoveCounts) => void,
): Promise<MoveCounts> {
  const storage = useStorage.getState();
  if (!storage.initialized) await storage.init();
  const owner = resolveLocalOwner(useStorage.getState().settings?.ownerUserId, userId);
  if ((manifest.account !== null && manifest.account !== userId) || owner === "mismatch") {
    throw new MoveAccountError();
  }
  await storage.updateSettings({
    ownerUserId: userId,
    ...(manifest.aiOptOutGlobal ? { aiOptOutGlobal: true } : {}),
  });
  // 서버에 있는 보드와 폴더를 먼저 연다 — 그 위에 이 기기에만 있던 것을 더한다.
  await syncMyBoards();

  const counts = emptyCounts();
  counts.boards.total = manifest.boards.length;
  counts.folders.total = manifest.folders.length;
  counts.trash.total = manifest.trash.length;
  counts.files.total = manifest.files.length;
  const report = () => onProgress(structuredClone(counts));
  report();

  const ledger = readLedger();
  const remember = (key: string) => {
    ledger.add(key);
    localStorage.setItem(LEDGER_KEY, JSON.stringify([...ledger]));
  };

  await receiveFolders(manifest.folders, ledger, remember);

  const broken = new Set(manifest.brokenBoards);
  const deleted = await deletedBoards(userId);
  for (const board of manifest.boards) {
    const update = await request("board", { id: board.id });
    const size = update ? measure(update) : { cards: 0, lines: 0, strokes: 0 };
    counts.cards.total += size.cards;
    counts.lines.total += size.lines;
    counts.strokes.total += size.strokes;
    report();
    const ok = await attempt(`board:${board.id}`, () =>
      receiveBoard(board, update, ledger, remember, deleted),
    );
    if (ok && !broken.has(board.id)) {
      counts.boards.moved += 1;
      counts.cards.moved += size.cards;
      counts.lines.moved += size.lines;
      counts.strokes.moved += size.strokes;
    }
    report();
  }

  const have = new Map((await listBlobs()).map((f) => [f.name, f.size]));
  for (const file of manifest.files) {
    const ok =
      have.get(file.name) === file.size ||
      (await attempt(`file:${file.name}`, () => receiveFile(file, request)));
    if (ok) counts.files.moved += 1;
    report();
  }

  await receiveTrash(manifest, ledger, remember);
  await syncMyBoards();
  // 있거나, 예전에 옮긴 뒤 새 주소에서 되살리거나 지운 것이면 옮긴 것이다.
  counts.trash.moved = manifest.trash.filter((e) => ledger.has(`trash:${e.id}`)).length;
  counts.folders.moved = manifest.folders.filter((f) => ledger.has(`folder:${f.id}`)).length;
  report();
  return counts;
}

/** 하나가 실패해도 나머지는 옮긴다. 연결이 끊긴 것은 전체를 멈춘다. */
async function attempt(what: string, run: () => Promise<boolean>): Promise<boolean> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof MoveDisconnectedError) throw err;
    console.warn("[moss] 옮기지 못했어요", what, err);
    return false;
  }
}

function measure(update: Uint8Array): { cards: number; lines: number; strokes: number } {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  const size = {
    cards: readNotes(doc).length,
    lines: readConnections(doc).length,
    strokes: strokesMap(doc).size,
  };
  doc.destroy();
  return size;
}

/** 새 주소에서 이미 지운 보드. 다시 만들지 않는다. */
async function deletedBoards(userId: string): Promise<Set<string>> {
  const marks = await getDB().serverDeletes.where("userId").equals(userId).toArray();
  return new Set([
    ...(useStorage.getState().settings?.deletedBoardIds ?? []),
    ...marks.map((m) => m.boardId),
  ]);
}

async function receiveFolders(
  folders: Folder[],
  ledger: Set<string>,
  remember: (key: string) => void,
): Promise<void> {
  const db = getDB();
  for (const folder of folders) {
    const key = `folder:${folder.id}`;
    if (ledger.has(key)) continue;
    const existing = await db.folders.get(folder.id);
    // 서버가 먼저 연 공유 폴더는 내 폴더 안의 자리와 아직 못 올린 이름을 모른다. 옛 것으로 채운다.
    await db.folders.put(
      existing
        ? {
            ...existing,
            ...mergedName(existing, folder),
            remote: folder.remote,
            parentFolderId: existing.parentFolderId ?? folder.parentFolderId,
          }
        : folder,
    );
    remember(key);
  }
}

/**
 * 새 주소에서 바꾼 이름은 그대로 두고, 아니면 옛 이름을 쓴다. serverName 은 옛 것만 믿는다 — 옛 행에 없으면
 * 비워 두어야 다음 동기화가 옛 주소에서 못 올린 이름을 서버 이름으로 덮지 않고 올린다.
 */
function mergedName(
  existing: { name: string; serverName?: string },
  old: { name: string; serverName?: string },
): { name: string; serverName?: string } {
  const touched = existing.name !== "" && existing.name !== existing.serverName;
  if (touched || old.name === "") return { name: existing.name, serverName: existing.serverName };
  return { name: old.name, serverName: old.serverName };
}

function mergeBoardRow(existing: Board, old: Board): Board {
  return {
    ...existing,
    ...mergedName(existing, old),
    remote: old.remote,
    folderId: existing.folderId ?? old.folderId,
    wallMaterial: existing.wallMaterial ?? old.wallMaterial,
    createdAt: Math.min(existing.createdAt, old.createdAt),
    lastOpenedAt: Math.max(existing.lastOpenedAt, old.lastOpenedAt),
  };
}

async function receiveBoard(
  board: Board,
  update: Uint8Array | null,
  ledger: Set<string>,
  remember: (key: string) => void,
  deleted: Set<string>,
): Promise<boolean> {
  const db = getDB();
  const key = `board:${board.id}`;
  const existing = await db.boards.get(board.id);
  if (!existing && (ledger.has(key) || deleted.has(board.id))) return true;
  if (!ledger.has(key)) await db.boards.put(existing ? mergeBoardRow(existing, board) : board);
  if (update) {
    await writeToBoardDoc(board.id, (doc) => Y.applyUpdate(doc, update, UNTRACKED_ORIGIN), { closeNow: true });
    if (!(await waitStored(board.id, update))) return false;
    await mirrorBoard(board.id);
  }
  remember(key);
  return true;
}

/** 문서 저장은 뒤에서 끝난다. 저장소를 다시 읽어 받은 내용이 다 있을 때까지 기다린다. */
async function waitStored(boardId: string, update: Uint8Array): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (coversUpdate(await readStoredBoardUpdate(boardId), update)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** 검색·표·휴지통이 읽는 목록을 합친 문서에 맞춘다. */
async function mirrorBoard(boardId: string): Promise<void> {
  const stored = await readStoredBoardUpdate(boardId);
  if (!stored) return;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, stored);
  const notes = readNotes(doc);
  const lines = readConnections(doc);
  doc.destroy();
  const db = getDB();
  await db.transaction("rw", [db.notes, db.connections, db.trash, db.trashConnections], async () => {
    for (const note of notes) {
      if (await db.trash.get(note.id)) continue;
      const prev = await db.notes.get(note.id);
      await db.notes.put({
        ...note,
        boardId: normalizeBoardId(note.boardId),
        lastVisitedAt: prev?.lastVisitedAt ?? note.updatedAt,
      });
    }
    for (const line of lines) {
      if (!(await db.trashConnections.get(line.id))) await db.connections.put(line);
    }
  });
}

async function receiveFile(file: { name: string; size: number }, request: MoveRequest): Promise<boolean> {
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  while (offset < file.size) {
    const part = await request("file", { name: file.name, offset });
    if (part.byteLength === 0) return false;
    parts.push(part);
    offset += part.byteLength;
  }
  await putBlob(file.name, new Blob(parts));
  return (await listBlobs()).some((f) => f.name === file.name && f.size === file.size);
}

async function receiveTrash(
  manifest: MoveManifest,
  ledger: Set<string>,
  remember: (key: string) => void,
): Promise<void> {
  const db = getDB();
  for (const entry of manifest.trash) {
    const key = `trash:${entry.id}`;
    if (ledger.has(key)) continue;
    const lines = manifest.trashConnections.filter(
      (c) => c.sourceNoteId === entry.id || c.targetNoteId === entry.id,
    );
    await db.transaction("rw", [db.notes, db.trash, db.connections, db.trashConnections], async () => {
      if (await db.notes.get(entry.id)) return; // 다른 기기에서 이미 되살렸다.
      if (!(await db.trash.get(entry.id))) await db.trash.put(entry);
      for (const line of lines) {
        if (!(await db.connections.get(line.id))) await db.trashConnections.put(line);
      }
    });
    remember(key);
  }
}
