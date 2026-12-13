import { readFile, writeFile } from "node:fs/promises";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDB, resetDB, type Board, type Connection, type LegacyBoard, type Note } from "@/state/db/schema";
import { importMossBundle } from "../mossBundleImport";
import { exportMossBundle } from "../mossBundleExport";
import { CURRENT_SCHEMA_VERSION } from "../legacyKinds";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { openBoardDoc } from "@/state/ydoc/doc";
import { readNotes } from "@/state/ydoc/model";

// finder-folders N2: `.moss.zip` 불러오기도 같은 변환을 거친다.

beforeEach(async () => {
  await resetDB();
});
afterEach(async () => {
  await resetDB();
});

function board(id: string, name: string, parentBoardId: string | null): LegacyBoard {
  return { id, name, isSystem: false, parentBoardId, createdAt: 5, updatedAt: 6, lastOpenedAt: 7 };
}
function note(id: string, boardId: string, kind: Note["kind"], content = "x"): Note {
  return { id, boardId, kind, x: 0, y: 0, width: 100, rotation: 0, content, aiOptOut: false, createdAt: 1, updatedAt: 1, lastVisitedAt: 1 };
}
function conn(id: string, a: string, b: string): Connection {
  return { id, sourceNoteId: a, targetNoteId: b, source: "manual", status: "active", createdAt: 1 };
}

async function bundle(boards: Board[], notes: Note[], connections: Connection[]): Promise<Blob> {
  const zip = new JSZip();
  zip.file(
    "manifest.json",
    JSON.stringify({
      version: "1.1",
      exportedAt: 1,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      counts: { notes: notes.length, frames: 0, boards: boards.length, connections: connections.length, embeddings: 0 },
      scope: "all",
    }),
  );
  zip.file("notes.json", JSON.stringify(notes));
  zip.file("boards.json", JSON.stringify(boards));
  zip.file("connections.json", JSON.stringify(connections));
  return zip.generateAsync({ type: "blob" });
}

function designBundle(): Promise<Blob> {
  return bundle(
    [board("intro", "식전영상", SYSTEM_BOARD_ID), board("wedding", "웨딩", SYSTEM_BOARD_ID), board("invite", "청첩장", "wedding")],
    [
      note("fc-intro", SYSTEM_BOARD_ID, "board"),
      note("fc-wedding", SYSTEM_BOARD_ID, "board"),
      note("fc-invite", "wedding", "board"),
      note("m1", SYSTEM_BOARD_ID, "text"),
      note("m2", "wedding", "text"),
      note("p1", "invite", "photo"),
      note("fr1", "invite", "frame"),
    ],
    [conn("c-funnel", "m1", "fc-intro"), conn("c-keep", "m1", "m2")],
  );
}

async function counts() {
  const db = getDB();
  const notes = await db.notes.toArray();
  const by = (k: string) => notes.filter((n) => n.kind === k).length;
  return {
    memo: by("text") + by("textbox"),
    photo: by("photo") + by("image"),
    frame: by("frame"),
    board: by("board"),
    connections: await db.connections.count(),
  };
}

