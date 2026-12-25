import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import type { Client } from "pg";
import * as Y from "yjs";
import { MemoryDocumentStore } from "../src/documentStore.ts";
import { createPostgresBoardExists, createPostgresMembership } from "../src/membership.ts";
import { REVOKED_CODE, createSyncServer, type SyncServer } from "../src/server.ts";
import { makeConfig, signBoardToken, startEmbeddedPg, waitFor, type EmbeddedPgHandle } from "./helpers.ts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const FOLDER_MEMBER = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const CANVAS_MEMBER = "44444444-4444-4444-8444-444444444444";

/** Same columns as Flyway V1, V4 and V13 (finder-folders N3): members on boards or on folders, folders nest by parent_id. */
const SCHEMA = `
  create table user_suspensions (user_id uuid primary key, suspended_at bigint not null);
  create table folders (id text primary key, name text not null, parent_id text references folders (id) on delete cascade);
  create table folder_members (folder_id text not null references folders (id) on delete cascade, user_id uuid not null, role text not null, primary key (folder_id, user_id));
  create table boards (id text primary key, name text not null, folder_id text references folders (id) on delete cascade);
  create table members (board_id text not null references boards (id) on delete cascade, user_id uuid not null, role text not null, primary key (board_id, user_id));
  create table files (id uuid primary key, board_id text not null references boards (id), name text not null);
`;

