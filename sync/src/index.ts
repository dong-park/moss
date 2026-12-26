import { Pool } from "pg";
import { readBuildSha } from "./buildSha.ts";
import { loadConfig, toPgConnection } from "./config.ts";
import { ensureDocumentsTable, PostgresDocumentStore, type Queryable } from "./documentStore.ts";
import { startInternalServer } from "./internalServer.ts";
import { createLeaderLock } from "./leaderLock.ts";
import { createKtorIntrospector } from "./mcp.ts";
import { createKtorFileStore } from "./mcpFiles.ts";
import { createPostgresBoardSource } from "./mcpBoards.ts";
import { readTools } from "./mcpReadTools.ts";
import { writeTools } from "./mcpWriteTools.ts";
import { createPostgresBoardExists, createPostgresMembership } from "./membership.ts";
import { createSyncServer } from "./server.ts";
import { checkDatabase } from "./readiness.ts";
import { installRecentErrors } from "./recentErrors.ts";
import { installShutdownHandlers, type ShutdownController } from "./shutdown.ts";
import { startStandbyServer, type StandbyServer } from "./standby.ts";

async function main(): Promise<void> {
  installRecentErrors();
  const config = loadConfig();
  const pool = new Pool({ ...toPgConnection(config), max: 5 });
  let accepting = true;
  let leading = false;
  let standby: StandbyServer | undefined;
  let shutdown: ShutdownController | undefined;

  // [P1] Ktor's Flyway migration owns `documents`; wait for it instead of
  // binding the socket and losing edits to "relation does not exist".
  await ensureDocumentsTable(pool);

  const lock = createLeaderLock({
    connection: toPgConnection(config),
    onLost: (error) => {
      console.warn("moss sync lost its leader lock:", error.message);
      shutdown?.fail();
    },
  });
  // Every snapshot write uses the lock connection itself: if the session dies,
  // Postgres aborts its work before another sync can acquire the lock. Reads use
  // the pool; a sync only serves after it holds the lock, so the old leader's
  // last store has already committed.
  const documentConnection: Queryable = {
    query: (text, values) => lock.query(text, values),
  };
  const reader = new PostgresDocumentStore(pool);
  const writer = new PostgresDocumentStore(documentConnection);
  const isMember = createPostgresMembership(pool);
  const store = {
    fetch: (name: string) => reader.fetch(name),
    store: (name: string, state: Uint8Array) => writer.store(name, state),
    delete: (name: string) => writer.delete(name),
  };
  const sync = createSyncServer({
    config,
    store,
    isMember,
    boardExists: createPostgresBoardExists(pool),
    ...(config.mcp !== undefined
      ? {
          mcp: {
            config: config.mcp,
            introspect: createKtorIntrospector(config.mcp, config.internalSecret),
            isMember,
            boards: createPostgresBoardSource(pool, store),
            files: createKtorFileStore(config.mcp, config.internalSecret),
            tools: [...readTools, ...writeTools],
          },
        }
      : {}),
  });

  const stopStandby = async () => {
    const current = standby;
    standby = undefined;
    if (current !== undefined) await current.stop();
  };
  standby = startStandbyServer(config.port);

  const internal = await startInternalServer({
    port: config.internalPort,
    host: config.internalHost,
    secret: config.internalSecret,
    deployment: {
      sha: () => process.env.RELEASE_SHA,
      buildSha: readBuildSha,
      standby: () => !leading,
      ready: () => accepting && leading && sync.server.httpServer.listening,
      // Bounded for the readiness probe only; business queries keep the pool's defaults.
      checkDatabase: () => checkDatabase(pool, 3000),
    },
    revokeBoard: sync.revokeBoard,
    kickMember: sync.kickMember,
  });

  console.log(`moss sync standby on :${standby.port} (internal control :${internal.port})`);

  shutdown = installShutdownHandlers({
    sha: readBuildSha,
    stopAccepting: () => { accepting = false; },
    closeControl: () => internal.close(),
    destroySync: async () => {
      await stopStandby();
      await sync.destroy();
    },
    releaseLock: () => lock.release(),
    closeDatabase: async () => {
      await lock.close();
      await pool.end();
    },
  });

  void lock.waitForLeadership().then(
    async () => {
      if (!accepting || !lock.isLeader()) return;
      try {
        await stopStandby();
        if (!accepting) return;
        const port = await sync.listen();
        if (!accepting) {
          await sync.destroy().catch(() => {});
          return;
        }
        leading = true;
        console.log(`moss sync listening on ws://0.0.0.0:${port}`);
      } catch (error) {
        console.error("moss sync failed to start:", error instanceof Error ? error.message : error);
        shutdown?.fail();
      }
    },
    () => {
      // Closing during standby shutdown rejects the wait; nothing to start.
    },
  );
}

try {
  await main();
} catch (error) {
  console.error("moss sync failed to start:", error instanceof Error ? error.message : error);
  process.exit(1);
}
