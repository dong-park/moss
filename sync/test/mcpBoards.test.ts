import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Client } from "pg";
import { MemoryDocumentStore } from "../src/documentStore.ts";
import { createPostgresBoardSource, MAX_LISTED_BOARDS } from "../src/mcpBoards.ts";
import { startEmbeddedPg, type EmbeddedPgHandle } from "./helpers.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("createPostgresBoardSource (embedded Postgres)", () => {
  let pgHandle: EmbeddedPgHandle;
  let client: Client;

  beforeAll(async () => {
    pgHandle = await startEmbeddedPg();
    client = pgHandle.pg.getPgClient();
    await client.connect();
    // Same columns as the Flyway migrations V1, V4 and V13 (finder-folders N3).
    // 📁 f-wedding (ME editor) ─ 🖼 b-wedding, 📁 f-cards ─ 🖼 b-cards, 📁 f-print ─ 🖼 b-print
    //   f-print also has its own row: ME owner there, so the nearest row wins for b-print.
    // 📁 f-theirs (OTHER only) ─ 🖼 b-theirs-in, and 🖼 b-solo shared alone with ME inside it.
    await client.query(`
      create table folders (id text primary key, name text not null, parent_id text references folders (id));
      create table folder_members (folder_id text not null references folders (id), user_id uuid not null, role text not null);
      create table boards (id text primary key, name text not null, folder_id text references folders (id));
      create table members (board_id text not null references boards (id), user_id uuid not null, role text not null);
      create table files (id uuid primary key, board_id text not null references boards (id), name text not null);
      insert into folders (id, name, parent_id) values
        ('f-wedding', '웨딩', null), ('f-cards', '청첩장', 'f-wedding'), ('f-print', '인쇄', 'f-cards'),
        ('f-theirs', '남의 폴더', null);
      insert into folder_members (folder_id, user_id, role) values
        ('f-wedding', '${ME}', 'editor'), ('f-wedding', '${OTHER}', 'owner'), ('f-print', '${ME}', 'owner'),
        ('f-theirs', '${OTHER}', 'owner');
      insert into boards (id, name, folder_id) values
        ('b-mine', '내 보드', null), ('b-shared', '공유 보드', null),
        ('b-wedding', '웨딩', 'f-wedding'), ('b-cards', '청첩장 시안', 'f-cards'), ('b-print', '인쇄본', 'f-print'),
        ('b-theirs', '남의 보드', null), ('b-theirs-in', '남의 폴더 캔버스', 'f-theirs'), ('b-solo', '따로 공유', 'f-theirs');
      insert into members (board_id, user_id, role) values
        ('b-mine', '${ME}', 'owner'), ('b-shared', '${ME}', 'editor'),
        ('b-theirs', '${OTHER}', 'owner'), ('b-shared', '${OTHER}', 'owner'),
        ('b-solo', '${OTHER}', 'owner'), ('b-solo', '${ME}', 'editor');
      insert into files (id, board_id, name) values
        ('33333333-3333-4333-8333-333333333333', 'b-mine', '표지.png');
    `);
  });

  afterAll(async () => {
    await client.end();
    await pgHandle.stop();
  });

  test("lists member canvases plus the canvases inside shared folders, and no one else's", async () => {
    const source = createPostgresBoardSource(client, new MemoryDocumentStore());
    const boards = await source.listBoards(ME);
    expect(boards.map((board) => board.id).sort()).toEqual(
      ["b-cards", "b-mine", "b-print", "b-shared", "b-solo", "b-wedding"],
    );
    const byId = new Map(boards.map((board) => [board.id, board]));
    expect(byId.get("b-cards")).toEqual({
      id: "b-cards", name: "청첩장 시안", folderId: "f-cards", folderPath: ["웨딩", "청첩장"], role: "editor",
    });
    // The nearest member row on the folder line gives the role; the path still starts at the outermost shared folder.
    expect(byId.get("b-print")).toEqual({
      id: "b-print", name: "인쇄본", folderId: "f-print", folderPath: ["웨딩", "청첩장", "인쇄"], role: "owner",
    });
    expect(byId.get("b-wedding")?.folderPath).toEqual(["웨딩"]);
    expect(byId.get("b-shared")).toEqual({ id: "b-shared", name: "공유 보드", folderId: null, folderPath: [], role: "editor" });
    // A canvas shared alone does not reveal the name of a folder the caller cannot open.
    expect(byId.get("b-solo")).toEqual({ id: "b-solo", name: "따로 공유", folderId: "f-theirs", folderPath: [], role: "editor" });
    expect(await source.listBoards("99999999-9999-4999-8999-999999999999")).toEqual([]);
  });

  test("the folder tree stops at depth 32 like the membership check, so a cycle cannot loop", async () => {
    const deep = "55555555-5555-4555-8555-555555555555";
    const ids = Array.from({ length: 32 }, (_, i) => `f-deep${String(i).padStart(2, "0")}`);
    await client.query(`insert into folders (id, name, parent_id) select id, id, null from unnest($1::text[]) id`, [ids]);
    await client.query(
      `update folders f set parent_id = p.parent from unnest($1::text[], $2::text[]) p(child, parent) where f.id = p.child`,
      [ids.slice(1), ids.slice(0, -1)],
    );
    await client.query(`insert into boards (id, name, folder_id) values ('b-deep30', '깊은 30', $1), ('b-deep31', '깊은 31', $2)`, [
      ids[30],
      ids[31],
    ]);
    await client.query(`insert into folders (id, name, parent_id) values ('f-loop-a', 'a', null), ('f-loop-b', 'b', 'f-loop-a')`);
    await client.query(`update folders set parent_id = 'f-loop-b' where id = 'f-loop-a'`);
    await client.query(`insert into boards (id, name, folder_id) values ('b-loop', '사이클', 'f-loop-b')`);
    await client.query(`insert into folder_members (folder_id, user_id, role) values ($1, $2, 'editor'), ('f-loop-a', $2, 'editor')`, [
      ids[0],
      deep,
    ]);
    const boards = await createPostgresBoardSource(client, new MemoryDocumentStore()).listBoards(deep);
    expect(boards.map((board) => board.id).sort()).toEqual(["b-deep30", "b-loop"]);
    expect(boards.find((board) => board.id === "b-deep30")?.folderPath).toHaveLength(31);
  });

  test("a member of many boards gets the first ones by name, plus one extra so the cut is visible", async () => {
    const many = "44444444-4444-4444-8444-444444444444";
    const total = MAX_LISTED_BOARDS + 5;
    await client.query(
      `insert into boards (id, name) select 'b-bulk' || lpad(i::text, 4, '0'), 'z보드 ' || lpad(i::text, 4, '0') from generate_series(1, $1) i`,
      [total],
    );
    await client.query(
      `insert into members (board_id, user_id, role) select 'b-bulk' || lpad(i::text, 4, '0'), $2::uuid, 'owner' from generate_series(1, $1) i`,
      [total, many],
    );
    const boards = await createPostgresBoardSource(client, new MemoryDocumentStore()).listBoards(many);
    expect(boards).toHaveLength(MAX_LISTED_BOARDS + 1);
    expect(boards[0]?.name).toBe("z보드 0001");
    expect(boards.at(-1)?.name).toBe("z보드 " + String(MAX_LISTED_BOARDS + 1).padStart(4, "0"));
  });

  test("maps file ids to names for one board", async () => {
    const source = createPostgresBoardSource(client, new MemoryDocumentStore());
    expect(await source.fileNames("b-mine")).toEqual(new Map([["33333333-3333-4333-8333-333333333333", "표지.png"]]));
    expect((await source.fileNames("b-shared")).size).toBe(0);
  });
});
