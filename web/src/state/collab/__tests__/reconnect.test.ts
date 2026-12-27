// @vitest-environment node
import { createServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Server } from "@hocuspocus/server";
import * as Y from "yjs";
import { resetAuthStore, useAuth, type AuthSession } from "@/state/auth";
import { CLOSE_FORBIDDEN, realProviderFactory, type CollabProviderHandle } from "../provider";
import { configureCollab, resetCollabStore, useCollab } from "../store";

/**
 * spec/zero-downtime-deploy.md §7 — 재연결은 1초에서 시작해 최대 3초.
 * 진짜 Hocuspocus 서버를 임의 포트에 띄워 시간을 잰다.
 */

const DOC = "b-reconnect";
const TOKEN = "good-token";
const NOTES = "notes";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  predicate: () => boolean,
  { timeoutMs = 5000, intervalMs = 20, label = "condition" } = {},
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await sleep(intervalMs);
  }
}

function textOf(update: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return doc.getText(NOTES).toString();
}

interface TestServer {
  server: Server;
  url: string;
  authAttempts: () => number;
  stop(): Promise<unknown>;
}

async function startServer(
  port: number,
  stored: Map<string, Uint8Array>,
): Promise<TestServer> {
  let attempts = 0;
  const server = new Server({
    port,
    address: "127.0.0.1",
    quiet: true,
    stopOnSignals: false,
    debounce: 20,
    maxDebounce: 100,
    unloadImmediately: true,
    async onAuthenticate({ token }) {
      attempts += 1;
      if (token !== TOKEN) throw new Error("denied");
    },
    async onLoadDocument({ document, documentName }) {
      const saved = stored.get(documentName);
      if (saved) Y.applyUpdate(document, saved);
    },
    async onStoreDocument({ document, documentName }) {
      stored.set(documentName, Y.encodeStateAsUpdate(document));
    },
  });
  await server.listen();
  return {
    server,
    url: `ws://127.0.0.1:${port}`,
    authAttempts: () => attempts,
    stop: async () => {
      for (const socket of server.webSocketServer.clients) socket.terminate();
      await server.destroy();
    },
  };
}

function connectViaStore(url: string, boardToken: string): void {
  const doc = new Y.Doc();
  configureCollab({
    providerFactory: realProviderFactory,
    fetchBoardToken: async () => ({ boardToken, expiresInSeconds: 3600 }),
    getBoardDoc: () => doc,
    syncUrl: () => url,
    now: () => Date.now(),
  });
}

function authenticate(): void {
  const enc = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const makeToken = (expSeconds: number) =>
    `${enc({ alg: "HS256" })}.${enc({ exp: expSeconds })}.sig`;
  const session: AuthSession = {
    accessToken: makeToken(9_999_999_999),
    refreshToken: makeToken(9_999_999_999),
    user: { id: "u1", name: "동환", avatar: null },
  };
  useAuth.setState({
    session,
    user: session.user,
    status: "authenticated",
    hydrated: true,
    hydrating: false,
  });
}

const servers: TestServer[] = [];
const handles: CollabProviderHandle[] = [];

beforeEach(() => {
  resetAuthStore();
  resetCollabStore();
});

afterEach(async () => {
  vi.restoreAllMocks();
  resetCollabStore();
  resetAuthStore();
  for (const handle of handles.splice(0)) {
    try {
      handle.destroy();
    } catch {
      /* 이미 닫힌 provider */
    }
  }
  for (const server of servers.splice(0)) {
    await server.stop();
  }
});

