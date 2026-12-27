import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isBoardId, isUuid } from "./auth.ts";
import { listRecentErrors } from "./recentErrors.ts";

export const INTERNAL_SECRET_HEADER = "x-moss-internal";

/** Constant-time secret comparison; length mismatch short-circuits safely. */
export function secretMatches(expected: string, provided: string | undefined): boolean {
  if (provided === undefined) return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  if (expectedBytes.length !== providedBytes.length) return false;
  return timingSafeEqual(expectedBytes, providedBytes);
}

export interface InternalServerDeps {
  port: number;
  deployment?: {
    sha(): string | undefined;
    buildSha(): string | undefined;
    ready(): boolean;
    /** True while waiting for the sync leader lock. */
    standby?(): boolean;
    checkDatabase(): Promise<void>;
  };
  /** Bind address; defaults to loopback so the control surface is not public. */
  host?: string;
  /** Shared secret n4 must present in `X-Moss-Internal`. */
  secret: string;
  revokeBoard: (boardId: string) => Promise<number>;
  kickMember: (boardId: string, userId: string, suspended?: boolean) => Promise<number>;
}

export interface InternalServer {
  port: number;
  close(): Promise<void>;
}

const CLOSE_PATH = /^\/internal\/close\/([^/]+)$/;

/**
 * Internal control endpoint Ktor calls on revoke/kick:
 *   POST /internal/close/{boardId}            -> revoke the share (delete snapshot + drop all)
 *   POST /internal/close/{boardId}?userId={u} -> drop one member's connections
 *     (&reason=suspended closes with 4401 so the client keeps its local copy)
 *   GET /errors                               -> recent warnings and errors for the operator admin
 *
 * Bound to loopback by default and gated by the shared `X-Moss-Internal`
 * secret, so holding the port on a shared network is not enough to kick
 * connections. Best-effort by design: Ktor ignores failures.
 */
export async function startInternalServer(deps: InternalServerDeps): Promise<InternalServer> {
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  async function handle(
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", "http://internal");
    const deploymentProbe = request.method === "GET" && url.pathname === "/deployment";
    const errorsProbe = request.method === "GET" && url.pathname === "/errors";
    if (request.method !== "POST" && !deploymentProbe && !errorsProbe) {
      response.writeHead(404);
      response.end();
      return;
    }
    const providedSecret = request.headers[INTERNAL_SECRET_HEADER];
    if (
      !secretMatches(
        deps.secret,
        Array.isArray(providedSecret) ? providedSecret[0] : providedSecret,
      )
    ) {
      response.writeHead(401);
      response.end();
      return;
    }
    if (errorsProbe) {
      response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "application/json" });
      response.end(JSON.stringify(listRecentErrors()));
      return;
    }
    if (deploymentProbe) {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "application/json");
      const sha = deps.deployment?.sha() || undefined;
      const built = deps.deployment?.buildSha() || undefined;
      // Manual/local builds without any revision are explicitly unversioned, never a release identity.
      const unversioned = sha === undefined && built === undefined;
      const identityValid = unversioned || (typeof sha === "string" && sha.length === 40 &&
        /^[0-9a-fA-F]{40}$/.test(sha) && sha === built);
      if (identityValid && deps.deployment?.standby?.() === true && server.listening) {
        response.writeHead(503);
        response.end(JSON.stringify({ status: "standby", sha: sha ?? null }));
        return;
      }
      let ready = identityValid && deps.deployment?.ready() === true && server.listening;
      if (ready) {
        try {
          await deps.deployment!.checkDatabase();
          ready = deps.deployment!.ready() && server.listening;
        } catch {
          ready = false;
        }
      }
      response.writeHead(ready ? 200 : 503);
      response.end(JSON.stringify(!ready ? { status: "unavailable" } : unversioned ? { status: "unversioned" } : { status: "ready", sha }));
      return;
    }
    const match = CLOSE_PATH.exec(url.pathname);
    if (match === null) {
      response.writeHead(404);
      response.end();
      return;
    }
    const boardId = decodeURIComponent(match[1] as string);
    if (!isBoardId(boardId)) {
      response.writeHead(400, { "content-type": "text/plain" });
      response.end("boardId is not a valid board id");
      return;
    }
    const userId = url.searchParams.get("userId") ?? undefined;
    if (userId !== undefined && !isUuid(userId)) {
      response.writeHead(400, { "content-type": "text/plain" });
      response.end("userId must be a uuid");
      return;
    }
    try {
      const closed =
        userId === undefined
          ? await deps.revokeBoard(boardId)
          : await deps.kickMember(boardId, userId, url.searchParams.get("reason") === "suspended");
      response.writeHead(204, { "x-closed-connections": String(closed) });
      response.end();
    } catch (error) {
      response.writeHead(500, { "content-type": "text/plain" });
      response.end(error instanceof Error ? error.message : String(error));
    }
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(deps.port, deps.host ?? "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
