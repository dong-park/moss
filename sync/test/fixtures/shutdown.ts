import { createSyncServer } from "../../src/server.ts";
import { installShutdownHandlers, type ShutdownController } from "../../src/shutdown.ts";


const sync = createSyncServer({
  config: {
    port: 0, internalPort: 0, internalHost: "127.0.0.1", internalSecret: "test-internal",
    databaseUrl: "postgres://unused", jwtSecret: "test-secret-at-least-32-bytes-long!!",
    maxDocumentBytes: 10 * 1024 * 1024, maxConnectionsPerBoard: 10,
    debounceMs: 60000, maxDebounceMs: 60000,
  },
  store: {
    fetch: async () => null,
    store: async (_name, state) => {
      if (process.env.FAIL_STORE === "1") throw new Error("test store unavailable");
      await Bun.write(process.env.STATE_PATH!, state);
    },
    delete: async () => {},
  },
  isMember: async () => true,
  boardExists: async () => true,
});
const port = await sync.listen();
let controller: ShutdownController | undefined;
controller = installShutdownHandlers({
  sha: () => process.env.RELEASE_SHA,
  stopAccepting: () => {
    if (process.env.FAIL_DURING_SHUTDOWN === "1") {
      setTimeout(() => controller?.fail(), 20);
    }
  },
  closeControl: async () => {},
  destroySync: async () => {
    const delay = Number(process.env.DESTROY_DELAY_MS ?? "0");
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    await sync.destroy();
  },
  releaseLock: async () => {
    if (process.env.RELEASE_PATH === undefined) return;
    const saved = await Bun.file(process.env.STATE_PATH!).exists();
    await Bun.write(process.env.RELEASE_PATH, saved ? "after-save" : "before-save");
  },
  closeDatabase: async () => {
    await Bun.write(process.env.CLOSED_PATH!, "closed");
  },
});
console.log(JSON.stringify({ port }));
