import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  INTERNAL_SECRET_HEADER,
  secretMatches,
  startInternalServer,
  type InternalServer,
} from "../src/internalServer.ts";
import { recordConsole } from "../src/recentErrors.ts";
import { TEST_INTERNAL_SECRET } from "./helpers.ts";

const BOARD = "b-abc123";
const USER = "11111111-1111-4111-8111-111111111111";

describe("internal close endpoint", () => {
  let server: InternalServer;
  let base: string;
  let revoked: string[];
  let kicked: Array<{ boardId: string; userId: string; suspended?: boolean }>;
  let closed = 0;
  let sha: string | undefined;
  let built: string | undefined;
  let ready: boolean;
  let standby: boolean;
  let dbFails: boolean;

  beforeEach(async () => {
    revoked = [];
    kicked = [];
    closed = 0;
    sha = "a".repeat(40);
    built = sha;
    ready = true;
    standby = false;
    dbFails = false;
    server = await startInternalServer({
      port: 0,
      deployment: {
        sha: () => sha,
        buildSha: () => built,
        ready: () => ready,
        standby: () => standby,
        checkDatabase: async () => { if (dbFails) throw new Error("db down"); },
      },
      secret: TEST_INTERNAL_SECRET,
      revokeBoard: async (boardId) => {
        revoked.push(boardId);
        return closed;
      },
      kickMember: async (boardId, userId, suspended) => {
        kicked.push(suspended ? { boardId, userId, suspended } : { boardId, userId });
        return closed;
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterEach(async () => {
    await server.close();
  });

  function post(path: string, secret: string | null = TEST_INTERNAL_SECRET): Promise<Response> {
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: secret === null ? {} : { [INTERNAL_SECRET_HEADER]: secret },
    });
  }

  test("deployment probe requires existing internal secret", async () => {
    expect((await fetch(`${base}/deployment`)).status).toBe(401);
    expect((await fetch(`${base}/deployment`, { headers: { [INTERNAL_SECRET_HEADER]: "wrong" } })).status).toBe(401);
  });
  test("deployment checks revision, live DB, and accepting state on every request", async () => {
    const probe = () => fetch(`${base}/deployment`, { headers: { [INTERNAL_SECRET_HEADER]: TEST_INTERNAL_SECRET } });
    const response = await probe();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ status: "ready", sha });
    for (const value of [undefined, "", "abc", "g".repeat(40), "a".repeat(40) + "\n"]) {
      sha = value;
      expect((await probe()).status).toBe(503);
    }
    sha = "a".repeat(40);
    sha = "b".repeat(40);
    expect((await probe()).status).toBe(503);
    sha = "a".repeat(40);
    built = undefined;
    expect((await probe()).status).toBe(503);
    built = "a".repeat(40);
    dbFails = true;
    expect((await probe()).status).toBe(503);
    dbFails = false;
    ready = false;
    expect((await probe()).status).toBe(503);
  });
  test("unversioned manual build is ready only without any revision and with a live DB", async () => {
    const probe = () => fetch(`${base}/deployment`, { headers: { [INTERNAL_SECRET_HEADER]: TEST_INTERNAL_SECRET } });
    sha = undefined;
    built = undefined;
    const response = await probe();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "unversioned" });
    sha = "a".repeat(40);
    expect((await probe()).status).toBe(503);
    sha = undefined;
    dbFails = true;
    expect((await probe()).status).toBe(503);
    dbFails = false;
    ready = false;
    expect((await probe()).status).toBe(503);
  });

  test("standby reports its revision with 503 before leadership", async () => {
    const probe = () => fetch(`${base}/deployment`, { headers: { [INTERNAL_SECRET_HEADER]: TEST_INTERNAL_SECRET } });
    standby = true;
    dbFails = true;
    const response = await probe();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "standby", sha });
    standby = false;
    dbFails = false;

    sha = undefined;
    built = undefined;
    standby = true;
    const unversioned = await probe();
    expect(unversioned.status).toBe(503);
    expect(await unversioned.json()).toEqual({ status: "standby", sha: null });

    sha = "a".repeat(40);
    built = sha;
    standby = false;
    expect((await probe()).status).toBe(200);
  });

  test("POST /internal/close/{boardId} revokes the board", async () => {
    closed = 3;
    const response = await post(`/internal/close/${BOARD}`);
    expect(response.status).toBe(204);
    expect(response.headers.get("x-closed-connections")).toBe("3");
    expect(revoked).toEqual([BOARD]);
  });

  test("POST /internal/close/{boardId}?userId= kicks one member", async () => {
    const response = await post(`/internal/close/${BOARD}?userId=${USER}`);
    expect(response.status).toBe(204);
    expect(kicked).toEqual([{ boardId: BOARD, userId: USER }]);
  });

  test("reason=suspended reaches the kick", async () => {
    expect((await post(`/internal/close/${BOARD}?userId=${USER}&reason=suspended`)).status).toBe(204);
    expect(kicked).toEqual([{ boardId: BOARD, userId: USER, suspended: true }]);
  });

  test("GET /errors needs the secret and never carries error messages or board ids", async () => {
    expect((await fetch(`${base}/errors`)).status).toBe(401);
    recordConsole("WARN", ["snapshot store failed for board b-secret:", new TypeError("minji@example.com wrote hello")], 7);
    const response = await fetch(`${base}/errors`, { headers: { [INTERNAL_SECRET_HEADER]: TEST_INTERNAL_SECRET } });
    expect(response.status).toBe(200);
    const [latest] = (await response.json()) as unknown[];
    expect(latest).toEqual({ at: 7, level: "WARN", source: "sync", what: "snapshot store failed for board … · TypeError" });
  });

  test("rejects a request without the internal secret", async () => {
    expect((await post(`/internal/close/${BOARD}`, null)).status).toBe(401);
    expect((await post(`/internal/close/${BOARD}`, "wrong-secret")).status).toBe(401);
    expect(revoked).toEqual([]);
  });

  test("rejects malformed board and user ids", async () => {
    for (const bad of ["..%2Fx", "a%20b", "x".repeat(65)]) {
      expect((await post(`/internal/close/${bad}`)).status).toBe(400);
    }
    expect((await post(`/internal/close/${BOARD}?userId=not-a-uuid`)).status).toBe(400);
    expect(revoked).toEqual([]);
    expect(kicked).toEqual([]);
  });

  test("secret comparison is constant-time and length-safe", () => {
    expect(secretMatches("shared-secret", "shared-secret")).toBe(true);
    expect(secretMatches("shared-secret", "shared-secre")).toBe(false);
    expect(secretMatches("shared-secret", "shared-secret-longer")).toBe(false);
    expect(secretMatches("shared-secret", undefined)).toBe(false);
  });

  test("non-POST methods and unknown paths are 404", async () => {
    expect((await fetch(`${base}/internal/close/${BOARD}`)).status).toBe(404);
    expect((await post(`/health`)).status).toBe(404);
  });
});
