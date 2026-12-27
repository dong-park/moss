import { afterEach, describe, expect, test } from "bun:test";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { connect as netConnect } from "node:net";
import * as Y from "yjs";
import { MemoryDocumentStore } from "../src/documentStore.ts";
import { createSyncServer, type SyncServer } from "../src/server.ts";
import { startStandbyServer } from "../src/standby.ts";
import { getFreePort, makeConfig, signBoardToken, waitFor } from "./helpers.ts";

const BOARD = "b-standby-test";
const USER = crypto.randomUUID();

function rawUpgradeStatus(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, "127.0.0.1", () => {
      socket.write(
        `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
      );
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.includes("\r\n\r\n")) {
        socket.destroy();
        resolve(data.split("\r\n")[0] ?? "");
      }
    });
    socket.on("error", reject);
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error("upgrade probe timed out"));
    });
  });
}

describe("standby listener", () => {
  let sync: SyncServer | undefined;
  const cleanup: Array<{ provider: HocuspocusProvider; websocket: HocuspocusProviderWebsocket; doc: Y.Doc }> = [];

  afterEach(async () => {
    for (const handle of cleanup.splice(0)) {
      handle.provider.destroy();
      handle.websocket.destroy();
      handle.doc.destroy();
    }
    await sync?.destroy().catch(() => {});
    sync = undefined;
  });

  test("answers 503 to HTTP and WebSocket upgrade, then hands the port to the real server", async () => {
    const port = await getFreePort();
    const standby = startStandbyServer(port);
    const base = `http://127.0.0.1:${port}`;

    const response = await fetch(base);
    expect(response.status).toBe(503);
    expect(await rawUpgradeStatus(port)).toContain("503");

    await standby.stop();

    const store = new MemoryDocumentStore();
    sync = createSyncServer({
      config: makeConfig({ port }),
      store,
      isMember: async () => true,
      boardExists: async () => true,
    });
    expect(await sync.listen()).toBe(port);
    let ready: Response | undefined;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        ready = await fetch(base);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    expect(ready?.status).toBe(200);

    const doc = new Y.Doc();
    const websocket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}`, WebSocketPolyfill: WebSocket });
    const provider = new HocuspocusProvider({
      name: BOARD,
      token: await signBoardToken({ userId: USER, boardId: BOARD }),
      document: doc,
      websocketProvider: websocket,
    });
    provider.attach();
    cleanup.push({ provider, websocket, doc });
    await waitFor(() => provider.isSynced, { label: "client synced after activation" });
  });
});
