import JSZip from "jszip";
import {
  DEFAULT_SETTINGS,
  getDB,
  type Board,
  type LegacyBoard,
  type Connection,
  type EmbeddingCacheEntry,
  type Folder,
  type Note,
  type Settings,
} from "../db/schema";
import { putBlob } from "../db/opfs";
import { normalizeTitle } from "../memoTitle";
import { useWorkspace } from "../workspace";
import { SYSTEM_BOARD_ID, normalizeBoardId } from "../boardIds";
import { ensureSystemBoardRow } from "../db/systemBoardMigration";
import { getActiveBoardDoc } from "@/state/ydoc/activeDoc";
import {
  clearBoardRecords,
  clearSharedSnapshots,
  putBoard,
  putConnection,
  putNote,
  writeToBoardDoc,
} from "@/state/ydoc";
import { partitionImportNotes } from "./partitionImportNotes";
import { planFolderMigration } from "../folderMigration";
import { validateManifest } from "./validateManifest";
import type { ImportReport, MossBundleManifest } from "./types";

export type ImportRejectReason =
  | "empty_file"
  | "not_zip"
  | "manifest_missing"
  | "manifest_not_found"
  | "invalid_version"
  | "invalid_schema_version"
  | "schema_too_old"
  | "schema_too_new"
  | "invalid_structure";

export class ImportRejectedError extends Error {
  constructor(public readonly reason: ImportRejectReason) {
    super(reason);
    this.name = "ImportRejectedError";
  }
}

/**
 * 가져온 settings.json에서 사용자 설정만 화이트리스트로 뽑는다. 이전 이력
 * (migratedDocs·migrationFailures·dexieMigrationVersion)은 가져온 쪽의 부팅
 * 상태를 오염시키므로 버린다.
 */
function pickUserSettings(raw: Settings | null): Settings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  return {
    id: "singleton",
    aiOptOutGlobal: raw.aiOptOutGlobal ?? DEFAULT_SETTINGS.aiOptOutGlobal,
    persistGranted: raw.persistGranted ?? DEFAULT_SETTINGS.persistGranted,
    storageQuotaShown: raw.storageQuotaShown ?? DEFAULT_SETTINGS.storageQuotaShown,
    uiLocale: DEFAULT_SETTINGS.uiLocale,
    installPromptShown: raw.installPromptShown ?? DEFAULT_SETTINGS.installPromptShown,
  };
}

/**
 * 신뢰 경계 — boards.json은 사용자가 만든 파일일 수 있다. id는 문자열·유일해야
 * 하고 시스템 보드 id는 쓰기를 가로채므로 거부한다.
 */
function validateImportedBoards(boards: Board[]): void {
  const seen = new Set<string>();
  for (const raw of boards as unknown[]) {
    const board = raw as Partial<Board> | null;
    if (!board || typeof board.id !== "string" || board.id === "") {
      throw new ImportRejectedError("invalid_structure");
    }
    // 내보내기가 isSystem 행을 빼므로 경계도 같은 기준으로 거부한다.
    if (board.id === SYSTEM_BOARD_ID || board.isSystem) {
      throw new ImportRejectedError("invalid_structure");
    }
    if (seen.has(board.id)) {
      throw new ImportRejectedError("invalid_structure");
    }
    seen.add(board.id);
  }
}

/**
 * n23 P1-2 / 재심사 2R-5: 가져온 메모의 boardId는 null이거나 문자열이어야 한다.
 * 시스템 보드는 스토리지에서 null로 표현하므로 문자열 "system"은 시스템 문서를
 * 가로채는 입력이라 거부하고, 빈 문자열도 거부한다. merge에서는 boardId가 번들
 * boards id 또는 기존 Dexie boards id여야 한다(허용 집합 밖이면 거부).
 */
function validateImportedNotes(
  notes: Note[],
  allowedBoardIds: Set<string>,
): void {
  for (const note of notes as unknown[]) {
    const n = note as Partial<Note> | null;
    if (!n) continue;
    const b = n.boardId;
    // n1: null(레거시)과 시스템 보드 UUID는 항상 허용한다 — 전자는 시스템 보드로
    // 정규화되고, 후자는 번들에 보드 행이 없어도 가져온 쪽의 시스템 보드로 간다.
    if (b === undefined || b === null || b === SYSTEM_BOARD_ID) continue;
    if (typeof b !== "string" || b === "") {
      throw new ImportRejectedError("invalid_structure");
    }
    if (!allowedBoardIds.has(b)) {
      throw new ImportRejectedError("invalid_structure");
    }
  }
}

