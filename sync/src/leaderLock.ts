import { Client, type ClientConfig } from "pg";
import type { Queryable } from "./documentStore.ts";

/**
 * Two-int session advisory lock key. "moss" in the first int; the second
 * separates this lock from any other advisory lock the app may add later.
 */
export const SYNC_LEADER_LOCK_KEY = 0x6d6f7373;
export const SYNC_LEADER_LOCK_ID = 1;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 5000;

const LOCK_HELD_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM pg_locks
    WHERE locktype = 'advisory' AND granted
      AND pid = pg_backend_pid()
      AND classid = $1::oid AND objid = $2::oid AND objsubid = 2
  ) AS held`;

export interface LeaderLockOptions {
  connection: ClientConfig;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  onLost?: (error: Error) => void;
}

export interface LeaderLock extends Queryable {
  /** Connects and waits until this process holds the single sync session lock. */
  waitForLeadership(): Promise<void>;
  isLeader(): boolean;
  /** Unlocks and closes the dedicated connection. Safe to call when not leading. */
  release(): Promise<void>;
  /** Closes the dedicated connection without an explicit unlock query. */
  close(): Promise<void>;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function createLeaderLock(options: LeaderLockOptions): LeaderLock {
  const pollMs = options.pollIntervalMs ?? 50;
  const heartbeatMs = options.heartbeatIntervalMs ?? 500;
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  const connection = options.connection;
  let client: Client | undefined;
  let leader = false;
  let closed = false;
  let polling: Promise<void> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let heartbeatBusy = false;
  let heartbeatTimeout: ReturnType<typeof setTimeout> | undefined;
  let foreground = 0;
  let sleepTimer: ReturnType<typeof setTimeout> | undefined;
  let sleepResolve: (() => void) | undefined;

  function cancelSleep(): void {
    if (sleepTimer !== undefined) {
      clearTimeout(sleepTimer);
      sleepTimer = undefined;
    }
    const resolve = sleepResolve;
    sleepResolve = undefined;
    resolve?.();
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      sleepResolve = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = undefined;
        sleepResolve = undefined;
        resolve();
      }, ms);
    });
  }

  function clearHeartbeatTimeout(): void {
    if (heartbeatTimeout !== undefined) {
      clearTimeout(heartbeatTimeout);
      heartbeatTimeout = undefined;
    }
  }

  function stopHeartbeat(): void {
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    clearHeartbeatTimeout();
    heartbeatBusy = false;
  }

  function notifyLost(error: Error): void {
    try {
      options.onLost?.(error);
    } catch {
      // The callback starts shutdown; a throw must not leave a stale leader flag.
    }
  }

  function handleLost(candidate: Client, error: Error): void {
    if (client !== candidate) return;
    client = undefined;
    const wasLeader = leader;
    leader = false;
    stopHeartbeat();
    void candidate.end().catch(() => {});
    if (wasLeader) notifyLost(error);
  }

  async function ensureClient(): Promise<Client> {
    if (closed) throw new Error("leader lock closed");
    if (client !== undefined) return client;
    const next = new Client(connection);
    next.on("error", (error) => handleLost(next, toError(error)));
    next.on("end", () => handleLost(next, new Error("leader lock connection ended")));
    client = next;
    try {
      await next.connect();
    } catch (error) {
      if (client === next) client = undefined;
      await next.end().catch(() => {});
      throw error;
    }
    if (closed || client !== next) {
      await next.end().catch(() => {});
      throw new Error("leader lock closed");
    }
    return next;
  }

  async function beat(candidate: Client): Promise<void> {
    // A serialized save on the same connection can run longer than the heartbeat
    // timeout. Its own eventual answer proves the connection, so only probe when
    // no foreground query is in flight.
    if (!leader || heartbeatBusy || client !== candidate || foreground > 0) return;
    heartbeatBusy = true;
    let timedOut = false;
    const query = candidate.query(LOCK_HELD_SQL, [SYNC_LEADER_LOCK_KEY, SYNC_LEADER_LOCK_ID]);
    query.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      heartbeatTimeout = setTimeout(() => {
        timedOut = true;
        const error = new Error("leader lock heartbeat timed out");
        handleLost(candidate, error);
        reject(error);
      }, heartbeatTimeoutMs);
    });
    try {
      const result = await Promise.race([query, timeout]);
      if (!leader || client !== candidate) return;
      if (result.rows[0]?.held !== true) {
        handleLost(candidate, new Error("leader advisory lock is no longer held"));
      }
    } catch (error) {
      if (!timedOut) handleLost(candidate, toError(error));
    } finally {
      clearHeartbeatTimeout();
      heartbeatBusy = false;
    }
  }

  function startHeartbeat(candidate: Client): void {
    stopHeartbeat();
    heartbeat = setInterval(() => {
      void beat(candidate);
    }, heartbeatMs);
  }

  async function acquireLoop(): Promise<void> {
    while (!closed && !leader) {
      let current: Client;
      try {
        current = await ensureClient();
      } catch (error) {
        if (closed) throw new Error("leader lock closed");
        await sleep(Math.max(pollMs, 250));
        continue;
      }
      try {
        const result = await current.query(
          "SELECT pg_try_advisory_lock($1, $2) AS acquired",
          [SYNC_LEADER_LOCK_KEY, SYNC_LEADER_LOCK_ID],
        );
        if (result.rows[0]?.acquired === true) {
          if (closed) {
            await current.query("SELECT pg_advisory_unlock($1, $2)", [SYNC_LEADER_LOCK_KEY, SYNC_LEADER_LOCK_ID]).catch(() => {});
            throw new Error("leader lock closed");
          }
          leader = true;
          startHeartbeat(current);
          return;
        }
      } catch (error) {
        if (closed) throw new Error("leader lock closed");
        handleLost(current, toError(error));
        await sleep(Math.max(pollMs, 250));
        continue;
      }
      await sleep(pollMs);
    }
    throw new Error("leader lock closed");
  }

  async function closeConnection(unlock: boolean): Promise<void> {
    closed = true;
    cancelSleep();
    stopHeartbeat();
    const current = client;
    const wasLeader = leader;
    client = undefined;
    leader = false;
    if (current === undefined) return;
    try {
      if (unlock && wasLeader) {
        await current.query("SELECT pg_advisory_unlock($1, $2)", [SYNC_LEADER_LOCK_KEY, SYNC_LEADER_LOCK_ID]);
      }
    } catch {
      // Closing the connection releases the session lock even if the explicit unlock fails.
    } finally {
      await current.end().catch(() => {});
    }
  }

  return {
    waitForLeadership: () => {
      if (leader) return Promise.resolve();
      if (closed) return Promise.reject(new Error("leader lock closed"));
      if (polling === undefined) {
        polling = acquireLoop().finally(() => {
          polling = undefined;
        });
      }
      return polling;
    },
    isLeader: () => leader && !closed,
    query: async (text, values) => {
      if (closed || !leader || client === undefined) throw new Error("sync is not the leader");
      const current = client;
      foreground += 1;
      try {
        return await current.query(text, values);
      } finally {
        foreground -= 1;
      }
    },
    release: () => closeConnection(true),
    close: () => closeConnection(false),
  };
}
