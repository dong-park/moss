import Dexie from "dexie";
import { afterEach, describe, expect, it } from "vitest";
import { clearDocument } from "y-indexeddb";
import { createDB, type Connection, type LegacyBoard, type Note } from "@/state/db/schema";
import { cleanupBoardCardDocs } from "@/state/db/folderDocCleanup";
import { boardDocName, openBoardDoc } from "@/state/ydoc/doc";
import { putConnection, putNote, readConnections, readNotes } from "@/state/ydoc/model";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";

// finder-folders N2: Dexie v9 업그레이드가 로컬 보드를 폴더로 바꾸고, 부팅 정리가 문서의 파일함 카드를 지운다.

let counter = 0;
const opened: Dexie[] = [];
const docKeys = new Set<string>();

afterEach(async () => {
  while (opened.length) {
    const db = opened.pop()!;
    db.close();
    await db.delete().catch(() => undefined);
  }
  for (const key of docKeys) await clearDocument(boardDocName(key)).catch(() => undefined);
  docKeys.clear();
});

/** v8 까지만 아는 MossDB 복제본. */
function openV8Only(name: string): Dexie {
  const stores = {
    notes: "id, boardId, kind, createdAt, lastVisitedAt, aiOptOut",
    boards: "id, isSystem, lastOpenedAt, parentBoardId",
    connections: "id, sourceNoteId, targetNoteId, status",
    embeddings: "noteId, updatedAt",
    settings: "id",
    trash: "id, deletedAt",
    trashConnections: "id, sourceNoteId, targetNoteId",
    serverDeletes: "[userId+boardId], userId, boardId",
  };
  const db = new Dexie(name);
  db.version(7).stores(stores);
  db.version(8).stores({
    ...stores,
    boards: "id, isSystem, lastOpenedAt, parentBoardId, folderId",
    folders: "id, parentFolderId, updatedAt",
  });
  opened.push(db);
  return db;
}

function board(id: string, name: string, parentBoardId: string | null): LegacyBoard {
  return { id, name, isSystem: id === SYSTEM_BOARD_ID, parentBoardId, createdAt: 5, updatedAt: 6, lastOpenedAt: 7 };
}
function note(id: string, boardId: string, kind: Note["kind"]): Note {
  return { id, boardId, kind, x: 0, y: 0, width: 100, rotation: 0, content: "", aiOptOut: false, createdAt: 1, updatedAt: 1, lastVisitedAt: 1 };
}
function conn(id: string, a: string, b: string): Connection {
  return { id, sourceNoteId: a, targetNoteId: b, source: "manual", status: "active", createdAt: 1 };
}

const BOARDS = [
  board(SYSTEM_BOARD_ID, "", null),
  board("intro-v9", "식전영상", SYSTEM_BOARD_ID),
  board("wedding-v9", "웨딩", SYSTEM_BOARD_ID),
  board("invite-v9", "청첩장", "wedding-v9"),
];
const NOTES = [
  note("fc1", SYSTEM_BOARD_ID, "board"),
  note("fc2", SYSTEM_BOARD_ID, "board"),
  note("fc3", "wedding-v9", "board"),
  note("m1", SYSTEM_BOARD_ID, "text"),
  note("p1", "invite-v9", "photo"),
  note("fr1", "invite-v9", "frame"),
];
const CONNS = [
  conn("c-funnel", "m1", "fc1"),
  conn("c-keep", "p1", "fr1"),
  // 청첩장 캔버스 사진에서 웨딩 캔버스 파일함 카드로 그은 선 — 선은 청첩장 문서에 산다.
  conn("c-cross", "p1", "fc3"),
];

