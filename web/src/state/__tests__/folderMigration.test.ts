import { describe, expect, it } from "vitest";
import type { Connection, LegacyBoard, Note } from "@/state/db/schema";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import {
  applyFolderMigration,
  folderIdForCanvas,
  planFolderMigration,
  type FolderMigrationSnapshot,
} from "@/state/folderMigration";

// finder-folders N2: 캔버스 밑 캔버스와 파일함 카드를 폴더로 바꾼다.

function board(id: string, name: string, parentBoardId?: string | null): LegacyBoard {
  const b: LegacyBoard = {
    id,
    name,
    isSystem: id === SYSTEM_BOARD_ID,
    createdAt: 10,
    updatedAt: 20,
    lastOpenedAt: 30,
  };
  if (parentBoardId !== undefined) b.parentBoardId = parentBoardId;
  return b;
}

function note(id: string, boardId: string, kind: Note["kind"], content = ""): Note {
  return {
    id,
    boardId,
    kind,
    x: 0,
    y: 0,
    width: 100,
    rotation: 0,
    content,
    aiOptOut: false,
    createdAt: 1,
    updatedAt: 1,
    lastVisitedAt: 1,
  };
}

function conn(id: string, a: string, b: string): Connection {
  return { id, sourceNoteId: a, targetNoteId: b, source: "manual", status: "active", createdAt: 1 };
}

function funnel(id: string, on: string, ref: string): Note {
  return note(id, on, "board", JSON.stringify({ __moss_subcanvas_v1__: true, boardRef: ref }));
}

/** 설계 그림: 시스템 보드 ⊃ 식전영상, 웨딩 ⊃ 청첩장. */
function designExample(): FolderMigrationSnapshot {
  return {
    boards: [
      board(SYSTEM_BOARD_ID, "시스템 보드", null),
      board("intro", "식전영상", SYSTEM_BOARD_ID),
      board("wedding", "웨딩", SYSTEM_BOARD_ID),
      board("invite", "청첩장", "wedding"),
    ],
    folders: [],
    notes: [
      funnel("fc-intro", SYSTEM_BOARD_ID, "intro"),
      funnel("fc-wedding", SYSTEM_BOARD_ID, "wedding"),
      funnel("fc-invite", "wedding", "invite"),
      note("m1", SYSTEM_BOARD_ID, "text", "메모"),
      note("m2", "wedding", "text", "웨딩 메모"),
      note("p1", "invite", "photo"),
      note("fr1", "invite", "frame"),
    ],
    connections: [
      conn("c-memo", "m1", "fc-intro"),
      conn("c-funnel", "fc-wedding", "fc-intro"),
      conn("c-keep", "p1", "fr1"),
    ],
  };
}

/** Finder 트리를 글로 그린다: 📁 폴더, 🖼 캔버스. */
function drawTree(s: FolderMigrationSnapshot): string[] {
  const lines: string[] = [];
  const walk = (folderId: string | null, depth: number) => {
    const pad = "  ".repeat(depth);
    for (const f of s.folders.filter((x) => x.parentFolderId === folderId).sort((a, b) => a.name.localeCompare(b.name))) {
      lines.push(`${pad}📁 ${f.name}`);
      walk(f.id, depth + 1);
    }
    for (const b of s.boards.filter((x) => (x.folderId ?? null) === folderId).sort((a, b) => a.name.localeCompare(b.name))) {
      lines.push(`${pad}🖼 ${b.name}`);
    }
  };
  walk(null, 0);
  return lines;
}

describe("folderIdForCanvas", () => {
  it("server V13 과 같은 'f-' + id 다", () => {
    expect(folderIdForCanvas("abc")).toBe("f-abc");
  });
});

describe("설계 그림의 예시 트리", () => {
  it("그림과 같은 Finder 트리가 된다", () => {
    const out = applyFolderMigration(designExample());
    expect(drawTree(out)).toEqual([
      "📁 웨딩",
      "  🖼 웨딩",
      "  🖼 청첩장",
      "🖼 시스템 보드",
      "🖼 식전영상",
    ]);
    expect(out.folders).toEqual([
      { id: "f-wedding", name: "웨딩", parentFolderId: null, createdAt: 10, updatedAt: 10 },
    ]);
    // 캔버스 밑 캔버스가 남지 않는다.
    for (const b of out.boards) expect((b as LegacyBoard).parentBoardId ?? null).toBeNull();
  });

  it("파일함 카드와 그 카드에 붙은 연결선만 지운다", () => {
    const before = designExample();
    const out = applyFolderMigration(before);
    expect(out.notes.map((n) => n.id).sort()).toEqual(["fr1", "m1", "m2", "p1"]);
    expect(out.connections.map((c) => c.id)).toEqual(["c-keep"]);
    const plan = planFolderMigration(before);
    expect(before.notes.length - out.notes.length).toBe(plan.removedNoteIds.length);
    expect(plan.removedNoteIds.sort()).toEqual(["fc-intro", "fc-invite", "fc-wedding"]);
  });

  it("손자 캔버스도 품었으면 폴더 안 폴더가 된다(재귀)", () => {
    const out = applyFolderMigration({
      boards: [board("R", "R"), board("C", "C", "R"), board("G", "G", "C"), board("L", "L", "R")],
      folders: [],
      notes: [],
      connections: [],
    });
    // server FolderMigrationTest 와 같은 모양: f-R ⊃ {R, f-C ⊃ {C, G}, L}
    expect(drawTree(out)).toEqual(["📁 R", "  📁 C", "    🖼 C", "    🖼 G", "  🖼 L", "  🖼 R"]);
    expect(out.folders.find((f) => f.id === "f-C")?.parentFolderId).toBe("f-R");
  });

  it("부모가 없는 보드와 사이클은 root 로 올린다", () => {
    const out = applyFolderMigration({
      boards: [board("o", "고아", "gone"), board("a", "A", "b"), board("b", "B", "a")],
      folders: [],
      notes: [],
      connections: [],
    });
    expect(out.boards.find((b) => b.id === "o")?.folderId).toBeNull();
    // 사이클 a⇄b: id 가 작은 a 가 꼭대기다 — a 를 감싼 폴더에 a·b 가 든다.
    expect(drawTree(out)).toEqual(["📁 A", "  🖼 A", "  🖼 B", "🖼 고아"]);
  });
});

describe("두 번 돌려도 같다", () => {
  it("설계 예시를 두 번 돌린 결과가 한 번 돌린 결과와 같다", () => {
    const once = applyFolderMigration(designExample());
    const twice = applyFolderMigration(once);
    expect(twice).toEqual(once);
    expect(planFolderMigration(once)).toEqual({
      newFolders: [],
      changedBoards: [],
      removedNoteIds: [],
      removedConnectionIds: [],
    });
  });

  it("이미 같은 id 폴더가 있으면 새로 만들지 않고 이름을 덮지 않는다", () => {
    const snap = designExample();
    snap.folders = [{ id: "f-wedding", name: "바꾼 이름", parentFolderId: null, createdAt: 1, updatedAt: 2 }];
    const out = applyFolderMigration(snap);
    expect(out.folders).toEqual(snap.folders);
    expect(out.boards.find((b) => b.id === "invite")?.folderId).toBe("f-wedding");
  });
});