describe("재연결", () => {
  it(
    "서버를 12초 껐다 켜면 1~3초 간격으로 재시도해 켠 뒤 5초 안에 다시 붙고, 꺼진 동안 고친 내용이 서버 문서에 있다",
    async () => {
      const port = await freePort();
      const stored = new Map<string, Uint8Array>();
      let running = await startServer(port, stored);
      servers.push(running);

      const doc = new Y.Doc();
      let status = "idle";
      let synced = false;
      let closed = 0;
      let authFailed = 0;
      const attempts: number[] = [];
      const handle = realProviderFactory.create({
        url: running.url,
        name: DOC,
        document: doc,
        token: async () => TOKEN,
        onStatus: (next) => {
          status = next;
          if (next !== "connected") synced = false;
          if (next === "connecting") {
            const at = Date.now();
            if (attempts.length === 0 || at - attempts[attempts.length - 1] > 50) {
              attempts.push(at);
            }
          }
        },
        onAuthenticationFailed: () => {
          authFailed += 1;
        },
        onClose: () => {
          closed += 1;
        },
        onSynced: () => {
          synced = true;
        },
      });
      handles.push(handle);
      handle.connect();

      await waitFor(() => status === "connected" && synced, { label: "first sync" });
      doc.getText(NOTES).insert(0, "배포 전");
      await waitFor(
        () => {
          const saved = stored.get(DOC);
          return saved !== undefined && textOf(saved).includes("배포 전");
        },
        { label: "first snapshot" },
      );

      await running.stop();
      servers.splice(servers.indexOf(running), 1);
      const downAt = Date.now();
      await waitFor(() => status === "disconnected" || closed > 0, {
        label: "server down noticed",
      });

      doc.getText(NOTES).insert(doc.getText(NOTES).length, " · 꺼진 동안");

      // 재시도 간격의 상한은 무작위 지연의 최대값에서 드러난다 — 최대 지연을 고정한다.
      vi.spyOn(Math, "random").mockReturnValue(0.999);
      await sleep(11_000);
      const gaps = attempts
        .filter((at) => at >= downAt)
        .map((at, index, all) => (index === 0 ? 0 : at - all[index - 1]))
        .slice(1);
      expect(gaps.length).toBeGreaterThanOrEqual(3);
      for (const gap of gaps) {
        expect(gap, `재시도 간격 ${gaps.join(",")}`).toBeGreaterThanOrEqual(900);
        expect(gap, `재시도 간격 ${gaps.join(",")}`).toBeLessThanOrEqual(3500);
      }
      vi.restoreAllMocks();
      await sleep(Math.max(0, downAt + 12_000 - Date.now()));

      running = await startServer(port, stored);
      servers.push(running);
      const upAt = Date.now();
      await waitFor(() => status === "connected" && synced, {
        timeoutMs: 5000,
        label: "reconnect",
      });
      const reconnectMs = Date.now() - upAt;
      expect(reconnectMs, `재연결까지 ${reconnectMs}ms`).toBeLessThan(5000);
      expect(authFailed).toBe(0);

      await waitFor(
        () => {
          const live = running.server.hocuspocus.documents.get(DOC);
          const text = live?.getText(NOTES).toString() ?? "";
          return text.includes("배포 전") && text.includes("꺼진 동안");
        },
        { label: "server document has offline edit" },
      );
      const live = running.server.hocuspocus.documents.get(DOC);
      expect(live?.getText(NOTES).toString()).toBe("배포 전 · 꺼진 동안");
    },
    40_000,
  );

  it("4403으로 끊기면 다시 붙지 않는다", async () => {
    const port = await freePort();
    const stored = new Map<string, Uint8Array>();
    const running = await startServer(port, stored);
    servers.push(running);

    connectViaStore(running.url, TOKEN);
    authenticate();
    await useCollab.getState().connect(DOC);
    await waitFor(() => useCollab.getState().status === "connected", {
      label: "connected",
    });

    const serverDoc = running.server.hocuspocus.documents.get(DOC);
    expect(serverDoc).toBeDefined();
    for (const connection of serverDoc!.getConnections()) {
      connection.webSocket.close(CLOSE_FORBIDDEN, "revoked");
    }

    await waitFor(() => useCollab.getState().revokedBoardId === DOC, { label: "revoked" });
    expect(useCollab.getState().boardId).toBeNull();
    expect(running.authAttempts()).toBe(1);

    await sleep(2500);
    expect(running.authAttempts()).toBe(1);
    expect(running.server.hocuspocus.getConnectionsCount()).toBe(0);
  }, 15_000);

  it("인증을 거절하면 다시 붙지 않는다", async () => {
    const port = await freePort();
    const stored = new Map<string, Uint8Array>();
    const running = await startServer(port, stored);
    servers.push(running);

    connectViaStore(running.url, "wrong-token");
    authenticate();
    await useCollab.getState().connect(DOC);

    await waitFor(() => useCollab.getState().error !== null, { label: "auth failure" });
    expect(running.authAttempts()).toBe(1);

    await sleep(1500);
    expect(running.authAttempts()).toBe(1);
    expect(running.server.hocuspocus.getConnectionsCount()).toBe(0);
  }, 15_000);

  it("destroy한 뒤에는 소켓을 다시 열지 않는다", async () => {
    const port = await freePort();
    const stored = new Map<string, Uint8Array>();
    const running = await startServer(port, stored);
    servers.push(running);

    const doc = new Y.Doc();
    let status = "idle";
    let closed = 0;
    const handle = realProviderFactory.create({
      url: running.url,
      name: DOC,
      document: doc,
      token: async () => TOKEN,
      onStatus: (next) => {
        status = next;
      },
      onAuthenticationFailed: () => {},
      onClose: () => {
        closed += 1;
      },
    });
    handles.push(handle);
    handle.connect();
    await waitFor(() => status === "connected", { label: "connected" });

    // 서버가 소켓을 끊으면 provider는 1초 뒤 재연결을 예약한다 — 그 전에 정리한다.
    for (const connection of running.server.hocuspocus.documents.get(DOC)?.getConnections() ?? []) {
      connection.webSocket.terminate();
    }
    await waitFor(() => closed > 0, { label: "closed" });
    handle.destroy();

    await sleep(2500);
    expect(running.authAttempts()).toBe(1);
    expect(running.server.hocuspocus.getConnectionsCount()).toBe(0);
    expect(running.server.webSocketServer.clients.size).toBe(0);
  }, 15_000);
});
