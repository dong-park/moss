import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Client } from "pg";
import { PostgresDocumentStore } from "../src/documentStore.ts";
import { createLeaderLock, type LeaderLock } from "../src/leaderLock.ts";
import { createDocumentsTable, startEmbeddedPg, type EmbeddedPgHandle } from "./helpers.ts";

const BOARD = "b-leader-lock";

describe("leader lock (embedded Postgres)", () => {
  let pgHandle: EmbeddedPgHandle;
  let admin: Client;
  let connection: { connectionString: string };
  const locks: LeaderLock[] = [];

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
  });

  function makeLock(onLost?: (error: Error) => void): LeaderLock {
    const lock = createLeaderLock({
      connection,
      pollIntervalMs: 20,
      heartbeatIntervalMs: 100,
      ...(onLost === undefined ? {} : { onLost }),
    });
    locks.push(lock);
    return lock;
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