/** n23 P1-10: 문서를 동시에 여는 수를 제한한다 — overwrite가 보드 전부를 한꺼번에
 * 열면 IndexedDB 연결·메모리가 급증한다. */
export const IMPORT_DOC_CONCURRENCY = 4;

export async function forEachWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

interface ParsedBundle {
  manifest: MossBundleManifest;
  notes: unknown[];
  boards: Board[];
  /** finder-folders N2: 폴더 목록. N2 전 번들에는 없다. */
  folders: Folder[];
  connections: Connection[];
  embeddings: EmbeddingCacheEntry[];
  settings: Settings;
  attachmentFiles: Map<string, Blob>;
}

/** 신뢰 경계 — folders.json 은 id·이름이 문자열인 행만 받는다. */
function sanitizeImportedFolders(raw: unknown): Folder[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Folder[] = [];
  for (const r of raw as Partial<Folder>[]) {
    if (!r || typeof r.id !== "string" || r.id === "" || seen.has(r.id)) continue;
    seen.add(r.id);
    const now = Date.now();
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name : "",
      parentFolderId: typeof r.parentFolderId === "string" ? r.parentFolderId : null,
      createdAt: typeof r.createdAt === "number" ? r.createdAt : now,
      updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : now,
    });
  }
  return out;
}

function parseEmbedding(raw: {
  noteId: string;
  contentHash: string;
  vector: number[];
  updatedAt: number;
}): EmbeddingCacheEntry {
  return {
    noteId: raw.noteId,
    contentHash: raw.contentHash,
    vector: new Float32Array(raw.vector),
    updatedAt: raw.updatedAt,
  };
}

async function parseMossZip(file: Blob): Promise<ParsedBundle> {
  if (file.size === 0) throw new ImportRejectedError("empty_file");

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new ImportRejectedError("not_zip");
  }

  const manifestFile = zip.file("manifest.json");
  if (!manifestFile) throw new ImportRejectedError("manifest_missing");

  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(await manifestFile.async("string"));
  } catch {
    throw new ImportRejectedError("manifest_missing");
  }

  const validated = validateManifest(manifestRaw);
  if (!validated.ok) throw new ImportRejectedError(validated.reason);

  const readJson = async <T>(name: string, fallback: T): Promise<T> => {
    const f = zip.file(name);
    if (!f) return fallback;
    try {
      return JSON.parse(await f.async("string")) as T;
    } catch {
      return fallback;
    }
  };

  const notes = await readJson<unknown[]>("notes.json", []);
  const boards = await readJson<Board[]>("boards.json", []);
  if (!Array.isArray(boards)) throw new ImportRejectedError("invalid_structure");
  validateImportedBoards(boards);
  const folders = sanitizeImportedFolders(await readJson<unknown>("folders.json", []));
  const connections = await readJson<Connection[]>("connections.json", []);
  const embeddingsRaw = await readJson<
    { noteId: string; contentHash: string; vector: number[]; updatedAt: number }[]
  >("embeddings.json", []);
  const settings = pickUserSettings(await readJson<Settings | null>("settings.json", null));

  const embeddings = embeddingsRaw.map(parseEmbedding);

  const attachmentBlobs = new Map<string, Blob>();
  for (const [relativePath, zipEntry] of Object.entries(zip.files)) {
    if (relativePath.startsWith("attachments/") && !zipEntry.dir) {
      const filename = relativePath.slice("attachments/".length);
      attachmentBlobs.set(filename, await zipEntry.async("blob"));
    }
  }

  return {
    manifest: validated.manifest,
    notes,
    boards,
    folders,
    connections,
    embeddings,
    settings,
    attachmentFiles: attachmentBlobs,
  };
}

function countSkippedByKind(skipped: { kind: string }[]): ImportReport["skippedLegacyKind"] {
  const counts = new Map<string, number>();
  for (const s of skipped) {
    counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  }
  return [...counts.entries()].map(([kind, count]) => ({ kind, count }));
}

function normalizeNoteForImport(
  note: Note,
  frameIds: Set<string>,
): { note: Note; unlinked: boolean } {
  const next: Note = { ...note };
  if (next.title !== undefined) {
    const t = normalizeTitle(next.title);
    next.title = t === "" ? undefined : t;
  }
  if (next.frameId && !frameIds.has(next.frameId)) {
    next.frameId = undefined;
    return { note: next, unlinked: true };
  }
  return { note: next, unlinked: false };
}

