/**
 * remote-mcp n1 — 로그인한 사용자의 보드는 모두 서버에 저장된다 (T1·T2, D1·D2).
 *
 * Dexie·zustand는 실제 인스턴스를 쓰고 Ktor 계약(share·usage)만 주입 대체한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { AuthRequestError, useAuth } from "@/state/auth";
import { configureAuth, resetAuthDeps } from "@/state/auth/store";
import type { AuthSession, BoardSummary } from "@/state/auth/types";
import { getDB, resetDB, type Board } from "@/state/db/schema";
import type { FolderApi } from "@/state/share";
import {
  canCreateBoard,
  clearServerDeletes,
  configureMembership,
  markServerDeletes,
  registerBoards,
  registerLocalBoards,
  resetMembershipDeps,
  syncMyBoards,
  unshareRemovedBoards,
} from "@/state/membership";
import { configureShare, useShare, type BoardMember } from "@/state/share";
import type { ShareApi } from "@/state/share";
import { resetShareStore } from "@/state/share/store";
import { useStorage } from "@/state/storage";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { BOARD_UNDO_MS, useWorkspace } from "@/state/workspace";
import { destroyBoardDocs } from "@/state/ydoc/activeDoc";

const NOW = 1_700_000_000_000;

const LOCAL_ONLY_BOARDS = "보드는 100개까지 저장할 수 있어요. 서버에 올리지 못한 보드는 이 기기에만 있어요.";
/** 서버 계정 id 는 UUID 다 — 기본 캔버스 서버 id 가 여기서 나온다. */
const ME = "5f9e0de3-54d7-4386-b8cc-ea70035bf029";
const OWNER: BoardMember = { id: ME, name: "동환", avatar: null, role: "owner" };
const EDITOR: BoardMember = { id: "u2", name: "지수", avatar: null, role: "editor" };