describe(".moss.zip 불러오기 변환", () => {
  it("설계 예시 번들이 폴더로 바뀌고 파일함 카드·그 연결선만 빠진다", async () => {
    const report = await importMossBundle(await designBundle(), "overwrite");
    expect(report.removedBoardCards).toBe(3);
    const db = getDB();
    const where = Object.fromEntries((await db.boards.toArray()).map((b) => [b.name || b.id, b.folderId ?? null]));
    expect(where).toEqual({ [SYSTEM_BOARD_ID]: null, 식전영상: null, 웨딩: "f-wedding", 청첩장: "f-wedding" });
    expect(await db.folders.toArray()).toEqual([
      { id: "f-wedding", name: "웨딩", parentFolderId: null, createdAt: 5, updatedAt: 5 },
    ]);
    expect(await counts()).toEqual({ memo: 2, photo: 1, frame: 1, board: 0, connections: 1 });
    // 원본 문서에도 파일함 카드가 없다.
    const h = openBoardDoc("wedding");
    await h.whenLoaded;
    expect(readNotes(h.doc).map((n) => n.id)).toEqual(["m2"]);
    await h.destroy();
  });

  it("같은 번들을 두 번 불러와도(merge) 결과가 같다", async () => {
    await importMossBundle(await designBundle(), "overwrite");
    const db = getDB();
    const snap = async () => ({
      boards: await db.boards.orderBy("id").toArray(),
      folders: await db.folders.orderBy("id").toArray(),
      notes: (await db.notes.toCollection().primaryKeys()).sort(),
      conns: (await db.connections.toCollection().primaryKeys()).sort(),
    });
    const once = await snap();
    await importMossBundle(await designBundle(), "merge");
    expect(await snap()).toEqual(once);
  });

  it("merge 번들의 보드가 이 기기 보드 밑이면 이 기기 보드를 감싼다", async () => {
    const db = getDB();
    await db.open();
    const { parentBoardId: _none, ...local } = board("local", "내 보드", null); // eslint-disable-line @typescript-eslint/no-unused-vars
    await db.boards.put(local);
    await importMossBundle(await bundle([board("child", "자식", "local")], [note("fc", "local", "board"), note("m", "child", "text")], []), "merge");
    expect((await db.boards.get("local"))?.folderId).toBe("f-local");
    expect((await db.boards.get("child"))?.folderId).toBe("f-local");
    expect((await db.notes.toCollection().primaryKeys()).sort()).toEqual(["m"]);
  });

  it("내보내기→불러오기 왕복에 폴더가 남는다", async () => {
    await importMossBundle(await designBundle(), "overwrite");
    const out = await exportMossBundle({ scope: "all" });
    expect(out).not.toBeNull();
    await importMossBundle(out!.blob, "overwrite");
    const db = getDB();
    expect((await db.folders.toArray()).map((f) => f.id)).toEqual(["f-wedding"]);
    expect((await db.boards.get("invite"))?.folderId).toBe("f-wedding");
  });

  // 실제 백업 사본: MOSS_BACKUP_ZIP=<사본 경로> 일 때만 돈다(고객 파일은 리포에 넣지 않는다).
  const backup = process.env.MOSS_BACKUP_ZIP;
  it.skipIf(!backup)("백업 사본: 메모·사진·메모판·연결선이 파일함 카드와 그 연결선만큼만 준다", async () => {
    const buf = await readFile(backup!);
    const zip = await JSZip.loadAsync(buf);
    const notes = JSON.parse(await zip.file("notes.json")!.async("string")) as Note[];
    const conns = JSON.parse((await zip.file("connections.json")?.async("string")) ?? "[]") as Connection[];
    const boardCardIds = new Set(notes.filter((n) => n.kind === "board").map((n) => n.id));
    const boardConns = conns.filter((c) => boardCardIds.has(c.sourceNoteId) || boardCardIds.has(c.targetNoteId)).length;
    const before = {
      all: notes.length,
      boardCards: boardCardIds.size,
      memo: notes.filter((n) => n.kind === "text" || n.kind === "textbox").length,
      photo: notes.filter((n) => n.kind === "photo" || n.kind === "image").length,
      frame: notes.filter((n) => n.kind === "frame").length,
      connections: conns.length,
      boardConns,
    };
    const report = await importMossBundle(new Blob([buf]), "overwrite");
    const after = await counts();
    const db = getDB();
    const summary = {
      before,
      after,
      report,
      folders: await db.folders.toArray(),
      boards: (await db.boards.toArray()).map((b) => ({ id: b.id, folderId: b.folderId ?? null })),
    };
    // 센 숫자를 결과에 적으려고 MOSS_BACKUP_OUT 파일로 남긴다.
    if (process.env.MOSS_BACKUP_OUT) await writeFile(process.env.MOSS_BACKUP_OUT, JSON.stringify(summary, null, 2));
    expect(report.removedBoardCards).toBe(before.boardCards);
    expect(await db.notes.count()).toBe(before.all - before.boardCards);
    expect(after.memo).toBe(before.memo);
    expect(after.photo).toBe(before.photo);
    expect(after.frame).toBe(before.frame);
    expect(after.connections).toBe(before.connections - before.boardConns);
  });
});