/** .moss zip → Dexie tx → OPFS blobs. tx 실패 시 notes/boards 변경 없음. */
export async function importMossBundle(
  file: Blob,
  mode: "merge" | "overwrite",
): Promise<ImportReport> {
  const parsed = await parseMossZip(file);
  const { accepted, skipped } = partitionImportNotes(parsed.notes);

  const frameIds = new Set(
    accepted.filter((n) => n.kind === "frame").map((n) => n.id),
  );

  const db = getDB();
  await db.open();

  // n23 재심사 2R-5: merge의 note.boardId 허용 집합 = 번들 boards ∪ 기존 Dexie
  // boards. overwrite는 기존 boards를 비우므로 번들 boards만 허용한다.
  const existingBoardIds =
    mode === "merge"
      ? new Set<string>(await db.boards.toCollection().primaryKeys())
      : new Set<string>();
  const allowedBoardIds = new Set<string>(parsed.boards.map((b) => b.id));
  if (mode === "merge") {
    for (const id of existingBoardIds) allowedBoardIds.add(id);
  }
  validateImportedNotes(accepted, allowedBoardIds);

  let skippedDuplicateId = 0;
  let unlinkedFrameRefs = 0;
  const notesToPut: Note[] = [];
  const noteIdSet = new Set(accepted.map((n) => n.id));

  const existingNoteIds =
    mode === "merge"
      ? new Set(await db.notes.toCollection().primaryKeys())
      : new Set<string>();

  for (const raw of accepted) {
    if (mode === "merge" && existingNoteIds.has(raw.id)) {
      skippedDuplicateId++;
      continue;
    }
    const { note, unlinked } = normalizeNoteForImport(raw, frameIds);
    if (unlinked) unlinkedFrameRefs++;
    notesToPut.push(note);
  }

  let boardsToPut = parsed.boards;
  let connectionsToPut = parsed.connections.filter(
    (c) => noteIdSet.has(c.sourceNoteId) && noteIdSet.has(c.targetNoteId),
  );
  let embeddingsToPut = parsed.embeddings.filter((e) => noteIdSet.has(e.noteId));

  if (mode === "merge") {
    boardsToPut = parsed.boards.filter((b) => !existingBoardIds.has(b.id));
    const existingConnIds = new Set(await db.connections.toCollection().primaryKeys());
    connectionsToPut = connectionsToPut.filter((c) => !existingConnIds.has(c.id));
    const existingEmbIds = new Set(await db.embeddings.toCollection().primaryKeys());
    embeddingsToPut = embeddingsToPut.filter((e) => !existingEmbIds.has(e.noteId));
  }

  // finder-folders N2: 불러오기도 같은 변환을 거친다. 파일함 카드와 그 연결선을 빼고,
  // 캔버스 밑 캔버스는 폴더로 감싼다. merge 는 이 기기의 보드·폴더까지 한 트리로 본다 —
  // 번들 보드의 부모가 이 기기에 있으면 그 부모도 폴더로 감싸인다.
  const existingBoards = mode === "merge" ? await db.boards.toArray() : [];
  const existingFolders = mode === "merge" ? await db.folders.toArray() : [];
  const existingFolderIds = new Set(existingFolders.map((f) => f.id));
  const foldersFromBundle = parsed.folders.filter((f) => !existingFolderIds.has(f.id));
  const bundleBoardIds = new Set(boardsToPut.map((b) => b.id));
  const plan = planFolderMigration({
    boards: [...existingBoards.filter((b) => !bundleBoardIds.has(b.id)), ...boardsToPut],
    folders: [...existingFolders, ...foldersFromBundle],
    notes: notesToPut,
    connections: connectionsToPut,
  });
  const removedNoteIds = new Set(plan.removedNoteIds);
  const removedConnIds = new Set(plan.removedConnectionIds);
  const changedBoards = new Map(plan.changedBoards.map((b) => [b.id, b]));
  const foldersToPut = [...foldersFromBundle, ...plan.newFolders];
  const knownFolderIds = new Set([...existingFolderIds, ...foldersToPut.map((f) => f.id)]);
  // 번들에 폴더가 빠진 폴더 자리는 root 로 둔다.
  for (const f of foldersToPut) {
    if (f.parentFolderId && !knownFolderIds.has(f.parentFolderId)) f.parentFolderId = null;
  }
  // 옛 백업의 parentBoardId 칸은 위 변환이 폴더로 바꿨다 — 행에는 남기지 않는다(N9).
  const fixFolder = (b: LegacyBoard): Board => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { parentBoardId: _legacyParent, ...board } = b;
    return board.folderId && !knownFolderIds.has(board.folderId) ? { ...board, folderId: null } : board;
  };
  boardsToPut = boardsToPut.map((b) => fixFolder(changedBoards.get(b.id) ?? b));
  // merge 에서 감싸인 이 기기의 보드(번들 보드의 부모)는 폴더 자리만 바뀐다.
  const existingBoardPatches = existingBoards
    .filter((b) => !bundleBoardIds.has(b.id) && changedBoards.has(b.id))
    .map((b) => fixFolder(changedBoards.get(b.id) as Board));
  const removedBoardCards = notesToPut.filter((n) => removedNoteIds.has(n.id)).length;
  notesToPut.splice(0, notesToPut.length, ...notesToPut.filter((n) => !removedNoteIds.has(n.id)));
  connectionsToPut = connectionsToPut.filter((c) => !removedConnIds.has(c.id));
  embeddingsToPut = embeddingsToPut.filter((e) => !removedNoteIds.has(e.noteId));

  // overwrite는 기존 보드 문서의 공유 내용도 비운다(작업 3) — Dexie clear와 정합.
  const boardIdsBeforeOverwrite =
    mode === "overwrite"
      ? ((await db.boards.toCollection().primaryKeys()) as string[])
      : [];

  // 단일 Dexie tx — 실패 시 롤백 (§3-1)
  await db.transaction(
    "rw",
    [db.notes, db.boards, db.connections, db.embeddings, db.settings, db.folders],
    async () => {
      if (mode === "overwrite") {
        await Promise.all([
          db.notes.clear(),
          db.boards.clear(),
          db.connections.clear(),
          db.embeddings.clear(),
          db.folders.clear(),
        ]);
      }
      if (notesToPut.length > 0) await db.notes.bulkPut(notesToPut);
      if (boardsToPut.length > 0) await db.boards.bulkPut(boardsToPut);
      if (existingBoardPatches.length > 0) await db.boards.bulkPut(existingBoardPatches);
      if (foldersToPut.length > 0) await db.folders.bulkPut(foldersToPut);
      // 번들에는 시스템 보드 행이 없다. 덮어쓰기로 지웠으면 이 기기의 행을 되살린다.
      if (mode === "overwrite") await db.boards.put(ensureSystemBoardRow(undefined));
      if (connectionsToPut.length > 0) await db.connections.bulkPut(connectionsToPut);
      if (embeddingsToPut.length > 0) await db.embeddings.bulkPut(embeddingsToPut);
      if (mode === "overwrite" && parsed.settings) {
        // 이전 마커·기기 주인·지운 보드 목록은 이 기기의 사실이다. 번들 설정이 지우면
        // 이전이 다시 돌거나 다른 계정 안내가 사라진다.
        const current = await db.settings.get("singleton");
        await db.settings.put({
          ...parsed.settings,
          id: "singleton",
          // 덮어쓰기는 시스템 보드 내용을 통째로 새로 쓴다. 이전 전 기기라도 마커를 굳혀
          // 다음 부팅이 옛 문서를 다시 복사하지 않게 한다. 번들 메모의 null은 위에서 정규화됐다.
          systemBoardId: current?.systemBoardId ?? SYSTEM_BOARD_ID,
          systemBoardMigratedAt: current?.systemBoardMigratedAt ?? Date.now(),
          ownerUserId: current?.ownerUserId,
          deletedBoardIds: current?.deletedBoardIds,
        });
      }
    },
  );

  // n23 작업 3: 원본은 Y.Doc — 가져온 레코드를 각 보드 문서에 직접 쓴다.
  // overwrite는 먼저 옛 보드 문서를 비운다(새 집합에 없는 보드 정리 포함).
  // n23 재심사 2R-4: clear도 동시 4개로 제한하고 쓰기 직후 닫아(closeNow) 실제
  // 열려 있는 문서 수를 IMPORT_DOC_CONCURRENCY 이하로 유지한다.
  if (mode === "overwrite") {
    await forEachWithConcurrency(
      [SYSTEM_BOARD_ID, ...boardIdsBeforeOverwrite],
      IMPORT_DOC_CONCURRENCY,
      (boardId) => clearBoardRecords(boardId, { closeNow: true }),
    );
    // 문서를 비웠으니 공유 필드 스냅샷도 버린다 — 옛 값 기준 diff로 새 메모를
    // 낡은 좌표로 덮지 않게.
    clearSharedSnapshots();
  }

  // 보드별로 묶어 문서를 한 번만 연다 — 메모 1,000장도 open 1회.
  // n1: 레거시 boardId=null은 시스템 보드 UUID로 정규화해 묶는다. 새 행에도 UUID를 쓴다.
  const notesByBoard = new Map<string, Note[]>();
  for (const note of notesToPut) {
    const normalized: Note = { ...note, boardId: normalizeBoardId(note.boardId) };
    const key = normalized.boardId as string;
    note.boardId = normalized.boardId;
    const list = notesByBoard.get(key);
    if (list) list.push(normalized);
    else notesByBoard.set(key, [normalized]);
  }
  const sourceBoard = new Map<string, string>();
  for (const note of accepted) {
    sourceBoard.set(note.id, normalizeBoardId(note.boardId));
  }
  const connsByBoard = new Map<string, Connection[]>();
  for (const conn of connectionsToPut) {
    const key = sourceBoard.get(conn.sourceNoteId) ?? SYSTEM_BOARD_ID;
    const list = connsByBoard.get(key);
    if (list) list.push(conn);
    else connsByBoard.set(key, [conn]);
  }
  const boardById = new Map(boardsToPut.map((b) => [b.id, b]));
  const touchedBoards = new Set<string>([
    ...boardById.keys(),
    ...notesByBoard.keys(),
    ...connsByBoard.keys(),
  ]);
  await forEachWithConcurrency(
    [...touchedBoards],
    IMPORT_DOC_CONCURRENCY,
    (boardId) =>
      writeToBoardDoc(
        boardId,
        (doc) => {
          const board = boardById.get(boardId);
          if (board) putBoard(doc, board);
          for (const note of notesByBoard.get(boardId) ?? []) putNote(doc, note);
          for (const conn of connsByBoard.get(boardId) ?? []) putConnection(doc, conn);
        },
        // n23 재심사 2R-4: TTL로 열어 두지 않는다 — 동시 열기 상한이 곧 실제 open 수.
        { closeNow: true },
      ),
  );

  // n23 P1-3 / 재심사 2R-5: 스토어를 문서에서 다시 읽는다.
  // overwrite는 활성 보드가 번들에 없어도(옛 보드가 사라졌어도) 항상 재로드한다 —
  // 안 하면 사라진 보드를 보던 스토어가 낡은 카드를 유지한다. merge는 활성 보드가
  // 실제로 바뀐 경우만.
  if (mode === "overwrite") {
    await useWorkspace.getState().loadFromStorage();
  } else if (getActiveBoardDoc() !== null) {
    const current = useWorkspace.getState().currentBoardId;
    if (touchedBoards.has(current)) {
      await useWorkspace.getState().loadFromStorage();
    }
  }

  // tx 성공 후 OPFS blob 쓰기 — 일부 실패해도 메모는 살림 (AC-10)
  let missingAttachments = 0;
  const refsNeeded = new Set(
    notesToPut.map((n) => n.attachmentRef).filter(Boolean),
  ) as Set<string>;

  for (const ref of refsNeeded) {
    const filename = ref.startsWith("opfs:") ? ref.slice("opfs:".length) : ref;
    const blob = parsed.attachmentFiles.get(filename);
    if (!blob) {
      missingAttachments++;
      continue;
    }
    try {
      await putBlob(filename, blob);
    } catch {
      missingAttachments++;
    }
  }

  const importedFrames = notesToPut.filter((n) => n.kind === "frame").length;

  return {
    imported: {
      notes: notesToPut.length,
      frames: importedFrames,
      boards: boardsToPut.length,
      connections: connectionsToPut.length,
    },
    skippedLegacyKind: countSkippedByKind(skipped),
    removedBoardCards,
    skippedDuplicateId,
    missingAttachments,
    unlinkedFrameRefs,
  };
}

/** zip Blob에서 manifest만 읽어 검증 — UI 거부 메시지용. */
export async function peekMossManifest(
  file: Blob,
): Promise<
  | { ok: true; manifest: MossBundleManifest }
  | { ok: false; reason: ImportRejectReason }
> {
  try {
    const parsed = await parseMossZip(file);
    return { ok: true, manifest: parsed.manifest };
  } catch (err) {
    if (err instanceof ImportRejectedError) {
      return { ok: false, reason: err.reason };
    }
    return { ok: false, reason: "not_zip" };
  }
}