function makeToken(exp: number): string {
  const enc = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${enc({ alg: "HS256" })}.${enc({ exp })}.sig`;
}

const session: AuthSession = {
  accessToken: makeToken(NOW / 1000 + 600),
  refreshToken: makeToken(NOW / 1000 + 600),
  user: { id: ME, name: "동환", avatar: null },
};

function summary(id: string): BoardSummary {
  return { id, name: `보드 ${id}`, role: "owner", ownerName: "동환" };
}

function fakeApi(overrides: Partial<ShareApi> = {}): ShareApi {
  return {
    share: vi.fn(async (id: string) => summary(id)),
    boardToken: vi.fn(async () => ({ boardToken: "bt", expiresInSeconds: 3600 })),
    unshare: vi.fn(async () => undefined),
    reissueInvite: vi.fn(async () => "tok"),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(async () => []),
    myBoards: vi.fn(async () => [] as BoardSummary[]),
    usage: vi.fn(async () => ({ boards: 3, maxBoards: 100, fileBytes: 0, maxFileBytes: 1024 ** 3 })),
    ...overrides,
  };
}

function makeBoard(id: string, over: Partial<Board> = {}): Board {
  return {
    id,
    name: `보드 ${id}`,
    isSystem: false,
    createdAt: NOW,
    updatedAt: NOW,
    lastOpenedAt: NOW,
    ...over,
  };
}

let notified: string[];
let uploadDoc: Mock<(boardId: string, accessToken: string) => Promise<void>>;
let originalStorage: PropertyDescriptor | undefined;

/** 공유 폴더 "shared" 하나를 서버가 알려 준다 — 그 안 캔버스는 동기화가 올린다. */
const folderApi: FolderApi = {
  myFolders: async () => [{ id: "shared", name: "공유", role: "owner", ownerName: "동환", parentId: null }],
  shareFolder: async (id, name) => ({ id, name, role: "owner", ownerName: "동환", parentId: null }),
  unshareFolder: async () => undefined,
  reissueFolderInvite: async () => "ftok",
};

async function seedSharedFolder(): Promise<void> {
  const now = Date.now();
  await getDB().folders.put({
    id: "shared",
    name: "공유",
    parentFolderId: null,
    share: { role: "owner", ownerName: "동환", userId: ME, top: true },
    createdAt: now,
    updatedAt: now,
  });
}

function install(api: ShareApi) {
  configureShare({ api, onBoardShared: vi.fn() });
  configureMembership({
    api,
    folderApi,
    uploadDoc,
    // 실제 받기는 boardTrash.server.test.ts가 본다.
    rescueDoc: async () => undefined,
    notify: (m) => notified.push(m),
  });
}

beforeEach(async () => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    value: {
      persist: vi.fn(async () => true),
      persisted: vi.fn(async () => false),
      estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
      getDirectory: vi.fn(async () => ({ removeEntry: vi.fn(async () => {}) })),
    },
    configurable: true,
    writable: true,
  });
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  resetShareStore();
  resetMembershipDeps();
  configureAuth({ now: () => NOW });
  notified = [];
  uploadDoc = vi.fn(async () => {});
  install(fakeApi());
  useAuth.setState({ session, user: session.user, status: "authenticated", hydrated: true, hydrating: false });
  await useStorage.getState().init();
});

afterEach(async () => {
  useAuth.setState({ session: null, user: null, status: "anonymous" });
  await destroyBoardDocs();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  resetShareStore();
  resetMembershipDeps();
  resetAuthDeps();
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

describe("T2 · 저장 상한에 닿으면 새 보드 만들기가 막힌다", () => {
  it("보드 수가 상한이면 막고 안내 문구를 띄운다", async () => {
    install(fakeApi({ usage: vi.fn(async () => ({ boards: 100, maxBoards: 100, fileBytes: 0, maxFileBytes: 1024 ** 3 })) }));
    expect(await canCreateBoard()).toBe(false);
    expect(notified).toEqual(["보드를 100개까지 저장할 수 있어요. 쓰지 않는 보드를 지우면 새로 만들 수 있어요."]);
  });

  it("첨부 합계가 상한이면 막고 용량 문구를 띄운다", async () => {
    install(fakeApi({ usage: vi.fn(async () => ({ boards: 5, maxBoards: 100, fileBytes: 1024 ** 3, maxFileBytes: 1024 ** 3 })) }));
    expect(await canCreateBoard()).toBe(false);
    expect(notified).toEqual(["저장 용량 1GB을 다 썼어요. 첨부가 큰 보드를 지우면 새로 만들 수 있어요."]);
  });

  it("상한 아래면 통과하고 안내가 없다", async () => {
    expect(await canCreateBoard()).toBe(true);
    expect(notified).toEqual([]);
  });

  it("로그인하지 않았거나 서버에 닿지 못하면 막지 않는다", async () => {
    const usage = vi.fn(async () => {
      throw new TypeError("network");
    });
    install(fakeApi({ usage }));
    expect(await canCreateBoard()).toBe(true);

    useAuth.setState({ session: null, user: null, status: "anonymous" });
    usage.mockClear();
    expect(await canCreateBoard()).toBe(true);
    expect(usage).not.toHaveBeenCalled();
  });
});

describe("T1 · 보드를 서버에 저장한다 (초대 링크 없이)", () => {
  it("서버에 올리고 내용도 한 번 올린다. 초대 링크는 만들지 않는다", async () => {
    const api = fakeApi();
    install(api);
    await getDB().boards.put(makeBoard("b1"));

    const result = await registerBoards(["b1"]);

    expect(result.registered).toEqual(["b1"]);
    expect(api.reissueInvite).not.toHaveBeenCalled();
    expect(useShare.getState().byBoard.b1).toMatchObject({ status: "shared", role: "owner", inviteToken: null });
    expect(uploadDoc).toHaveBeenCalledWith("b1", session.accessToken);
  });

  it("상한(413)에 닿으면 거기서 멈추고 이 기기에만 있다고 안내한다. 이미 올라간 보드는 그대로다", async () => {
    const share = vi
      .fn<ShareApi["share"]>()
      .mockResolvedValueOnce(summary("b1"))
      .mockRejectedValueOnce(new AuthRequestError("보드는 100개까지 저장할 수 있어요", 413, "quota_exceeded"));
    install(fakeApi({ share }));
    for (const id of ["b1", "b2", "b3"]) await getDB().boards.put(makeBoard(id));

    const result = await registerBoards(["b1", "b2", "b3"]);

    expect(result.registered).toEqual(["b1"]);
    expect(result.blocked).toBe("보드는 100개까지 저장할 수 있어요");
    expect(share).toHaveBeenCalledTimes(2); // b3은 시도하지 않는다
    expect(notified).toEqual([LOCAL_ONLY_BOARDS]);
    expect(useShare.getState().byBoard.b1?.status).toBe("shared");
    expect(useShare.getState().byBoard.b2?.status).not.toBe("shared");
  });

  it("오프라인이면 그 보드를 실패로 적고 안내는 띄우지 않는다", async () => {
    install(fakeApi({ share: vi.fn(async () => { throw new TypeError("network"); }) }));
    await getDB().boards.put(makeBoard("b1"));
    const result = await registerBoards(["b1"]);
    expect(result).toMatchObject({ registered: [], failed: ["b1"], blocked: null });
    expect(notified).toEqual([]);
  });

  it("moss/160: 고르기 없이 이 기기의 캔버스를 모두 올린다 — 기본 캔버스도, 원격 사본은 빼고", async () => {
    const share = vi.fn<ShareApi["share"]>(async (id) => summary(id));
    install(fakeApi({ share }));
    await getDB().boards.bulkPut([
      makeBoard(SYSTEM_BOARD_ID, { isSystem: true, name: "" }),
      makeBoard("old", { createdAt: NOW - 10_000 }),
      makeBoard("fresh", { createdAt: NOW }),
      makeBoard("remote", { remote: true }),
    ]);

    await registerLocalBoards();

    const ids = share.mock.calls.map((c) => c[0]).sort();
    expect(ids).toEqual([SYSTEM_BOARD_ID, "fresh", "old"].sort());
    // 기본 캔버스의 서버 이름은 화면 이름(계정 이름)이다.
    expect(share.mock.calls.find((c) => c[0] === SYSTEM_BOARD_ID)?.[1]).toBe("동환");
    for (const id of ids) expect(useShare.getState().byBoard[id]).toMatchObject({ status: "shared", role: "owner" });
  });
});

describe("moss/160 · 로그인한 기기끼리 개인 캔버스가 같아진다", () => {
  it("syncMyBoards 한 번으로 local 캔버스가 모두 서버 행을 얻고 shared 가 된다", async () => {
    const share = vi.fn<ShareApi["share"]>(async (id) => summary(id));
    install(fakeApi({ share }));
    await getDB().boards.bulkPut([makeBoard("a"), makeBoard("b"), makeBoard("c")]);

    await syncMyBoards();

    for (const id of [SYSTEM_BOARD_ID, "a", "b", "c"]) {
      expect(useShare.getState().byBoard[id]?.status).toBe("shared");
    }
    expect(share).toHaveBeenCalledTimes(4);
  });

  it("다른 기기가 이미 올린 캔버스는 원격 사본으로 받고, 기본 캔버스는 이 기기의 기본 캔버스에 붙어 내용을 한 번 올린다", async () => {
    const share = vi.fn<ShareApi["share"]>(async (id) => summary(id));
    // 서버 목록 — api 가 계정 기본 캔버스 id 를 이미 SYSTEM_BOARD_ID 로 돌려준다(accountHome.ts).
    const myBoards = vi.fn(async () => [summary(SYSTEM_BOARD_ID), summary("fromA")]);
    install(fakeApi({ share, myBoards }));

    await syncMyBoards();

    const fromA = await getDB().boards.get("fromA");
    expect(fromA).toMatchObject({ remote: true, name: "보드 fromA" });
    // 기본 캔버스는 원격 사본을 따로 만들지 않는다 — 이 기기의 기본 캔버스가 곧 계정 기본 캔버스다.
    expect((await getDB().boards.get(SYSTEM_BOARD_ID))?.remote).not.toBe(true);
    expect(useShare.getState().byBoard[SYSTEM_BOARD_ID]?.status).toBe("shared");
    // 서버에 이미 있으니 다시 등록하지 않지만, 이 기기의 내용은 한 번 올려 합친다.
    expect(share.mock.calls.map((c) => c[0])).not.toContain(SYSTEM_BOARD_ID);
    expect(uploadDoc).toHaveBeenCalledWith(SYSTEM_BOARD_ID, session.accessToken);

    uploadDoc.mockClear();
    await syncMyBoards();
    expect(uploadDoc).not.toHaveBeenCalledWith(SYSTEM_BOARD_ID, expect.anything()); // 세션마다 한 번
  });

  it("다른 계정의 데이터가 남은 기기는 올리지 않는다", async () => {
    const share = vi.fn<ShareApi["share"]>(async (id) => summary(id));
    install(fakeApi({ share }));
    await useStorage.getState().updateSettings({ ownerUserId: "someone-else" });
    await getDB().boards.put(makeBoard("a"));

    await registerLocalBoards();
    await syncMyBoards();

    expect(share).not.toHaveBeenCalled();
    expect(uploadDoc).not.toHaveBeenCalled();
  });

  it("다른 계정의 데이터가 남은 기기는 서버에 계정 기본 캔버스가 있어도 이 기기의 기본 캔버스를 붙이지 않는다", async () => {
    const share = vi.fn<ShareApi["share"]>(async (id) => summary(id));
    const myBoards = vi.fn(async () => [summary(SYSTEM_BOARD_ID), summary("fromA")]);
    install(fakeApi({ share, myBoards }));
    await useStorage.getState().updateSettings({ ownerUserId: "someone-else" });
    await getDB().boards.put(makeBoard(SYSTEM_BOARD_ID, { isSystem: true, name: "" }));

    await syncMyBoards();
    await syncMyBoards();

    // shared 가 아니면 CollabSession 이 붙지 않는다 — 남의 기본 캔버스가 이 계정 문서에 섞이지 않는다.
    expect(useShare.getState().byBoard[SYSTEM_BOARD_ID]?.status).not.toBe("shared");
    expect(share).not.toHaveBeenCalled();
    expect(uploadDoc).not.toHaveBeenCalledWith(SYSTEM_BOARD_ID, expect.anything());
    // 다른 캔버스는 이 계정의 것이라 원격 사본으로 받는다(올리지는 않는다).
    expect((await getDB().boards.get("fromA"))?.remote).toBe(true);
  });

  it("로그인하지 않았으면 네트워크를 부르지 않는다 (AC-1)", async () => {
    const api = fakeApi();
    install(api);
    useAuth.setState({ session: null, user: null, status: "anonymous" });
    await getDB().boards.put(makeBoard("a"));

    await registerLocalBoards();
    await syncMyBoards();

    for (const fn of Object.values(api)) expect(fn).not.toHaveBeenCalled();
    expect(uploadDoc).not.toHaveBeenCalled();
  });

  it("로그아웃해도 로컬 사본은 그대로다", async () => {
    await getDB().boards.bulkPut([makeBoard(SYSTEM_BOARD_ID, { isSystem: true, name: "" }), makeBoard("a"), makeBoard("b")]);
    await syncMyBoards();
    await useAuth.getState().logout();
    const ids = (await getDB().boards.toArray()).map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining([SYSTEM_BOARD_ID, "a", "b"]));
  });
});

describe("지운 최상위 보드는 서버에서도 지운다", () => {
  it("소유자 기기의 최상위 보드만 서버 사본을 지운다", async () => {
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    install(fakeApi({ unshare }));
    useShare.getState().restoreShared("mine", "owner");
    useShare.getState().restoreShared("theirs", "editor");
    useShare.getState().setLocal("localOnly");

    await unshareRemovedBoards([
      makeBoard("mine"),
      makeBoard("theirs"),
      makeBoard("localOnly"),
    ]);

    expect(unshare.mock.calls.map((c) => c[0])).toEqual(["mine"]);
  });

  it("다른 멤버가 있는 최상위 보드는 소유자가 지워도 서버 사본을 두고 공유를 풀지 않는다", async () => {
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    const members = vi.fn<ShareApi["members"]>(async (id) =>
      id === "together" ? [OWNER, EDITOR] : [OWNER],
    );
    install(fakeApi({ unshare, members }));
    useShare.getState().restoreShared("together", "owner");
    useShare.getState().restoreShared("alone", "owner");

    await unshareRemovedBoards([makeBoard("together"), makeBoard("alone")]);

    expect(unshare.mock.calls.map((c) => c[0])).toEqual(["alone"]);
    expect(useShare.getState().byBoard.together?.status).toBe("shared");
  });

  it("멤버를 확인하지 못하면(오프라인) 최상위 보드의 서버 사본을 지우지 않는다", async () => {
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    install(fakeApi({ unshare, members: vi.fn(async () => { throw new TypeError("network"); }) }));
    useShare.getState().restoreShared("mine", "owner");

    await unshareRemovedBoards([makeBoard("mine")]);

    expect(unshare).not.toHaveBeenCalled();
  });
});

describe("저장 상한(413)은 조용히 묻히지 않는다", () => {
  // moss/160: 기본 캔버스도 올라간다 — 여기서는 이미 서버에 있다고 두고 다른 캔버스만 본다.
  beforeEach(() => useShare.getState().restoreShared(SYSTEM_BOARD_ID, "owner"));

  it("413 too_large(크기 초과)는 저장 상한 안내 대신 크기 안내를 한 번 띄우고, 같은 세션에서 다시 올리지 않는다", async () => {
    const share = vi.fn<ShareApi["share"]>(async () => {
      throw new AuthRequestError("보드 용량(500MB)을 넘었어요", 413, "too_large");
    });
    install(fakeApi({ share, myBoards: vi.fn(async () => [summary(SYSTEM_BOARD_ID)]) }));
    await seedSharedFolder();
    await getDB().boards.bulkPut([makeBoard("box1", { folderId: "shared" })]);

    await syncMyBoards();
    await syncMyBoards(); // 다음 동기화

    expect(share).toHaveBeenCalledTimes(1);
    expect(notified).toEqual(["보드 용량(500MB)을 넘었어요. 서버에 올리지 못한 보드는 이 기기에만 있어요."]);
    expect(useShare.getState().byBoard.box1?.status).not.toBe("shared");
    expect(await getDB().boards.get("box1")).toBeDefined();
  });

  it("최상위 보드 등록이 too_large면 한 번 안내하고 다음 registerLocalBoards는 다시 올리지 않는다", async () => {
    const share = vi.fn<ShareApi["share"]>(async () => {
      throw new AuthRequestError("", 413, "too_large");
    });
    install(fakeApi({ share }));
    await getDB().boards.put(makeBoard("big", { createdAt: NOW }));

    await registerLocalBoards();
    await registerLocalBoards();

    expect(share).toHaveBeenCalledTimes(1);
    expect(notified).toEqual(["보드가 너무 커요. 서버에 올리지 못한 보드는 이 기기에만 있어요."]);
  });

  it("/me/usage가 실패해 로컬로 만든 보드가 413을 받으면 안내하고 이 기기에만 둔다. 다시 시도해도 안내는 한 번", async () => {
    const share = vi.fn<ShareApi["share"]>(async () => {
      throw new AuthRequestError("보드는 100개까지 저장할 수 있어요", 413, "quota_exceeded");
    });
    install(fakeApi({ share, usage: vi.fn(async () => { throw new TypeError("network"); }) }));

    const id = await useWorkspace.getState().createBoard("새 보드");

    await vi.waitFor(() => expect(notified).toEqual([LOCAL_ONLY_BOARDS]));
    expect(await getDB().boards.get(id)).toBeDefined();
    expect(useShare.getState().byBoard[id]?.status).not.toBe("shared");

    await registerLocalBoards(); // 다음 동기화가 다시 시도한다
    expect(share).toHaveBeenCalledTimes(2);
    expect(notified).toHaveLength(1);
  });

  it("공유 폴더 안 캔버스가 413을 받으면 안내하고 그 캔버스는 이 기기에만 둔다", async () => {
    const share = vi.fn<ShareApi["share"]>(async () => {
      throw new AuthRequestError("보드는 100개까지 저장할 수 있어요", 413, "quota_exceeded");
    });
    install(fakeApi({ share, myBoards: vi.fn(async () => [summary(SYSTEM_BOARD_ID)]) }));
    await seedSharedFolder();
    await getDB().boards.bulkPut([
      makeBoard("box1", { folderId: "shared" }),
      makeBoard("box2", { folderId: "shared" }),
    ]);

    await syncMyBoards();

    expect(share).toHaveBeenCalledTimes(1); // 상한에 닿으면 나머지는 시도하지 않는다
    expect(notified).toEqual([LOCAL_ONLY_BOARDS]);
    expect(useShare.getState().byBoard.box1?.status).not.toBe("shared");
    expect(await getDB().boards.get("box1")).toBeDefined();
  });
});

describe("새 보드 만들기 배선 (workspace)", () => {
  it("상한에 닿았으면 보드를 만들지 않고 안내만 띄운다. 기존 보드는 그대로다", async () => {
    install(fakeApi({ usage: vi.fn(async () => ({ boards: 100, maxBoards: 100, fileBytes: 0, maxFileBytes: 1024 ** 3 })) }));
    await getDB().boards.put(makeBoard("existing"));
    const before = (await getDB().boards.toArray()).length;

    await useWorkspace.getState().createBoard("새 보드");

    expect((await getDB().boards.toArray()).length).toBe(before);
    expect(notified).toHaveLength(1);
    expect(await getDB().boards.get("existing")).toBeDefined();
  });

  it("상한 아래면 만들고 서버에 저장한다", async () => {
    const share = vi.fn<ShareApi["share"]>(async (id) => summary(id));
    install(fakeApi({ share }));
    const id = await useWorkspace.getState().createBoard("새 보드");

    await vi.waitFor(() => expect(share).toHaveBeenCalledWith(id, "새 보드", session.accessToken));
    expect(notified).toEqual([]);
  });
});

describe("D9 — 다른 멤버가 있는 최상위 보드를 소유자가 지운다", () => {
  let onServer: Set<string>;
  let unshare: Mock<ShareApi["unshare"]>;
  let confirmMemberDelete: Mock<(others: number | null) => Promise<boolean>>;

  function setup(answer: boolean) {
    onServer = new Set(["together"]);
    unshare = vi.fn<ShareApi["unshare"]>(async (id) => {
      onServer.delete(id);
    });
    install(
      fakeApi({
        unshare,
        members: vi.fn(async () => [OWNER, EDITOR]),
        myBoards: vi.fn(async () => [...onServer].map(summary)),
      }),
    );
    confirmMemberDelete = vi.fn(async () => answer);
    configureMembership({ confirmMemberDelete });
    useShare.getState().restoreShared("together", "owner");
  }

  afterEach(() => {
    // 남은 undo 타이머가 다음 테스트의 가짜 API를 부르지 않게 한다.
    useWorkspace.setState({ pendingBoardUndo: null, pendingFolderUndo: null });
  });

  it("finder-folders N1: 폴더를 지운 뒤 실행 취소 기간에는 syncMyBoards가 안의 서버 사본을 지우지 않고, 되돌리면 그대로다", async () => {
    setup(true);
    const folderId = await useWorkspace.getState().createFolder("공유 폴더");
    await getDB().boards.put(makeBoard("together", { folderId }));
    await useWorkspace.getState().removeFolderWithUndo(folderId);
    expect(await getDB().boards.get("together")).toBeUndefined();

    await syncMyBoards();
    expect(unshare).not.toHaveBeenCalled();

    await useWorkspace.getState().undoFolderRemove();
    expect(await storedMarks()).toEqual([]);
    await syncMyBoards();
    expect(unshare).not.toHaveBeenCalled();
    expect((await getDB().boards.get("together"))?.folderId).toBe(folderId);
  });

  it("확인하면 실행 취소 기간 뒤 서버 사본을 지우고, 다음 syncMyBoards가 되살리지 않는다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    const timers = vi.spyOn(globalThis, "setTimeout");

    await useWorkspace.getState().removeBoardWithUndo("together");
    const expire = timers.mock.calls.find((c) => c[1] === BOARD_UNDO_MS)?.[0] as () => void;
    timers.mockRestore();

    expect(confirmMemberDelete).toHaveBeenCalledWith(1);
    expect(unshare).not.toHaveBeenCalled(); // 실행 취소 기간에는 서버를 건드리지 않는다
    expire();
    await vi.waitFor(() => expect(unshare).toHaveBeenCalledWith("together", session.accessToken));

    await syncMyBoards();
    expect(await getDB().boards.get("together")).toBeUndefined();
  });

  it("확인을 거절하면 보드를 지우지 않는다", async () => {
    setup(false);
    await getDB().boards.put(makeBoard("together"));

    await useWorkspace.getState().removeBoardWithUndo("together");

    expect(confirmMemberDelete).toHaveBeenCalledWith(1);
    expect(await getDB().boards.get("together")).toBeDefined();
    expect(useWorkspace.getState().pendingBoardUndo).toBeNull();
    expect(unshare).not.toHaveBeenCalled();
  });

  // finder-folders N9: 옛 「홈의 보드 카드(파일함) 지우기」 자리. 캔버스를 품은 폴더를 지울 때 묻는다.
  it("공유 캔버스를 품은 폴더를 지울 때도 묻고, 거절하면 폴더와 캔버스가 남는다", async () => {
    setup(false);
    const folderId = await useWorkspace.getState().createFolder("함께");
    await getDB().boards.put(makeBoard("together", { folderId }));

    await useWorkspace.getState().removeFolderWithUndo(folderId);

    expect(confirmMemberDelete).toHaveBeenCalledWith(1);
    expect(await getDB().folders.get(folderId)).toBeDefined();
    expect(await getDB().boards.get("together")).toBeDefined();
    expect(useWorkspace.getState().pendingFolderUndo).toBeNull();
  });

  it("공유 캔버스를 품은 폴더 지우기를 확인하면 폴더와 캔버스를 지운다", async () => {
    setup(true);
    const folderId = await useWorkspace.getState().createFolder("함께");
    await getDB().boards.put(makeBoard("together", { folderId }));

    await useWorkspace.getState().removeFolderWithUndo(folderId);

    expect(confirmMemberDelete).toHaveBeenCalledWith(1);
    expect(await getDB().folders.get(folderId)).toBeUndefined();
    expect(await getDB().boards.get("together")).toBeUndefined();
  });

  it("혼자 쓰는 보드는 묻지 않는다", async () => {
    setup(true);
    install(fakeApi({ members: vi.fn(async () => [OWNER]) }));
    configureMembership({ confirmMemberDelete });
    await getDB().boards.put(makeBoard("together"));

    await useWorkspace.getState().removeBoardWithUndo("together");

    expect(confirmMemberDelete).not.toHaveBeenCalled();
    expect(await getDB().boards.get("together")).toBeUndefined();
  });

  /** "이 기기에서 이 계정(me)이 지운 보드" 표시 — Dexie에서 다시 읽는다. */
  async function storedMarks(userId = ME): Promise<string[]> {
    const marks = await getDB().serverDeletes.where("userId").equals(userId).toArray();
    return marks.map((m) => m.boardId).sort();
  }

  it("만료 때 서버 지우기가 실패(오프라인)해도 syncMyBoards는 되살리지 않고 다시 지운 뒤 표시를 뺀다", async () => {
    setup(true);
    let offline = true;
    unshare.mockImplementation(async (id) => {
      if (offline) throw new TypeError("network");
      onServer.delete(id);
    });
    await getDB().boards.put(makeBoard("together"));
    const timers = vi.spyOn(globalThis, "setTimeout");
    await useWorkspace.getState().removeBoardWithUndo("together");
    const expire = timers.mock.calls.find((c) => c[1] === BOARD_UNDO_MS)?.[0] as () => void;
    timers.mockRestore();
    expire();
    await vi.waitFor(() => expect(unshare).toHaveBeenCalledTimes(1));
    expect(await storedMarks()).toEqual(["together"]);

    await syncMyBoards(); // 아직 오프라인 — 서버 목록은 받았지만 지우기가 또 실패한다
    expect(unshare).toHaveBeenCalledTimes(2);
    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual(["together"]);

    offline = false;
    await syncMyBoards();
    expect(unshare).toHaveBeenCalledTimes(3);
    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual([]);
  });

  it("실행 취소 기간 안에 새로고침해도 syncMyBoards는 되살리지 않고 서버 사본을 지운다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");

    // 새로고침: 메모리의 undo 상태와 타이머가 사라지고 설정은 저장소에서 다시 읽는다.
    useWorkspace.setState({ pendingBoardUndo: null });
    expect(await storedMarks()).toEqual(["together"]);
    expect(unshare).not.toHaveBeenCalled();

    await syncMyBoards();

    expect(unshare).toHaveBeenCalledWith("together", session.accessToken);
    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual([]);
  });

  it("실행 취소 기간에는 syncMyBoards가 서버 사본을 지우지도 되살리지도 않는다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");

    await syncMyBoards();

    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual(["together"]);
  });

  it("실행 취소하면 표시를 지우고, 그 뒤 syncMyBoards는 서버 사본을 지우지 않는다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    expect(await storedMarks()).toEqual(["together"]);

    await useWorkspace.getState().undoBoardRemove();

    expect(await storedMarks()).toEqual([]);
    await syncMyBoards();
    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().boards.get("together")).toBeDefined();
  });

  it("혼자 쓰는 보드를 지우고 5초 안에 새로고침해도 syncMyBoards는 되살리지 않고 서버 사본을 지운다", async () => {
    setup(true);
    install(
      fakeApi({
        unshare,
        members: vi.fn(async () => [OWNER]),
        myBoards: vi.fn(async () => [...onServer].map(summary)),
      }),
    );
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    expect(confirmMemberDelete).not.toHaveBeenCalled();

    useWorkspace.setState({ pendingBoardUndo: null }); // 새로고침 — undo 상태와 타이머가 사라진다
    expect(await storedMarks()).toEqual(["together"]);
    await syncMyBoards();

    expect(unshare).toHaveBeenCalledWith("together", session.accessToken);
    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual([]);
  });

  it("표시가 남은 채 다른 계정이 로그인하면 그 계정의 보드는 평소처럼 받고 서버 사본을 지우지 않는다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    useWorkspace.setState({ pendingBoardUndo: null });
    unshare.mockImplementation(async () => {
      throw new TypeError("network");
    });
    await syncMyBoards(); // me: 지우기 실패 — 표시가 남는다
    expect(await storedMarks()).toEqual(["together"]);

    const other: AuthSession = { ...session, user: { id: "u2", name: "지수", avatar: null } };
    useAuth.setState({ session: other, user: other.user });
    install(
      fakeApi({
        unshare,
        myBoards: vi.fn(async () => [{ ...summary("together"), role: "editor" as const }]),
      }),
    );
    unshare.mockClear();
    await syncMyBoards();

    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().boards.get("together")).toMatchObject({ remote: true });
    expect(await storedMarks()).toEqual(["together"]); // me의 표시는 그대로다
    expect(await storedMarks("u2")).toEqual([]);
  });

  it("표시와 정리가 동시에 돌아도 서로의 결과를 지우지 않는다", async () => {
    setup(true);
    await markServerDeletes([makeBoard("old")], false);

    await Promise.all([
      markServerDeletes([makeBoard("a")], false),
      clearServerDeletes(["old"]),
      markServerDeletes([makeBoard("b")], false),
    ]);

    expect(await storedMarks()).toEqual(["a", "b"]);
  });

  it("보드를 지우는 도중(실행 취소 상태를 세우기 전) sync가 끼어도 서버 사본을 지우거나 되살리지 않는다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    const original = useStorage.getState().removeBoard;
    useStorage.setState({
      removeBoard: async (id) => {
        await original(id);
        await syncMyBoards();
      },
    });
    try {
      await useWorkspace.getState().removeBoardWithUndo("together");
    } finally {
      useStorage.setState({ removeBoard: original });
    }

    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().boards.get("together")).toBeUndefined();
    await useWorkspace.getState().undoBoardRemove();
    expect(await getDB().boards.get("together")).toBeDefined();
    expect(await storedMarks()).toEqual([]);
    expect(onServer.has("together")).toBe(true);
  });

  it("보드를 지우는 도중 실행 취소를 누르면 받지 않고, 지우기가 끝난 뒤 실행 취소로 되돌린다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    const original = useStorage.getState().removeBoard;
    useStorage.setState({
      removeBoard: async (id) => {
        const removing = original(id);
        await useWorkspace.getState().undoBoardRemove(); // removeBoard가 await 중일 때 누른다
        await removing;
      },
    });
    try {
      await useWorkspace.getState().removeBoardWithUndo("together");
    } finally {
      useStorage.setState({ removeBoard: original });
    }

    expect(useWorkspace.getState().pendingBoardUndo?.ready).toBe(true);
    await syncMyBoards();
    expect(unshare).not.toHaveBeenCalled();
    await useWorkspace.getState().undoBoardRemove();
    expect(await getDB().boards.get("together")).toBeDefined();
    expect(await storedMarks()).toEqual([]);
    await syncMyBoards();
    expect(unshare).not.toHaveBeenCalled();
    expect(onServer.has("together")).toBe(true);
  });

  it("실행 취소하는 도중 sync가 끼어도 서버 사본을 지우지 않고 보드와 메모가 돌아온다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));
    await useStorage.getState().saveNote({ id: "n1", boardId: "together", content: "글" });
    await useWorkspace.getState().removeBoardWithUndo("together");
    const original = useStorage.getState().restoreRemovedBoards;
    useStorage.setState({
      restoreRemovedBoards: async (...args) => {
        await syncMyBoards();
        return original(...args);
      },
    });
    try {
      await useWorkspace.getState().undoBoardRemove();
    } finally {
      useStorage.setState({ restoreRemovedBoards: original });
    }
    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().boards.get("together")).toBeDefined();
    expect((await getDB().notes.get("n1"))?.boardId).toBe("together");
    expect(await getDB().trash.count()).toBe(0);
    expect(useWorkspace.getState().pendingBoardUndo).toBeNull();
    expect(await storedMarks()).toEqual([]);
  });

  it("폴더를 지우는 도중 sync가 끼어도 서버 사본을 지우거나 되살리지 않는다", async () => {
    setup(true);
    onServer = new Set(["inside"]);
    install(fakeApi({ unshare, myBoards: vi.fn(async () => [...onServer].map(summary)) }));
    useShare.getState().restoreShared("inside", "owner");
    const folderId = await useWorkspace.getState().createFolder("폴더");
    await getDB().boards.put(makeBoard("inside", { folderId }));
    useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
    const original = useStorage.getState().removeFolderCascade;
    useStorage.setState({
      removeFolderCascade: async (id) => {
        const snap = await original(id);
        await syncMyBoards();
        return snap;
      },
    });
    try {
      await useWorkspace.getState().removeFolderWithUndo(folderId);
      expect(useWorkspace.getState().pendingFolderUndo).not.toBeNull();
    } finally {
      useStorage.setState({ removeFolderCascade: original });
    }

    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().boards.get("inside")).toBeUndefined();
    await useWorkspace.getState().undoFolderRemove();
    expect(await getDB().boards.get("inside")).toBeDefined();
    expect(await storedMarks()).toEqual([]);
  });

  it("확인하면 그 자리에서 확인 당시 멤버를 표시에 남긴다", async () => {
    setup(true);
    await getDB().boards.put(makeBoard("together"));

    await useWorkspace.getState().removeBoardWithUndo("together");

    const mark = await getDB().serverDeletes.get([ME, "together"]);
    expect(mark?.approvedMemberIds).toEqual(["u2"]);
  });

  it("확인 뒤 멤버가 늘었으면 서버 사본을 지우지 않고 표시를 빼 보통 보드로 되돌린다", async () => {
    setup(true);
    const members = vi.fn<ShareApi["members"]>(async () => [OWNER, EDITOR]);
    install(
      fakeApi({ unshare, members, myBoards: vi.fn(async () => [...onServer].map(summary)) }),
    );
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    expect(confirmMemberDelete).toHaveBeenCalledWith(1);

    // 실행 취소 기간 동안 새 멤버가 들어왔다.
    members.mockImplementation(async () => [
      OWNER,
      EDITOR,
      { id: "u3", name: "민호", avatar: null, role: "editor" },
    ]);
    useWorkspace.setState({ pendingBoardUndo: null }); // 새로고침
    await syncMyBoards();

    expect(unshare).not.toHaveBeenCalled();
    expect(await storedMarks()).toEqual([]);
    expect(await getDB().boards.get("together")).toMatchObject({ remote: true });
  });

  it("오래된 서버 목록 뒤 지우기가 404면 표시를 빼고 보드는 되살리지 않는다", async () => {
    setup(true);
    // 서버는 이미 지웠지만 myBoards는 지우기 전 목록을 돌려준다.
    install(
      fakeApi({
        unshare: vi.fn(async () => {
          throw new AuthRequestError("없는 보드예요", 404);
        }),
        members: vi.fn(async () => [OWNER]),
        myBoards: vi.fn(async () => [summary("together")]),
      }),
    );
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    useWorkspace.setState({ pendingBoardUndo: null }); // 새로고침

    await syncMyBoards();

    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual([]);
    expect(useShare.getState().byBoard.together).toBeUndefined();
  });

  it("403(소유자가 아님)이면 표시를 빼고 보통 보드로 되돌린다", async () => {
    setup(true);
    install(
      fakeApi({
        unshare: vi.fn(async () => {
          throw new AuthRequestError("권한이 없어요", 403);
        }),
        members: vi.fn(async () => [OWNER]),
        myBoards: vi.fn(async () => [summary("together")]),
      }),
    );
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    useWorkspace.setState({ pendingBoardUndo: null });

    await syncMyBoards();

    expect(await storedMarks()).toEqual([]);
    expect(await getDB().boards.get("together")).toMatchObject({ remote: true });
  });

  it("만료 정리와 syncMyBoards가 동시에 지워도 늦은 쪽의 404가 보드를 되살리지 않는다", async () => {
    setup(true);
    // 두 경로가 시작할 때의 서버 목록은 지우기 전 것이다. 그 뒤로는 서버를 따라잡는다.
    const myBoards = vi.fn<ShareApi["myBoards"]>(async () => [...onServer].map(summary));
    myBoards.mockResolvedValueOnce([summary("together")]);
    // 먼저 지운 쪽의 응답은 시험이 풀 때까지 붙잡는다 — 그 사이 다른 경로가 404를 받는다.
    // 타이머 순서에 기대면 부하에서 한 경로가 끝난 뒤에야 다른 경로가 표시를 읽어 경합이 안 생긴다.
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((r) => (releaseFirst = r));
    unshare.mockImplementation(async (id) => {
      if (!onServer.has(id)) throw new AuthRequestError("없는 보드예요", 404);
      onServer.delete(id); // 서버는 바로 지우고 응답은 늦게 온다
      await firstResponse;
    });
    install(fakeApi({ unshare, members: vi.fn(async () => [OWNER]), myBoards }));
    await getDB().boards.put(makeBoard("together"));
    await useWorkspace.getState().removeBoardWithUndo("together");
    const board = useWorkspace.getState().pendingBoardUndo!.board;
    useWorkspace.setState({ pendingBoardUndo: null }); // 실행 취소 기간이 끝났다

    const both = Promise.all([unshareRemovedBoards([board]), syncMyBoards()]);
    // 두 경로가 모두 서버에 지우기를 보낸 뒤에야 먼저 보낸 쪽의 응답을 돌려준다.
    await vi.waitFor(() => expect(unshare).toHaveBeenCalledTimes(2));
    releaseFirst();
    await both;

    expect(unshare).toHaveBeenCalledTimes(2);
    expect(await getDB().boards.get("together")).toBeUndefined();
    expect(await storedMarks()).toEqual([]);

    await syncMyBoards(); // 서버 목록이 따라잡은 뒤에도 그대로다
    expect(await getDB().boards.get("together")).toBeUndefined();
  });
});

