import { describe, expect, test } from "bun:test";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import EmbeddedPostgres from "embedded-postgres";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import * as Y from "yjs";
import {
  getFreePort,
  signBoardToken,
  TEST_INTERNAL_SECRET,
  TEST_SECRET,
  waitFor,
} from "./helpers.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const BOARD = "b-restart";
const INTERNAL_HEADER = { "x-moss-internal": TEST_INTERNAL_SECRET };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
  label = "condition",
): Promise<void> {
  const started = performance.now();
  for (;;) {
    if (await predicate()) return;
    if (performance.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await sleep(10);
  }
}

describe("sync with a Postgres restart (embedded real Postgres)", () => {
  test("active sync exits 1 on restart, and a new sync becomes ready and accepts after", async () => {
    const directory = await mkdtemp(join(tmpdir(), "moss-sync-pgrestart-"));
    const pgPort = await getFreePort();
    const pg = new EmbeddedPostgres({
      databaseDir: directory,
      port: pgPort,
      user: "postgres",
      password: "postgres",
      persistent: true,
      onLog: () => {},
      onError: () => {},
    });
    const children: Array<{ child: ReturnType<typeof Bun.spawn>; port: number; internalPort: number; exited: Promise<number>; output: () => Promise<string> }> = [];
    const providers: Array<{ provider: HocuspocusProvider; websocket: HocuspocusProviderWebsocket; doc: Y.Doc }> = [];
    let started = false;

    try {
      await pg.initialise();
      await pg.start();
      started = true;
      const probe = pg.getPgClient();
      await probe.connect();
      const dbName = String((await probe.query("SELECT current_database() AS name")).rows[0]!.name);
      await probe.end();
      const databaseUrl = `postgres://postgres:postgres@127.0.0.1:${pgPort}/${dbName}`;

      const admin = new Client({ connectionString: databaseUrl });
      await admin.connect();
      await admin.query(`
        CREATE TABLE documents (name text primary key, data bytea not null, updated_at bigint not null);
        CREATE TABLE user_suspensions (user_id uuid primary key, suspended_at bigint not null);
        CREATE TABLE folders (id text primary key, name text not null, parent_id text references folders (id));
        CREATE TABLE folder_members (folder_id text not null references folders (id), user_id uuid not null, role text not null);
        CREATE TABLE boards (id text primary key, name text not null, folder_id text references folders (id));
        CREATE TABLE members (board_id text not null references boards (id), user_id uuid not null, role text not null);
        CREATE TABLE files (id uuid primary key, board_id text not null references boards (id), name text not null);
        INSERT INTO boards (id, name, folder_id) VALUES ('${BOARD}', 'restart', null);
        INSERT INTO members (board_id, user_id, role) VALUES ('${BOARD}', '${USER}', 'owner');
      `);

      async function spawnSync() {
        const port = await getFreePort();
        const internalPort = await getFreePort();
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) {
          if (value !== undefined) env[key] = value;
        }
        delete env.RELEASE_SHA;
        delete env.KTOR_INTERNAL_URL;
        delete env.DATABASE_USER;
        delete env.DATABASE_PASSWORD;
        delete env.SYNC_INTERNAL_HOST;
        Object.assign(env, {
          DATABASE_URL: databaseUrl,
          JWT_SECRET: TEST_SECRET,
          SYNC_INTERNAL_SECRET: TEST_INTERNAL_SECRET,
          PORT: String(port),
          INTERNAL_PORT: String(internalPort),
          STORE_DEBOUNCE_MS: "20",
          STORE_MAX_DEBOUNCE_MS: "20",
        });
        const child = Bun.spawn([process.execPath, "run", "src/index.ts"], {
          cwd: join(import.meta.dir, ".."),
          env,
          stdout: "pipe",
          stderr: "pipe",
        });
        let captured = "";
        const decoder = new TextDecoder();
        const stdoutTask = (async () => {
          for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
            captured += decoder.decode(chunk, { stream: true });
          }
        })();
        const stderrTask = (async () => {
          for await (const chunk of child.stderr as ReadableStream<Uint8Array>) {
            captured += decoder.decode(chunk, { stream: true });
          }
        })();
        const exited = Promise.all([child.exited, stdoutTask, stderrTask]).then(([code]) => code);
        const proc = { child, port, internalPort, exited, output: async () => { await exited; return captured; } };
        children.push(proc);
        return proc;
      }

      async function waitReady(proc: Awaited<ReturnType<typeof spawnSync>>): Promise<void> {
        await waitUntil(async () => {
          try {
            const response = await fetch(`http://127.0.0.1:${proc.internalPort}/deployment`, {
              headers: INTERNAL_HEADER,
              signal: AbortSignal.timeout(1000),
            });
            const body = (await response.json()) as Record<string, unknown>;
            return response.status === 200 && body.status === "unversioned";
          } catch {
            return false;
          }
        }, 10000, "sync ready");
      }

      async function connect(port: number, doc: Y.Doc) {
        const websocket = new HocuspocusProviderWebsocket({
          url: `ws://127.0.0.1:${port}`,
          WebSocketPolyfill: WebSocket,
        });
        const provider = new HocuspocusProvider({
          name: BOARD,
          token: await signBoardToken({ userId: USER, boardId: BOARD }),
          document: doc,
          websocketProvider: websocket,
        });
        provider.attach();
        const handle = { provider, websocket, doc };
        providers.push(handle);
        await waitFor(() => provider.isSynced, { timeoutMs: 8000, label: "sync ready" });
        return handle;
      }

      const first = await spawnSync();
      await waitReady(first);
      const writerDoc = new Y.Doc();
      const writer = await connect(first.port, writerDoc);
      writerDoc.getMap("words").set("before", "survived restart");
      await waitFor(() => writer.provider.unsyncedChanges === 0, { label: "writer ack" });
      await waitUntil(async () => {
        const result = await admin.query("SELECT data FROM documents WHERE name = $1", [BOARD]);
        const row = result.rows[0];
        if (row === undefined) return false;
        const restored = new Y.Doc();
        Y.applyUpdate(restored, row.data as Uint8Array);
        const value = restored.getMap("words").get("before");
        restored.destroy();
        return value === "survived restart";
      }, 5000, "first snapshot stored");
      await admin.end();

      await pg.stop();
      started = false;
      const exitCode = await Promise.race([
        first.exited,
        sleep(8000).then(() => {
          throw new Error("active sync did not exit after Postgres stopped");
        }),
      ]);
      const firstOutput = await first.output();
      expect(exitCode).toBe(1);
      expect(firstOutput).toContain(JSON.stringify({ event: "moss_sync_shutdown_failed", sha: null }));
      expect(firstOutput).not.toContain("moss_sync_shutdown_complete");

      await pg.start();
      started = true;
      const second = await spawnSync();
      await waitReady(second);
      const observerDoc = new Y.Doc();
      await connect(second.port, observerDoc);
      expect(observerDoc.getMap("words").get("before")).toBe("survived restart");
    } finally {
      for (const handle of providers.splice(0)) {
        handle.provider.destroy();
        handle.websocket.destroy();
        handle.doc.destroy();
      }
      for (const proc of children.splice(0)) {
        if (proc.child.exitCode === null) {
          proc.child.kill("SIGKILL");
          await proc.exited.catch(() => {});
        }
      }
      if (started) await pg.stop().catch(() => {});
      await rm(directory, { recursive: true, force: true });
    }
  }, 60000);
});
