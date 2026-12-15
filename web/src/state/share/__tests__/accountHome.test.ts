/**
 * moss/160 — 계정 기본 캔버스. 기기 안에서는 고정 id, 서버와 만나는 자리에서만 계정마다 정해진 id.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useAuth } from "@/state/auth";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { accountHomeBoardId, fromServerBoardId, toServerBoardId } from "../accountHome";
import { realShareApi } from "../api";
import { realFilesApi } from "../files";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ME = "6f1c2c1e-1d2b-4c1a-9a7e-0e0e0e0e0e01";
const OTHER = "6f1c2c1e-1d2b-4c1a-9a7e-0e0e0e0e0e02";

function signIn(id: string | null): void {
  useAuth.setState({
    user: id ? { id, name: "동환", avatar: null } : null,
    status: id ? "authenticated" : "anonymous",
  });
}

describe("accountHomeBoardId", () => {
  test("같은 계정이면 어느 기기에서나 같은 UUID, 계정이 다르면 다르다", () => {
    const a = accountHomeBoardId(ME);
    expect(a).toMatch(UUID_RE);
    // server AccountHomeTest 와 같은 값이다 — 서버가 거꾸로 풀어 자리의 주인을 안다.
    expect(accountHomeBoardId("5f9e0de3-54d7-4386-b8cc-ea70035bf029")).toBe("32f17e90-3cb8-4ee3-98ad-89136c2e9e5d");
    expect(accountHomeBoardId(ME)).toBe(a);
    expect(accountHomeBoardId(OTHER)).not.toBe(a);
    expect(a).not.toBe(SYSTEM_BOARD_ID);
  });

  test("계정 id 가 UUID 가 아니면 서버 id 를 정하지 않고 기본 캔버스를 바꾸지 않는다", () => {
    expect(accountHomeBoardId("me")).toBeNull();
    expect(toServerBoardId(SYSTEM_BOARD_ID, "me")).toBe(SYSTEM_BOARD_ID);
  });

  test("기본 캔버스만 바꾸고, 로그인 전에는 그대로 둔다", () => {
    expect(toServerBoardId(SYSTEM_BOARD_ID, ME)).toBe(accountHomeBoardId(ME));
    expect(toServerBoardId("b1", ME)).toBe("b1");
    expect(toServerBoardId(SYSTEM_BOARD_ID, null)).toBe(SYSTEM_BOARD_ID);
    expect(fromServerBoardId(accountHomeBoardId(ME)!, ME)).toBe(SYSTEM_BOARD_ID);
    // 남의 계정 기본 캔버스는 내 기본 캔버스가 아니다.
    expect(fromServerBoardId(accountHomeBoardId(OTHER)!, ME)).toBe(accountHomeBoardId(OTHER));
  });
});

describe("서버 경계에서 기본 캔버스 id 를 바꾼다", () => {
  let urls: string[];
  beforeEach(() => {
    urls = [];
    signIn(ME);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    signIn(null);
  });

  function stub(body: unknown): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  }

  test("share·token 은 계정 기본 캔버스 경로로 가고, 응답 id 는 고정 id 로 돌아온다", async () => {
    const home = accountHomeBoardId(ME);
    stub({ id: home, name: "동환", role: "owner", ownerName: "동환" });
    const res = await realShareApi.share(SYSTEM_BOARD_ID, "동환", "access");
    expect(urls[0]).toBe(`http://localhost:8080/boards/${home}/share`);
    expect(res.id).toBe(SYSTEM_BOARD_ID);

    stub({ boardToken: "bt", expiresInSeconds: 60 });
    await realShareApi.boardToken(SYSTEM_BOARD_ID, "access");
    expect(urls[1]).toBe(`http://localhost:8080/boards/${home}/token`);
  });

  test("/me/boards 의 계정 기본 캔버스는 고정 id 로 보인다. 다른 캔버스는 그대로다", async () => {
    stub([
      { id: accountHomeBoardId(ME), name: "동환", role: "owner", ownerName: "동환" },
      { id: "b1", name: "기획", role: "owner", ownerName: "동환" },
    ]);
    const boards = await realShareApi.myBoards("access");
    expect(boards.map((b) => b.id)).toEqual([SYSTEM_BOARD_ID, "b1"]);
  });

  test("첨부도 계정 기본 캔버스 경로로 올린다", async () => {
    stub({ id: "f1", name: "a.png", size: 1, contentType: "image/png" });
    await realFilesApi.upload(SYSTEM_BOARD_ID, new Blob(["x"]), "a.png", "access");
    expect(urls[0]).toBe(`http://localhost:8080/boards/${accountHomeBoardId(ME)}/files`);
  });
});