describe("Dexie v9 업그레이드", () => {
  it("설계 예시를 폴더로 바꾸고 파일함 카드와 그 연결선만 지운다", async () => {
    const name = `moss-v9-${Date.now()}-${counter++}`;
    const v8 = openV8Only(name);
    await v8.open();
    await v8.table("boards").bulkPut(BOARDS);
    await v8.table("notes").bulkPut(NOTES);
    await v8.table("connections").bulkPut(CONNS);
    await v8.table("settings").put({ id: "singleton", aiOptOutGlobal: false });
    await v8.table("trash").put({ id: "fc-old", note: note("fc-old", "wedding-v9", "board"), boardName: null, deletedAt: 1 });
    await v8.table("trash").put({ id: "m-old", note: note("m-old", "wedding-v9", "text"), boardName: null, deletedAt: 1 });
    v8.close();

    const db = createDB(name);
    opened.push(db);
    await db.open();
    expect(db.verno).toBe(10);

    const boards = await db.boards.toArray();
    const where = Object.fromEntries(boards.map((b) => [b.name || "기본", b.folderId ?? null]));
    expect(where).toEqual({ 기본: null, 식전영상: null, 웨딩: "f-wedding-v9", 청첩장: "f-wedding-v9" });
    // v10 (N9): 부모 칸은 행에서도 지워진다.
    expect(boards.every((b) => !("parentBoardId" in b))).toBe(true);
    expect(await db.folders.toArray()).toEqual([
      { id: "f-wedding-v9", name: "웨딩", parentFolderId: null, createdAt: 5, updatedAt: 5 },
    ]);
    expect((await db.notes.toArray()).map((n) => n.id).sort()).toEqual(["fr1", "m1", "p1"]);
    expect((await db.connections.toArray()).map((c) => c.id)).toEqual(["c-keep"]);
    expect((await db.trash.toArray()).map((t) => t.id)).toEqual(["m-old"]);
    const settings = await db.settings.get("singleton");
    expect(new Set(settings?.folderDocCleanup)).toEqual(new Set([SYSTEM_BOARD_ID, "wedding-v9", "invite-v9"]));
    expect(new Set(settings?.folderRemovedNoteIds)).toEqual(new Set(["fc1", "fc2", "fc3"]));
  });

  it("v10 (N9): 부모가 없던 보드 행의 빈 parentBoardId 칸과 그 인덱스를 지운다", async () => {
    const name = `moss-v10-${Date.now()}-${counter++}`;
    const v8 = openV8Only(name);
    await v8.open();
    await v8.table("boards").put(board("solo", "혼자", null));
    v8.close();

    const db = createDB(name);
    opened.push(db);
    await db.open();
    expect(db.verno).toBe(10);
    const row = await db.boards.get("solo");
    expect(row?.name).toBe("혼자");
    expect(row && "parentBoardId" in row).toBe(false);
    expect(db.boards.schema.indexes.map((i) => i.name)).not.toContain("parentBoardId");
  });

  it("부팅 정리가 문서의 파일함 카드와 그 연결선을 지우고, 다시 돌아도 같다", async () => {
    const name = `moss-v9-${Date.now()}-${counter++}`;
    const db = createDB(name);
    opened.push(db);
    await db.open();
    const key = `wedding-doc-${counter}`;
    docKeys.add(key);
    const h = openBoardDoc(key);
    await h.whenLoaded;
    putNote(h.doc, note("fcX", key, "board"));
    putNote(h.doc, note("mX", key, "text"));
    putNote(h.doc, note("mY", key, "text"));
    putConnection(h.doc, conn("cX", "mX", "fcX"));
    putConnection(h.doc, conn("cY", "mX", "mY"));
    await h.destroy();
    // 다른 캔버스 문서에 사는, 이 카드를 가리키는 선.
    const otherKey = `invite-doc-${counter}`;
    docKeys.add(otherKey);
    const o = openBoardDoc(otherKey);
    await o.whenLoaded;
    putNote(o.doc, note("pZ", otherKey, "photo"));
    putConnection(o.doc, conn("cZ", "pZ", "fcX"));
    await o.destroy();
    await db.settings.put({ id: "singleton", folderDocCleanup: [key, otherKey], folderRemovedNoteIds: ["fcX"] } as never);

    const first = await cleanupBoardCardDocs(db);
    expect(first).toMatchObject({ cleaned: [key, otherKey], failed: [], removedNotes: 1 });
    expect((await db.settings.get("singleton"))?.folderDocCleanup).toEqual([]);
    expect((await db.settings.get("singleton"))?.folderRemovedNoteIds).toEqual([]);
    const other = openBoardDoc(otherKey);
    await other.whenLoaded;
    expect(readNotes(other.doc).map((n) => n.id)).toEqual(["pZ"]);
    expect(readConnections(other.doc)).toEqual([]);
    await other.destroy();

    const again = openBoardDoc(key);
    await again.whenLoaded;
    expect(readNotes(again.doc).map((n) => n.id).sort()).toEqual(["mX", "mY"]);
    expect(readConnections(again.doc).map((c) => c.id)).toEqual(["cY"]);
    await again.destroy();

    expect(await cleanupBoardCardDocs(db)).toEqual({ cleaned: [], failed: [], removedNotes: 0 });
  });
});
