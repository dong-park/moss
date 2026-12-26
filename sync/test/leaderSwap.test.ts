import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { join } from "node:path";
import { Client } from "pg";
import * as Y from "yjs";
import { SYNC_LEADER_LOCK_ID, SYNC_LEADER_LOCK_KEY } from "../src/leaderLock.ts";
import {
  getFreePort,
  signBoardToken,
  startEmbeddedPg,
  TEST_INTERNAL_SECRET,
  TEST_SECRET,
  waitFor,
  type EmbeddedPgHandle,
} from "./helpers.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const INTERNAL_HEADER = { "x-moss-internal": TEST_INTERNAL_SECRET };

interface Spawned {
  child: ReturnType<typeof Bun.spawn>;
  port: number;
  internalPort: number;
  output: () => Promise<string>;
  exited: Promise<number>;
}

const children: Spawned[] = [];
const providers: Array<{ provider: HocuspocusProvider; websocket: HocuspocusProviderWebsocket; doc: Y.Doc }> = [];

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

describe("sync leader handoff (real Postgres)", () => {
  let pgHandle: EmbeddedPgHandle | undefined;
  let admin: Client;
  let observer: Client;
  let databaseUrl: string;

  beforeAll(async () => {
    const external = process.env.MOSS_SYNC_TEST_PG_URL;
    if (external !== undefined && external !== "") {
      databaseUrl = external;
      admin = new Client({ connectionString: databaseUrl });
      await admin.connect();
      observer = new Client({ connectionString: databaseUrl });
      await observer.connect();
    } else {
      pgHandle = await startEmbeddedPg();
      const dbRow = await (async () => {
        const probe = pgHandle!.pg.getPgClient();
        await probe.connect();
        const result = await probe.query("SELECT current_database() AS name");
        await probe.end();
        return result;
      })();
      const database = String(dbRow.rows[0]!.name);
      databaseUrl = `postgres://postgres:postgres@127.0.0.1:${pgHandle.port}/${database}`;
      admin = new Client({ connectionString: databaseUrl });
      await admin.connect();
      observer = new Client({ connectionString: databaseUrl });
      await observer.connect();
    }
    await admin.query(`
      DROP TABLE IF EXISTS documents, files, members, boards, folder_members, folders, user_suspensions CASCADE;
      CREATE TABLE documents (name text primary key, data bytea not null, updated_at bigint not null);
      CREATE TABLE user_suspensions (user_id uuid primary key, suspended_at bigint not null);
      CREATE TABLE folders (id text primary key, name text not null, parent_id text references folders (id));
      CREATE TABLE folder_members (folder_id text not null references folders (id), user_id uuid not null, role text not null);
      CREATE TABLE boards (id text primary key, name text not null, folder_id text references folders (id));
      CREATE TABLE members (board_id text not null references boards (id), user_id uuid not null, role text not null);
      CREATE TABLE files (id uuid primary key, board_id text not null references boards (id), name text not null);
      INSERT INTO boards (id, name, folder_id) VALUES
        ('b-handoff', 'handoff', null), ('b-swap', 'swap', null), ('b-lock', 'lock', null),
        ('b-big', 'big', null), ('b-other', 'other', null), ('b-baseline', 'baseline', null),
        ('b-shutdown-loss', 'shutdown-loss', null);
      INSERT INTO members (board_id, user_id, role) VALUES
        ('b-handoff', '${USER}', 'owner'), ('b-swap', '${USER}', 'owner'), ('b-lock', '${USER}', 'owner'),
        ('b-big', '${USER}', 'owner'), ('b-other', '${USER}', 'owner'), ('b-baseline', '${USER}', 'owner'),
        ('b-shutdown-loss', '${USER}', 'owner');
    `);
  });

  afterAll(async () => {
    await admin.end();
    await observer.end();
    await pgHandle?.stop();
  });

  afterEach(async () => {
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
  });

  async function spawnSync(overrides: Record<string, string> = {}): Promise<Spawned> {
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
      ...overrides,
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
      const stdout = child.stdout as ReadableStream<Uint8Array>;
      for await (const chunk of stdout) captured += decoder.decode(chunk, { stream: true });
    })();
    const stderrTask = (async () => {
      const stderr = child.stderr as ReadableStream<Uint8Array>;
      for await (const chunk of stderr) captured += decoder.decode(chunk, { stream: true });
    })();
    const exited = Promise.all([child.exited, stdoutTask, stderrTask]).then(([code]) => code);
    const proc: Spawned = {
      child,
      port,
      internalPort,
      exited,
      output: async () => {
        await exited;
        return captured;
      },
    };
    children.push(proc);
    return proc;
  }

  async function deployment(proc: Spawned): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(`http://127.0.0.1:${proc.internalPort}/deployment`, {
      headers: INTERNAL_HEADER,
      signal: AbortSignal.timeout(1000),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  async function waitReady(proc: Spawned): Promise<void> {
    await waitUntil(async () => {
      try {
        const probe = await deployment(proc);
        return probe.status === 200 && probe.body.status === "unversioned";
      } catch {
        return false;
      }
    }, 10000, "sync ready");
  }

  async function waitStandby(proc: Spawned): Promise<void> {
    await waitUntil(async () => {
      try {
        const probe = await deployment(proc);
        return probe.status === 503 && probe.body.status === "standby";
      } catch {
        return false;
      }
    }, 10000, "sync standby");
  }

  async function connect(port: number, board: string, doc: Y.Doc) {
    const websocket = new HocuspocusProviderWebsocket({
      url: `ws://127.0.0.1:${port}`,
      WebSocketPolyfill: WebSocket,
    });
    const provider = new HocuspocusProvider({
      name: board,
      token: await signBoardToken({ userId: USER, boardId: board }),
      document: doc,
      websocketProvider: websocket,
    });
    provider.attach();
    const handle = { provider, websocket, doc };
    providers.push(handle);
    await waitFor(() => provider.isSynced, { timeoutMs: 8000, label: `sync ${board}` });
    return handle;
  }

  async function lockPid(): Promise<number> {
    const result = await admin.query(
      `SELECT pid FROM pg_locks
       WHERE locktype = 'advisory' AND granted
         AND classid = $1::oid AND objid = $2::oid AND objsubid = 2`,
      [SYNC_LEADER_LOCK_KEY, SYNC_LEADER_LOCK_ID],
    );
    expect(result.rows).toHaveLength(1);
    return Number(result.rows[0]!.pid);
  }

  async function blockedStores(): Promise<number> {
    const result = await observer.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO documents%'",
    );
    return Number(result.rows[0]!.n);
  }

  async function exitWithin(proc: Spawned, timeoutMs: number): Promise<number> {
    return Promise.race([
      proc.exited,
      sleep(timeoutMs).then(() => {
        throw new Error(`sync did not exit within ${timeoutMs}ms`);
      }),
    ]);
  }

  async function readWords(board: string): Promise<Map<string, unknown>> {
    const result = await admin.query("SELECT data FROM documents WHERE name = $1", [board]);
    const row = result.rows[0];
    if (row === undefined) return new Map();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.data as Uint8Array);
    const entries = Array.from(doc.getMap("words").entries());
    doc.destroy();
    return new Map(entries);
  }

  test("standby takes over after the leader saves on SIGTERM within two seconds", async () => {
    const first = await spawnSync({ STORE_DEBOUNCE_MS: "50", STORE_MAX_DEBOUNCE_MS: "100" });
    await waitReady(first);
    const second = await spawnSync({ STORE_DEBOUNCE_MS: "50", STORE_MAX_DEBOUNCE_MS: "100" });
    await waitStandby(second);

    const writerDoc = new Y.Doc();
    const writer = await connect(first.port, "b-handoff", writerDoc);
    writerDoc.getMap("words").set("before", "saved on first");
    await waitFor(() => writer.provider.unsyncedChanges === 0, { label: "first ack" });
    await sleep(150);

    const startedAt = performance.now();
    process.kill(first.child.pid, "SIGTERM");
    await waitReady(second);
    const readyMs = performance.now() - startedAt;
    const observerDoc = new Y.Doc();
    await connect(second.port, "b-handoff", observerDoc);
    const syncedMs = performance.now() - startedAt;
    const firstExit = await first.exited;
    const firstOutput = await first.output();

    expect(firstExit).toBe(0);
    expect(firstOutput).toContain(JSON.stringify({ event: "moss_sync_shutdown_complete", sha: null }));
    expect(observerDoc.getMap("words").get("before")).toBe("saved on first");
    console.log(JSON.stringify({
      check: "handoff",
      ready_ms: Number(readyMs.toFixed(1)),
      client_synced_ms: Number(syncedMs.toFixed(1)),
    }));
    expect(syncedMs).toBeLessThan(2000);
  });

  test("standby exits 0 at once on SIGTERM without disturbing the leader", async () => {
    const leader = await spawnSync();
    await waitReady(leader);
    const standby = await spawnSync();
    await waitStandby(standby);

    const startedAt = performance.now();
    process.kill(standby.child.pid, "SIGTERM");
    expect(await standby.exited).toBe(0);
    const exitMs = performance.now() - startedAt;
    const output = await standby.output();
    expect(output).toContain(JSON.stringify({ event: "moss_sync_shutdown_complete", sha: null }));
    expect((await deployment(leader)).body).toEqual({ status: "unversioned" });
    console.log(JSON.stringify({ check: "standby_sigterm", exit_ms: Number(exitMs.toFixed(1)) }));
    expect(exitMs).toBeLessThan(2000);
  });

  test("a dropped pooled connection is replaced and the leader stays ready", async () => {
    const proc = await spawnSync();
    await waitReady(proc);
    const idle = await observer.query(
      `SELECT pid FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()
         AND query LIKE 'SELECT 1 FROM documents LIMIT 1%'`,
    );
    expect(idle.rows.length).toBeGreaterThan(0);
    await observer.query("SELECT pg_terminate_backend($1)", [idle.rows[0]!.pid]);
    await sleep(250);
    expect(proc.child.exitCode).toBeNull();
    const probe = await deployment(proc);
    expect(probe.status).toBe(200);
    expect(probe.body).toEqual({ status: "unversioned" });
  });

  test("ten swaps under continuous writes lose zero words", async () => {
    const opts = { STORE_DEBOUNCE_MS: "50", STORE_MAX_DEBOUNCE_MS: "100" };
    let active = await spawnSync(opts);
    await waitReady(active);
    let next = await spawnSync(opts);
    await waitStandby(next);

    const doc = new Y.Doc();
    let handle = await connect(active.port, "b-swap", doc);
    const written: string[] = [];
    let counter = 0;
    const writeWord = () => {
      const key = `w${counter}`;
      counter += 1;
      written.push(key);
      doc.getMap("words").set(key, key);
    };
    writeWord();
    const timer = setInterval(writeWord, 10);

    try {
      for (let swap = 0; swap < 10; swap += 1) {
        process.kill(active.child.pid, "SIGTERM");
        await waitReady(next);
        handle.provider.destroy();
        handle.websocket.destroy();
        providers.splice(providers.indexOf(handle), 1);
        handle = await connect(next.port, "b-swap", doc);
        const oldExit = await active.exited;
        expect(oldExit).toBe(0);
        expect(await active.output()).toContain("moss_sync_shutdown_complete");
        const fresh = await spawnSync(opts);
        await waitStandby(fresh);
        active = next;
        next = fresh;
      }
      clearInterval(timer);
      writeWord();
      await waitFor(() => handle.provider.unsyncedChanges === 0, { timeoutMs: 8000, label: "final ack" });
      await sleep(300);
      process.kill(active.child.pid, "SIGTERM");
      expect(await active.exited).toBe(0);
      const saved = await readWords("b-swap");
      const missing = written.filter((key) => !saved.has(key));
      console.log(JSON.stringify({ check: "ten_swaps", words_written: written.length, missing: missing.length }));
      expect(missing).toEqual([]);
    } finally {
      clearInterval(timer);
    }
  }, 60000);

  test("pg_terminate_backend on the lock exits 1 and cannot overwrite the new leader", async () => {
    const first = await spawnSync({ STORE_DEBOUNCE_MS: "60000", STORE_MAX_DEBOUNCE_MS: "60000" });
    await waitReady(first);
    const second = await spawnSync({ STORE_DEBOUNCE_MS: "20", STORE_MAX_DEBOUNCE_MS: "20" });
    await waitStandby(second);

    const oldDoc = new Y.Doc();
    const oldHandle = await connect(first.port, "b-lock", oldDoc);
    oldDoc.getMap("words").set("old", "must not overwrite");
    await waitFor(() => oldHandle.provider.unsyncedChanges === 0, { label: "old ack" });
    await sleep(150);

    const lock = await admin.query(
      `SELECT pid FROM pg_locks
       WHERE locktype = 'advisory' AND granted
         AND classid = $1::oid AND objid = $2::oid AND objsubid = 2`,
      [SYNC_LEADER_LOCK_KEY, SYNC_LEADER_LOCK_ID],
    );
    expect(lock.rows).toHaveLength(1);
    const terminatedAt = performance.now();
    await admin.query("SELECT pg_terminate_backend($1)", [lock.rows[0]!.pid]);
    const firstExit = await first.exited;
    const exitMs = performance.now() - terminatedAt;
    const firstOutput = await first.output();
    expect(firstExit).toBe(1);
    expect(firstOutput).toContain(JSON.stringify({ event: "moss_sync_shutdown_failed", sha: null }));
    expect(firstOutput).not.toContain("moss_sync_shutdown_complete");

    await waitReady(second);
    const newDoc = new Y.Doc();
    const newHandle = await connect(second.port, "b-lock", newDoc);
    newDoc.getMap("words").set("new", "kept");
    await waitFor(() => newHandle.provider.unsyncedChanges === 0, { label: "new ack" });
    await waitUntil(async () => (await readWords("b-lock")).get("new") === "kept", 5000, "new snapshot");
    await sleep(500);
    const finalWords = await readWords("b-lock");
    expect(finalWords.get("new")).toBe("kept");
    expect(finalWords.has("old")).toBe(false);
    console.log(JSON.stringify({ check: "lock_loss", exit_ms: Number(exitMs.toFixed(1)) }));
    expect(exitMs).toBeLessThan(2000);
  }, 30000);

  test("opening another board is not blocked while a 5MB save waits on the lock connection", async () => {
    const proc = await spawnSync({ STORE_DEBOUNCE_MS: "20", STORE_MAX_DEBOUNCE_MS: "20" });
    await waitReady(proc);
    const emptyState = Y.encodeStateAsUpdate(new Y.Doc());
    await admin.query(
      "INSERT INTO documents (name, data, updated_at) VALUES ('b-big', $1, 0) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data",
      [emptyState],
    );

    const baselineDoc = new Y.Doc();
    const baselineStarted = performance.now();
    await connect(proc.port, "b-baseline", baselineDoc);
    const baselineMs = performance.now() - baselineStarted;

    await admin.query("BEGIN");
    await admin.query("SELECT * FROM documents WHERE name = 'b-big' FOR UPDATE");
    try {
      const bigDoc = new Y.Doc();
      const bigHandle = await connect(proc.port, "b-big", bigDoc);
      bigDoc.getText("bulk").insert(0, "x".repeat(5 * 1024 * 1024));
      await waitFor(() => bigHandle.provider.unsyncedChanges === 0, { timeoutMs: 15000, label: "5MB update ack" });
      await waitUntil(async () => (await blockedStores()) > 0, 15000, "blocked 5MB store");

      const otherDoc = new Y.Doc();
      const started = performance.now();
      await connect(proc.port, "b-other", otherDoc);
      const duringMs = performance.now() - started;
      expect(await blockedStores()).toBeGreaterThan(0);
      expect(duringMs).toBeLessThan(1500);

      await admin.query("ROLLBACK");
      const unblockedAt = performance.now();
      await waitUntil(async () => {
        const result = await admin.query("SELECT length(data)::int AS n FROM documents WHERE name = 'b-big'");
        return Number(result.rows[0]?.n ?? 0) > 5 * 1024 * 1024;
      }, 15000, "5MB snapshot stored");
      const finishMs = performance.now() - unblockedAt;
      console.log(JSON.stringify({
        check: "read_during_big_save",
        baseline_open_ms: Number(baselineMs.toFixed(1)),
        open_while_store_blocked_ms: Number(duringMs.toFixed(1)),
        store_finish_after_unblock_ms: Number(finishMs.toFixed(1)),
      }));
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }, 60000);

  test("lock loss during shutdown gives failed marker and exit 1", async () => {
    const proc = await spawnSync({ STORE_DEBOUNCE_MS: "60000", STORE_MAX_DEBOUNCE_MS: "60000" });
    await waitReady(proc);
    const emptyState = Y.encodeStateAsUpdate(new Y.Doc());
    await admin.query(
      "INSERT INTO documents (name, data, updated_at) VALUES ('b-shutdown-loss', $1, 0) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data",
      [emptyState],
    );
    const doc = new Y.Doc();
    const handle = await connect(proc.port, "b-shutdown-loss", doc);
    doc.getMap("words").set("dirty", "held until shutdown");
    await waitFor(() => handle.provider.unsyncedChanges === 0, { label: "shutdown edit ack" });
    await sleep(100);

    const pid = await lockPid();
    await admin.query("BEGIN");
    await admin.query("SELECT * FROM documents WHERE name = 'b-shutdown-loss' FOR UPDATE");
    try {
      process.kill(proc.child.pid, "SIGTERM");
      await waitUntil(async () => (await blockedStores()) > 0, 5000, "shutdown persistence blocked");
      await admin.query("SELECT pg_terminate_backend($1)", [pid]);
      const code = await exitWithin(proc, 5000);
      const output = await proc.output();
      expect(code).toBe(1);
      expect(output).toContain(JSON.stringify({ event: "moss_sync_shutdown_failed", sha: null }));
      expect(output).not.toContain("moss_sync_shutdown_complete");
    } finally {
      await admin.query("ROLLBACK").catch(() => {});
    }
  }, 30000);
});