describe("createPostgresMembership follows the folder line (embedded Postgres)", () => {
  let pgHandle: EmbeddedPgHandle;
  let client: Client;

  beforeAll(async () => {
    pgHandle = await startEmbeddedPg();
    client = pgHandle.pg.getPgClient();
    await client.connect();
    // 📁 f-wedding (shared with FOLDER_MEMBER) ─ 📁 f-cards ─ 📁 f-print ─ 🖼 b-grand
    //                                          └ 🖼 b-wedding
    // 🖼 b-solo (canvas shared alone with CANVAS_MEMBER) inside 📁 f-mine (not shared)
    await client.query(`
      ${SCHEMA}
      insert into folders (id, name, parent_id) values
        ('f-wedding', '웨딩', null), ('f-cards', '청첩장', 'f-wedding'), ('f-print', '인쇄', 'f-cards'),
        ('f-mine', '내 폴더', null);
      insert into folder_members (folder_id, user_id, role) values
        ('f-wedding', '${OWNER}', 'owner'), ('f-wedding', '${FOLDER_MEMBER}', 'editor');
      insert into boards (id, name, folder_id) values
        ('b-wedding', '웨딩', 'f-wedding'), ('b-grand', '인쇄 시안', 'f-print'),
        ('b-solo', '혼자 공유', 'f-mine'), ('b-root', '루트 캔버스', null);
      insert into members (board_id, user_id, role) values
        ('b-solo', '${OWNER}', 'owner'), ('b-solo', '${CANVAS_MEMBER}', 'editor'),
        ('b-root', '${OWNER}', 'owner');
    `);
  });

  afterAll(async () => {
    await client.end();
    await pgHandle.stop();
  });

  test("a folder member reaches canvases in the folder and in its grandchild folders", async () => {
    const isMember = createPostgresMembership(client);
    expect(await isMember("b-wedding", FOLDER_MEMBER)).toBe(true);
    expect(await isMember("b-grand", FOLDER_MEMBER)).toBe(true);
  });

  test("a stranger is refused everywhere, a canvas member only on that canvas", async () => {
    const isMember = createPostgresMembership(client);
    for (const board of ["b-wedding", "b-grand", "b-solo", "b-root"]) {
      expect(await isMember(board, STRANGER)).toBe(false);
    }
    expect(await isMember("b-solo", CANVAS_MEMBER)).toBe(true);
    expect(await isMember("b-wedding", CANVAS_MEMBER)).toBe(false);
    // A folder member does not reach a canvas that sits outside the shared folder.
    expect(await isMember("b-solo", FOLDER_MEMBER)).toBe(false);
    expect(await isMember("b-root", OWNER)).toBe(true);
    expect(await isMember("b-missing", OWNER)).toBe(false);
  });

  test("a suspended account is refused on boards and folders until it is restored", async () => {
    const isMember = createPostgresMembership(client);
    await client.query(`insert into user_suspensions values ('${FOLDER_MEMBER}', 1), ('${CANVAS_MEMBER}', 1)`);
    expect(await isMember("b-grand", FOLDER_MEMBER)).toBe(false);
    expect(await isMember("b-solo", CANVAS_MEMBER)).toBe(false);
    expect(await isMember("b-wedding", OWNER)).toBe(true);
    await client.query("delete from user_suspensions");
    expect(await isMember("b-grand", FOLDER_MEMBER)).toBe(true);
    expect(await isMember("b-solo", CANVAS_MEMBER)).toBe(true);
  });

  test("the folder line stops at depth 32 like server roleOf, so a cycle cannot loop", async () => {
    // roleOf checks the board row, then 31 folders: the canvas folder and 30 ancestors.
    const ids = Array.from({ length: 32 }, (_, i) => `f-deep${String(i).padStart(2, "0")}`);
    await client.query(
      `insert into folders (id, name, parent_id) select id, id, null from unnest($1::text[]) id`,
      [ids],
    );
    await client.query(
      `update folders f set parent_id = p.parent from unnest($1::text[], $2::text[]) p(child, parent) where f.id = p.child`,
      [ids.slice(1), ids.slice(0, -1)],
    );
    await client.query(`insert into boards (id, name, folder_id) values ('b-deep31', '깊은 31', $1), ('b-deep30', '깊은 30', $2)`, [
      ids[31],
      ids[30],
    ]);
    await client.query(`insert into folder_members (folder_id, user_id, role) values ($1, $2, 'editor')`, [ids[0], FOLDER_MEMBER]);
    const isMember = createPostgresMembership(client);
    // b-deep30 sits 31 folders below the shared folder counting its own: within the limit.
    expect(await isMember("b-deep30", FOLDER_MEMBER)).toBe(true);
    // b-deep31 needs 32 folders: one past the limit.
    expect(await isMember("b-deep31", FOLDER_MEMBER)).toBe(false);

    await client.query(`insert into folders (id, name, parent_id) values ('f-loop-a', 'a', null), ('f-loop-b', 'b', 'f-loop-a')`);
    await client.query(`update folders set parent_id = 'f-loop-b' where id = 'f-loop-a'`);
    await client.query(`insert into boards (id, name, folder_id) values ('b-loop', '사이클', 'f-loop-a')`);
    expect(await isMember("b-loop", FOLDER_MEMBER)).toBe(false);
  });

  describe("through the sync server", () => {
    let sync: SyncServer;
    let url: string;
    const open: { provider: HocuspocusProvider; websocket: HocuspocusProviderWebsocket }[] = [];

    beforeAll(async () => {
      sync = createSyncServer({
        config: makeConfig(),
        store: new MemoryDocumentStore(),
        isMember: createPostgresMembership(client),
        boardExists: createPostgresBoardExists(client),
      });
      url = `ws://127.0.0.1:${await sync.listen()}`;
    });

    afterEach(() => {
      for (const handle of open.splice(0)) {
        handle.provider.destroy();
        handle.websocket.destroy();
      }
    });

    afterAll(async () => {
      await sync.destroy();
    });

    async function connect(userId: string, board: string) {
      const state = { synced: false, failed: false, closeCode: undefined as number | undefined };
      const websocket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocket });
      const provider = new HocuspocusProvider({
        name: board,
        token: await signBoardToken({ userId, boardId: board }),
        document: new Y.Doc(),
        websocketProvider: websocket,
        onSynced: () => (state.synced = true),
        onAuthenticationFailed: () => (state.failed = true),
        onClose: ({ event }) => (state.closeCode = event.code),
      });
      provider.attach();
      open.push({ provider, websocket });
      return state;
    }

    test("a folder member connects to a canvas in a grandchild folder", async () => {
      const state = await connect(FOLDER_MEMBER, "b-grand");
      await waitFor(() => state.synced, { label: "folder member synced" });
      expect(state.failed).toBe(false);
    });

    test("a non-member is refused at the handshake", async () => {
      const state = await connect(STRANGER, "b-grand");
      await waitFor(() => state.failed, { label: "stranger refused" });
      expect(state.synced).toBe(false);
    });

    test("removed from the folder: kicked off and refused on reconnect", async () => {
      const kept = await connect(FOLDER_MEMBER, "b-wedding");
      await waitFor(() => kept.synced, { label: "folder member synced" });

      // Server unshares by deleting the folder member row, then closes each canvas in the folder.
      await client.query(`delete from folder_members where folder_id = 'f-wedding' and user_id = $1`, [FOLDER_MEMBER]);
      expect(await sync.kickMember("b-wedding", FOLDER_MEMBER)).toBe(1);
      await waitFor(() => kept.closeCode === REVOKED_CODE, { label: `kicked client sees ${REVOKED_CODE}` });

      const again = await connect(FOLDER_MEMBER, "b-wedding");
      await waitFor(() => again.failed, { label: "reconnect refused" });
      expect(again.synced).toBe(false);
    });
  });
});
