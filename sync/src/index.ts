import { Pool } from "pg";
import { readBuildSha } from "./buildSha.ts";
import { loadConfig, toPgConnection } from "./config.ts";
import { ensureDocumentsTable, PostgresDocumentStore } from "./documentStore.ts";
import { startInternalServer } from "./internalServer.ts";
import { createKtorIntrospector } from "./mcp.ts";
import { createKtorFileStore } from "./mcpFiles.ts";
import { createPostgresBoardSource } from "./mcpBoards.ts";
import { readTools } from "./mcpReadTools.ts";
import { writeTools } from "./mcpWriteTools.ts";
import { createPostgresBoardExists, createPostgresMembership } from "./membership.ts";
import { createSyncServer } from "./server.ts";
import { checkDatabase } from "./readiness.ts";
import { installRecentErrors } from "./recentErrors.ts";
import { installShutdownHandlers } from "./shutdown.ts";

async function main(): Promise<void> {
  installRecentErrors();
  const config = loadConfig();
  const pool = new Pool({ ...toPgConnection(config), max: 5 });
  let accepting = true;

  // [P1] Ktor's Flyway migration owns `documents`; wait for it instead of
  // binding the socket and losing edits to "relation does not exist".
  await ensureDocumentsTable(pool);

  const isMember = createPostgresMembership(pool);
  const store = new PostgresDocumentStore(pool);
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
  const port = await sync.listen();

  const internal = await startInternalServer({
    port: config.internalPort,
    host: config.internalHost,
    secret: config.internalSecret,
    deployment: {
      sha: () => process.env.RELEASE_SHA,
      buildSha: readBuildSha,
      ready: () => accepting && sync.server.httpServer.listening,
      // Bounded for the readiness probe only; business queries keep the pool's defaults.
      checkDatabase: () => checkDatabase(pool, 3000),
    },
    revokeBoard: sync.revokeBoard,
    kickMember: sync.kickMember,
  });

  console.log(`moss sync listening on ws://0.0.0.0:${port} (internal control :${internal.port})`);

  installShutdownHandlers({
    sha: readBuildSha,
    stopAccepting: () => { accepting = false; },
    closeControl: () => internal.close(),
    destroySync: () => sync.destroy(),
    closeDatabase: () => pool.end(),
  });
}

try {
  await main();
} catch (error) {
  console.error("moss sync failed to start:", error instanceof Error ? error.message : error);
  process.exit(1);
}
