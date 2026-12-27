import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createServer, connect as netConnect, type AddressInfo, type Socket } from "node:net";
import type { Client } from "pg";
import { PostgresDocumentStore } from "../src/documentStore.ts";
import {
  createLeaderLock,
  DEFAULT_HEARTBEAT_TIMEOUT_MS,
  type LeaderLock,
  type LeaderLockOptions,
} from "../src/leaderLock.ts";
import { createDocumentsTable, startEmbeddedPg, type EmbeddedPgHandle } from "./helpers.ts";

const BOARD = "b-leader-lock";

describe("leader lock (embedded Postgres)", () => {
  let pgHandle: EmbeddedPgHandle;
  let admin: Client;
  let connection: { connectionString: string };
  const locks: LeaderLock[] = [];
  const proxies: Array<{ close(): Promise<void> }> = [];

  beforeAll(async () => {
    pgHandle = await startEmbeddedPg();
    admin = pgHandle.pg.getPgClient();
    await admin.connect();
    await createDocumentsTable(admin);
    connection = { connectionString: `postgres://postgres:postgres@127.0.0.1:${pgHandle.port}/postgres` };
  });

  afterAll(async () => {
    await admin.end();
    await pgHandle.stop();
  });

  afterEach(async () => {
    for (const lock of locks.splice(0)) await lock.release().catch(() => {});
    for (const proxy of proxies.splice(0)) await proxy.close();
  });

  function makeLock(
    onLost?: (error: Error) => void,
    overrides: Partial<LeaderLockOptions> = {},
  ): LeaderLock {
    const lock = createLeaderLock({
      connection,
      pollIntervalMs: 20,
      heartbeatIntervalMs: 100,
      ...(onLost === undefined ? {} : { onLost }),
      ...overrides,
    });
    locks.push(lock);
    return lock;
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function startProxy(targetPort: number): Promise<{
    port: number;
    freeze(): void;
    clientClosed: Promise<void>;
    close(): Promise<void>;
  }> {
    return new Promise((resolve) => {
      const pairs: Array<{ client: Socket; upstream: Socket }> = [];
      let frozen = false;
      let resolveClosed!: () => void;
      const clientClosed = new Promise<void>((done) => { resolveClosed = done; });
      const server = createServer((client) => {
        const upstream = netConnect(targetPort, "127.0.0.1");
        const pair = { client, upstream };
        pairs.push(pair);
        client.on("data", (chunk) => { if (!frozen) upstream.write(chunk); });
        upstream.on("data", (chunk) => { if (!frozen) client.write(chunk); });
        client.on("error", () => {});
        upstream.on("error", () => {});
        client.on("close", () => { resolveClosed(); upstream.destroy(); });
        upstream.on("close", () => { client.destroy(); });
      });
      server.listen(0, "127.0.0.1", () => {
        const proxy = {
          port: (server.address() as AddressInfo).port,
          freeze: () => { frozen = true; },
          clientClosed,
          close: async () => {
            for (const pair of pairs) {
              pair.client.destroy();
              pair.upstream.destroy();
            }
            await new Promise<void>((done) => server.close(() => done()));
          },
        };
        proxies.push(proxy);
        resolve(proxy);
      });
    });
  }

  async function waitForBlockedStore(): Promise<void> {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const result = await admin.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO documents%'",
      );
      if (Number(result.rows[0]!.n) > 0) return;
      await sleep(10);
    }
    throw new Error("timed out waiting for a blocked snapshot store");
  }

  test("holds one session lock at a time and hands over after release", async () => {
    const first = makeLock();
    await first.waitForLeadership();
    expect(first.isLeader()).toBe(true);
    await first.query("SELECT 1");

    const second = makeLock();
    let secondReady = false;
    const waiting = second.waitForLeadership().then(() => {
      secondReady = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(secondReady).toBe(false);
    expect(second.isLeader()).toBe(false);

    const releasedAt = performance.now();
    await first.release();
    await waiting;
    expect(second.isLeader()).toBe(true);
    expect(performance.now() - releasedAt).toBeLessThan(1000);
    await second.query("SELECT 1");
  });

  test("a terminated lock connection notifies loss quickly and refuses further queries", async () => {
    const lost: Error[] = [];
    let notified!: () => void;
    const lostPromise = new Promise<void>((resolve) => { notified = resolve; });
    const first = makeLock((error) => {
      lost.push(error);
      notified();
    });
    await first.waitForLeadership();
    const pid = Number((await first.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);

    const second = makeLock();
    const waiting = second.waitForLeadership();
    const terminatedAt = performance.now();
    const result = await admin.query("SELECT pg_terminate_backend($1) AS ok", [pid]);
    expect(result.rows[0]!.ok).toBe(true);

    await lostPromise;
    expect(performance.now() - terminatedAt).toBeLessThan(1000);
    expect(lost).toHaveLength(1);
    await expect(first.query("SELECT 1")).rejects.toThrow();
    await waiting;
    expect(second.isLeader()).toBe(true);
  });

  test("default heartbeat timeout is five seconds", () => {
    expect(DEFAULT_HEARTBEAT_TIMEOUT_MS).toBe(5000);
  });

  test("a stalled heartbeat is reported lost and closes the socket within the timeout", async () => {
    const proxy = await startProxy(pgHandle.port);
    const lost: Error[] = [];
    let notified!: () => void;
    const lostPromise = new Promise<void>((resolve) => { notified = resolve; });
    const lock = makeLock((error) => {
      lost.push(error);
      notified();
    }, {
      connection: { connectionString: `postgres://postgres:postgres@127.0.0.1:${proxy.port}/postgres` },
      heartbeatIntervalMs: 20,
      heartbeatTimeoutMs: 100,
    });
    await lock.waitForLeadership();
    const pid = Number((await lock.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);

    proxy.freeze();
    const frozenAt = performance.now();
    await lostPromise;
    const elapsed = performance.now() - frozenAt;
    await proxy.clientClosed;
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);
    expect(lost).toHaveLength(1);
    expect(elapsed).toBeLessThan(1000);
    expect(lock.isLeader()).toBe(false);
    await expect(lock.query("SELECT 1")).rejects.toThrow();
  });

  test("a 5MB store that runs longer than the heartbeat timeout is not cut off", async () => {
    await admin.query(
      "INSERT INTO documents (name, data, updated_at) VALUES ('b-slow-store', $1, 0) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data",
      [Uint8Array.from([0])],
    );
    await admin.query("BEGIN");
    await admin.query("SELECT * FROM documents WHERE name = 'b-slow-store' FOR UPDATE");
    try {
      const lost: Error[] = [];
      const lock = makeLock((error) => lost.push(error), {
        heartbeatIntervalMs: 20,
        heartbeatTimeoutMs: 100,
      });
      await lock.waitForLeadership();
      const store = new PostgresDocumentStore(lock);
      const big = new Uint8Array(5 * 1024 * 1024);
      big.fill(7);
      const startedAt = performance.now();
      const storing = store.store("b-slow-store", big);
      await waitForBlockedStore();
      await sleep(350);
      expect(lost).toHaveLength(0);
      expect(lock.isLeader()).toBe(true);
      await admin.query("ROLLBACK");
      await storing;
      const elapsed = performance.now() - startedAt;
      const saved = await store.fetch("b-slow-store");
      expect(saved?.byteLength).toBe(big.byteLength);
      console.log(JSON.stringify({ check: "slow_store_heartbeat", store_ms: Number(elapsed.toFixed(1)) }));
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });

  test("an old leader's lost connection cannot overwrite the new leader's snapshot", async () => {
    const oldLock = makeLock();
    await oldLock.waitForLeadership();
    const oldStore = new PostgresDocumentStore(oldLock);
    await oldStore.store(BOARD, Uint8Array.from([1, 1, 1]));
    const pid = Number((await oldLock.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);

    const newLock = makeLock();
    const waiting = newLock.waitForLeadership();
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);
    await waiting;
    expect(newLock.isLeader()).toBe(true);
    await expect(oldLock.query("SELECT 1")).rejects.toThrow();

    const newStore = new PostgresDocumentStore(newLock);
    await newStore.store(BOARD, Uint8Array.from([2, 2, 2, 2]));
    await expect(oldStore.store(BOARD, Uint8Array.from([9, 9, 9]))).rejects.toThrow();
    expect(Uint8Array.from((await newStore.fetch(BOARD)) as Uint8Array)).toEqual(Uint8Array.from([2, 2, 2, 2]));
  });

});
