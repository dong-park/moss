/**
 * FEAT-collab-auth n9 — 공유 해제·내보내기·다른 기기 (AC-13·AC-14·AC-17).
 *
 * 실경로: y-indexeddb는 실제 IndexeddbPersistence로 쓰고(shim 없이) 삭제 뒤
 * 다시 열어 0건을 확인한다. Dexie도 실제 인스턴스를 쓴다. Ktor만 주입 대체.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth } from "@/state/auth";
import { configureAuth, resetAuthDeps } from "@/state/auth/store";
import type { AuthSession, BoardSummary, FolderSummary } from "@/state/auth/types";
import { getDB, resetDB, type Board, type Folder, type FolderShare, type Note } from "@/state/db/schema";
import {
  configureMembership,
  type MembershipDeps,
  handleBoardRevoked,
  openSharedBoard,
  purgeLocalBoardCopy,
  resetMembershipDeps,
  folderInviteToken,
  shareFolder,
  syncMovedBoard,
  syncMovedFolder,
  syncMyBoards,
  unshareRemovedBoards,
} from "@/state/membership";
import { receivedTopOf } from "@/state/folders";
import { childrenOf } from "@/components/finder/finderModel";
import { useShare } from "@/state/share";
import type { BoardMember, FolderApi, ShareApi } from "@/state/share";
import { resetShareStore, restoreSharedFromDevice } from "@/state/share/store";
import { useStorage } from "@/state/storage";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { destroyBoardDocs, getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { putNote, readNotes } from "@/state/ydoc/model";

const NOW = 1_700_000_000_000;

function makeToken(exp: number): string {
  const enc = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${enc({ alg: "HS256" })}.${enc({ exp })}.sig`;
}

const session: AuthSession = {
  accessToken: makeToken(NOW / 1000 + 600),
  refreshToken: makeToken(NOW / 1000 + 600),
  user: { id: "me", name: "동환", avatar: null },
};

function summary(id: string, role: "owner" | "editor"): BoardSummary {
  return { id, name: `보드 ${id}`, role, ownerName: "동환" };
}

function fakeShareApi(overrides: Partial<ShareApi> = {}): ShareApi {
  return {
    share: vi.fn(async () => summary("s1", "owner")),
    boardToken: vi.fn(async () => ({ boardToken: "bt", expiresInSeconds: 3600 })),
    unshare: vi.fn(async () => undefined),
    reissueInvite: vi.fn(async () => "tok"),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(async () => [] as BoardMember[]),
    myBoards: vi.fn(async () => [] as BoardSummary[]),
    usage: vi.fn(async () => ({ boards: 0, maxBoards: 100, fileBytes: 0, maxFileBytes: 1024 ** 3 })),
    ...overrides,
  };
}

function fakeFolderApi(overrides: Partial<FolderApi> = {}): FolderApi {
  return {
    myFolders: vi.fn(async () => [] as FolderSummary[]),
    shareFolder: vi.fn(async (id: string, name: string) => ({
      id,
      name,
      role: "owner" as const,
      ownerName: "동환",
      parentId: null,
    })),
    unshareFolder: vi.fn(async () => undefined),
    reissueFolderInvite: vi.fn(async () => "ftok"),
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

function makeNote(id: string, boardId: string): Note {
  return {
    id,
    boardId,
    kind: "text",
    x: 0,
    y: 0,
    width: 240,
    rotation: 0,
    content: "",
    aiOptOut: false,
    createdAt: NOW,
    updatedAt: NOW,
    lastVisitedAt: NOW,
  };
}

let originalStorage: PropertyDescriptor | undefined;
let notified: string[];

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
  localStorage.clear();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  resetShareStore();
  resetMembershipDeps();
  configureAuth({ now: () => NOW });
  notified = [];
  configureMembership({
    api: fakeShareApi(),
    folderApi: fakeFolderApi(),
    deleteDoc: async (boardId) => {
      // 실제 y-indexeddb 삭제 경로를 탄다 — 인덱스드DB 행이 0건인지 본다.
      const { deleteBoardDoc } = await import("@/state/ydoc/activeDoc");
      await deleteBoardDoc(boardId);
    },
    uploadDoc: vi.fn(async () => {}),
    // 실제 받기는 boardTrash.server.test.ts가 본다.
    rescueDoc: vi.fn(async () => {}),
    notify: (message) => notified.push(message),
  });
  useAuth.setState({
    session,
    user: session.user,
    status: "authenticated",
    hydrated: true,
    hydrating: false,
  });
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

async function seedYdocNote(boardId: string, note: Note): Promise<void> {
  const handle = getOrOpenBoardDoc(boardId);
  await handle.whenLoaded;
  putNote(handle.doc, note);
  // y-indexeddb가 업데이트를 저장하도록 한 틱 기다린다.
  await new Promise((r) => setTimeout(r, 0));
}

describe("AC-13 · 해제 신호 뒤 편집자 기기 사본 0건", () => {
  it("y-indexeddb 문서와 Dexie 파생 행을 지우고 한 번 알린다", async () => {
    const boardId = "r1";
    const note = makeNote("n1", boardId);
    await seedYdocNote(boardId, note);

    const db = getDB();
    await useStorage.getState().init();
    await db.boards.put(makeBoard(boardId, { remote: true }));
    await db.notes.put(note);
    await db.embeddings.put({ noteId: "n1", contentHash: "h", vector: new Float32Array(2), updatedAt: NOW });
    await db.connections.put({
      id: "c1",
      sourceNoteId: "n1",
      targetNoteId: "n2",
      source: "manual",
      status: "active",
      createdAt: NOW,
    });
    useShare.getState().restoreShared(boardId, "editor");

    await handleBoardRevoked(boardId);

    // y-indexeddb가 비었다 — 다시 열어도 메모가 없다.
    const reopened = getOrOpenBoardDoc(boardId);
    await reopened.whenLoaded;
    expect(readNotes(reopened.doc)).toHaveLength(0);

    // Dexie 파생 행 0건.
    expect(await db.notes.where("boardId").equals(boardId).count()).toBe(0);
    expect(await db.connections.count()).toBe(0);
    expect(await db.embeddings.count()).toBe(0);
    expect(await db.boards.get(boardId)).toBeUndefined();
    expect(useWorkspace.getState().boards.some((b) => b.id === boardId)).toBe(false);

    expect(notified).toEqual(["공유가 끝난 보드예요"]);
    expect(useShare.getState().byBoard[boardId]).toBeUndefined();

    // 두 번째 신호는 다시 알리지 않는다 (AC-13 "한 번").
    await handleBoardRevoked(boardId);
    expect(notified).toHaveLength(1);
  });

  it("보고 있던 보드가 해제되면 시스템 보드로 돌아간다", async () => {
    const boardId = "r2";
    await useStorage.getState().init();
    const db = getDB();
    await db.boards.put(makeBoard(boardId, { remote: true }));
    useShare.getState().restoreShared(boardId, "editor");
    await useWorkspace.getState().setCurrentBoard(boardId);
    expect(useWorkspace.getState().currentBoardId).toBe(boardId);

    await handleBoardRevoked(boardId);

    expect(useWorkspace.getState().currentBoardId).toBe(SYSTEM_BOARD_ID);
  });
});

describe("AC-13 · 소유자 기기에는 보드가 남는다 (prove 3회차 실패)", () => {
  it("소유자가 해제 신호를 받으면 사본을 지우지 않고 혼자 쓰는 보드로 돌아간다", async () => {
    const boardId = "o1";
    const note = makeNote("n1", boardId);
    await seedYdocNote(boardId, note);
    await useStorage.getState().init();
    const db = getDB();
    await db.boards.put(makeBoard(boardId));
    useShare.getState().restoreShared(boardId, "owner");
    await useWorkspace.getState().setCurrentBoard(boardId);

    await handleBoardRevoked(boardId);

    const reopened = getOrOpenBoardDoc(boardId);
    await reopened.whenLoaded;
    expect(readNotes(reopened.doc)).toHaveLength(1);
    expect(await db.boards.get(boardId)).toBeDefined();
    expect(useWorkspace.getState().currentBoardId).toBe(boardId);
    expect(useShare.getState().byBoard[boardId]).toBeUndefined();
    expect(notified).toHaveLength(0);
  });
});

describe("AC-14 · 오프라인 편집자를 내보낸 뒤", () => {
  it("서버 목록에서 사라진 원격 보드는 사본이 지워진다", async () => {
    const boardId = "r3";
    await useStorage.getState().init();
    const db = getDB();
    await db.boards.put(makeBoard(boardId, { remote: true }));
    await db.notes.put(makeNote("n3", boardId));
    useShare.getState().restoreShared(boardId, "editor");
    configureMembership({ api: fakeShareApi({ myBoards: vi.fn(async () => []) }) });

    await syncMyBoards();

    expect(await db.notes.where("boardId").equals(boardId).count()).toBe(0);
    expect(await db.boards.get(boardId)).toBeUndefined();
    expect(useShare.getState().byBoard[boardId]).toBeUndefined();
  });
});

describe("G1 · 계정을 바꾼 기기에서 남의 원격 사본을 지우지 않는다", () => {
  const KEY = "moss:sharedBoards";

  afterEach(() => localStorage.removeItem(KEY));

  async function seedRemoteBoard(boardId: string) {
    await useStorage.getState().init();
    const db = getDB();
    await db.boards.put(makeBoard(boardId, { remote: true }));
    await db.notes.put(makeNote(`n-${boardId}`, boardId));
    return db;
  }

  it("A가 남긴 공유 기록은 B의 서버 목록에 없어도 A의 원격 사본(오프라인 편집 포함)을 남긴다", async () => {
    const db = await seedRemoteBoard("r1");
    // A 의 기기 기록. 지금 로그인한 계정은 "me"(B)다. 새로고침한 상태를 만든다.
    localStorage.setItem(KEY, JSON.stringify({ userId: "A", boards: { r1: "editor" } }));
    restoreSharedFromDevice();
    const deleteDoc = vi.fn(async () => {});
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => []) }),
      deleteDoc,
    });

    await syncMyBoards();

    expect(deleteDoc).not.toHaveBeenCalled();
    expect(await db.boards.get("r1")).toBeDefined();
    expect(await db.notes.where("boardId").equals("r1").count()).toBe(1);
    expect(useShare.getState().byBoard.r1).toBeUndefined();
  });

  it("같은 계정의 기록이면 서버 목록에서 사라진 원격 사본을 지운다 (F2 유지)", async () => {
    const db = await seedRemoteBoard("r1");
    localStorage.setItem(KEY, JSON.stringify({ userId: "me", boards: { r1: "editor" } }));
    restoreSharedFromDevice();
    configureMembership({ api: fakeShareApi({ myBoards: vi.fn(async () => []) }) });

    await syncMyBoards();

    expect(await db.boards.get("r1")).toBeUndefined();
    expect(await db.notes.where("boardId").equals("r1").count()).toBe(0);
  });

  it("확인되지 않은 항목은 서버 목록에 없어도 정리하지 않는다", async () => {
    const db = await seedRemoteBoard("r1");
    useShare.setState({
      byBoard: {
        r1: { status: "shared", inviteToken: null, role: "editor", unconfirmed: true },
      },
    });
    const deleteDoc = vi.fn(async () => {});
    configureMembership({ api: fakeShareApi({ myBoards: vi.fn(async () => []) }), deleteDoc });

    await syncMyBoards();

    expect(deleteDoc).not.toHaveBeenCalled();
    expect(await db.boards.get("r1")).toBeDefined();
  });
});

describe("AC-17 · 다른 기기에서 내 공유 보드 열기", () => {
  it("공유 2개는 목록에 추가되고 혼자 쓰는 3개는 그대로다", async () => {
    await useStorage.getState().init();
    const db = getDB();
    await db.boards.bulkPut([makeBoard("l1"), makeBoard("l2"), makeBoard("l3")]);
    useShare.getState().setLocal("l1");
    configureMembership({
      api: fakeShareApi({
        myBoards: vi.fn(async () => [summary("s1", "owner"), summary("s2", "editor")]),
      }),
    });

    await syncMyBoards();

    const boards = useWorkspace.getState().boards;
    expect(boards.map((b) => b.id).sort()).toEqual(["l1", "l2", "l3", "s1", "s2"]);
    expect(boards.filter((b) => b.remote).map((b) => b.id).sort()).toEqual(["s1", "s2"]);
    // 혼자 쓰는 보드는 remote 표시가 붙지 않는다.
    expect(boards.find((b) => b.id === "l1")?.remote).toBeUndefined();

    expect(useShare.getState().byBoard.s1).toMatchObject({ status: "shared", role: "owner" });
    expect(useShare.getState().byBoard.s2).toMatchObject({ status: "shared", role: "editor" });
    expect(useShare.getState().byBoard.l1.status).toBe("local");
  });

  it("이미 이 기기에 있는 공유 보드는 다시 만들지 않는다", async () => {
    await useStorage.getState().init();
    const db = getDB();
    const existing = makeBoard("s1", { remote: true, lastOpenedAt: NOW - 5000 });
    await db.boards.put(existing);
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => [summary("s1", "owner")]) }),
    });

    await syncMyBoards();

    const row = await db.boards.get("s1");
    expect(row?.lastOpenedAt).toBe(NOW - 5000); // 덮어쓰지 않았다.
    expect(useShare.getState().byBoard.s1).toMatchObject({ status: "shared", role: "owner" });
  });

  it("로그인 안 한 기기는 네트워크를 부르지 않는다 (AC-1)", async () => {
    useAuth.setState({ session: null, user: null, status: "anonymous" });
    const api = fakeShareApi();
    configureMembership({ api });

    await syncMyBoards();

    expect(api.myBoards).not.toHaveBeenCalled();
  });
});

describe("n5 · openSharedBoard — 로컬에 없는 공유 보드 주소로 열기 (AC-9·AC-10)", () => {
  it("멤버면 원격 사본 행을 만들고 보드 요약을 돌려준다", async () => {
    await useStorage.getState().init();
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => [summary("s1", "editor")]) }),
    });

    const result = await openSharedBoard("s1");

    expect(result).toMatchObject({ id: "s1", name: "보드 s1", role: "editor" });
    const row = await getDB().boards.get("s1");
    expect(row).toMatchObject({ id: "s1", remote: true });
    expect(useShare.getState().byBoard.s1).toMatchObject({ status: "shared", role: "editor" });
    expect(useWorkspace.getState().boards.some((b) => b.id === "s1")).toBe(true);
  });

  it("목록에 없으면 null을 돌려주고 행을 만들지 않는다 (AC-10)", async () => {
    await useStorage.getState().init();
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => [summary("s2", "editor")]) }),
    });

    expect(await openSharedBoard("nope")).toBeNull();
    expect(await getDB().boards.get("nope")).toBeUndefined();
  });

  it("이미 로컬에 있으면 lastOpenedAt을 덮어쓰지 않는다", async () => {
    await useStorage.getState().init();
    const db = getDB();
    await db.boards.put(makeBoard("s3", { remote: true, lastOpenedAt: NOW - 5000 }));
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => [summary("s3", "owner")]) }),
    });

    await openSharedBoard("s3");

    expect((await db.boards.get("s3"))?.lastOpenedAt).toBe(NOW - 5000);
    expect(useShare.getState().byBoard.s3).toMatchObject({ status: "shared", role: "owner" });
  });

  it("세션이 없으면 SessionExpiredError를 던진다", async () => {
    await useStorage.getState().init();
    useAuth.setState({ session: null, user: null, status: "anonymous" });
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => [summary("s4", "editor")]) }),
    });

    await expect(openSharedBoard("s4")).rejects.toThrow();
  });
});

// finder-folders N9: 따로 공유받은 캔버스는 기본 캔버스 위 함 카드 대신 Finder 「공유받은 폴더」 칸에 보인다.
describe("AC-17 · 받은 공유 보드는 root 원격 사본이 되고 기본 캔버스에 카드를 만들지 않는다", () => {
  async function systemBoardNotes(): Promise<number> {
    const dexie = await getDB()
      .notes.filter((n) => n.boardId === null || n.boardId === SYSTEM_BOARD_ID)
      .count();
    const handle = getOrOpenBoardDoc(SYSTEM_BOARD_ID);
    await handle.whenLoaded;
    return dexie + readNotes(handle.doc).length;
  }

  it("공유 보드 3개를 두 번 받아도 원격 사본 3개, 기본 캔버스 카드 0개, 사본을 지우면 목록에서 빠진다", async () => {
    await useStorage.getState().init();
    configureMembership({
      api: fakeShareApi({
        myBoards: vi.fn(async () => [
          summary("p1", "editor"),
          summary("p2", "editor"),
          summary("p3", "editor"),
        ]),
      }),
    });

    await syncMyBoards();
    await syncMyBoards();

    const remote = (await getDB().boards.toArray()).filter((b) => b.remote);
    expect(remote.map((b) => b.id).sort()).toEqual(["p1", "p2", "p3"]);
    expect(remote.every((b) => (b.folderId ?? null) === null)).toBe(true);
    expect(remote.every((b) => !("parentBoardId" in b))).toBe(true);
    expect(await systemBoardNotes()).toBe(0);

    await purgeLocalBoardCopy("p1");
    expect(await getDB().boards.get("p1")).toBeUndefined();
    expect(await systemBoardNotes()).toBe(0);
  });
});

describe("지운 공유 보드 서버 정리", () => {
  it("되살릴 수 없게 지워진 보드 가운데 내가 소유자로 공유한 것만 서버에서 지운다", async () => {
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    configureMembership({ api: fakeShareApi({ unshare }) });
    const share = useShare.getState();
    share.restoreShared("mine", "owner");
    share.restoreShared("theirs", "editor");
    useShare.getState().setLocal("solo");

    await unshareRemovedBoards([makeBoard("mine"), makeBoard("theirs"), makeBoard("solo")]);

    // 편집자로 받은 보드와 공유하지 않은 보드는 부르지 않는다.
    expect(unshare.mock.calls.map((c) => c[0])).toEqual(["mine"]);
  });
});


describe("finder-folders N5 · 공유받은 폴더를 받아 온다", () => {
  function folderSummary(
    id: string,
    parentId: string | null,
    role: "owner" | "editor" = "editor",
  ): FolderSummary {
    return { id, name: `폴더 ${id}`, role, ownerName: "민지", parentId };
  }

  it("공유받은 폴더·안 폴더·캔버스가 로컬 목록에 원격 사본으로 생긴다", async () => {
    await useStorage.getState().init();
    configureMembership({
      api: fakeShareApi({
        myBoards: vi.fn(async () => [
          { ...summary("wedding", "editor"), folderId: "fW" },
          { ...summary("invite", "editor"), folderId: "fSub" },
        ]),
      }),
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => [folderSummary("fW", null), folderSummary("fSub", "fW")]),
      }),
    });

    await syncMyBoards();

    const folders = await getDB().folders.toArray();
    const top = folders.find((f) => f.id === "fW");
    const sub = folders.find((f) => f.id === "fSub");
    expect(top).toMatchObject({
      name: "폴더 fW",
      parentFolderId: null,
      remote: true,
      share: { role: "editor", ownerName: "민지", userId: "me", top: true },
    });
    expect(sub).toMatchObject({ parentFolderId: "fW", remote: true, share: { top: false } });
    const boards = await getDB().boards.toArray();
    expect(boards.find((b) => b.id === "wedding")).toMatchObject({ remote: true, folderId: "fW" });
    expect(boards.find((b) => b.id === "invite")).toMatchObject({ remote: true, folderId: "fSub" });
    expect(useShare.getState().byBoard.invite.status).toBe("shared");
    // 공유 폴더 안 캔버스는 시스템 보드 입구 카드를 만들지 않는다 — Finder 가 자리다.
    const cards = await getDB()
      .notes.where("boardId")
      .equals(SYSTEM_BOARD_ID)
      .filter((n) => n.kind === "board")
      .toArray();
    expect(cards).toHaveLength(0);
    // Finder 가 바로 그리게 workspace 목록도 채운다.
    expect(useWorkspace.getState().folders.map((f) => f.id).sort()).toEqual(["fSub", "fW"]);
  });

  it("N11 · 옛 원격 사본에서 마이그레이션이 만든 폴더도 편집자로 받았으면 원격 사본이 되고 서버 이름을 쓴다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    // Dexie 마이그레이션이 공유받은 옛 보드(파일함을 품은 원격 사본)를 감싸 만든 폴더 — remote 표시가 없다.
    await getDB().folders.put({ id: "fW", name: "", parentFolderId: null, createdAt: now, updatedAt: now });
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => [{ ...summary("wedding", "editor"), folderId: "fW" }]) }),
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => [folderSummary("fW", null)]) }),
    });

    await syncMyBoards();

    const top = await getDB().folders.get("fW");
    expect(top).toMatchObject({ name: "폴더 fW", remote: true, share: { role: "editor", top: true } });
    // Finder 는 remote 꼭대기만 「공유받은 폴더」로 보고 내 root 트리에서 뺀다.
    expect(receivedTopOf(await getDB().folders.toArray(), "fW")?.id).toBe("fW");
  });

  it("N11 · 공유 폴더 안에 내가 만든 폴더는 편집자로 내려와도 내 원본으로 남고, 공유가 끝나도 지워지지 않는다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    // A 가 공유한 fW 안에 B(나)가 만든 폴더 mineSub — 서버는 B 의 역할을 편집자로 준다.
    await getDB().folders.put({ id: "mineSub", name: "내 하위", parentFolderId: "fW", createdAt: now, updatedAt: now });
    let folders = [folderSummary("fW", null), folderSummary("mineSub", "fW")];
    configureMembership({
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => folders) }),
    });

    await syncMyBoards();

    const sub = await getDB().folders.get("mineSub");
    expect(sub?.remote).toBeUndefined();
    expect(sub?.name).toBe("내 하위");
    expect(sub?.share).toMatchObject({ role: "editor", top: false });

    // 공유가 끝났다 — 원격 사본 fW 는 지워지지만 내 원본 폴더는 남는다.
    folders = [];
    await syncMyBoards();
    expect(await getDB().folders.get("fW")).toBeUndefined();
    expect(await getDB().folders.get("mineSub")).toMatchObject({ name: "내 하위" });
  });

  it("moss/140 · 공유가 끝나면 내 하위 폴더와 그 안 캔버스는 root 로 올라와 Finder root 에 보인다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    await getDB().folders.put({ id: "mineSub", name: "내 하위", parentFolderId: "fW", createdAt: now, updatedAt: now });
    await getDB().folders.put({ id: "mineDeep", name: "더 아래", parentFolderId: "mineSub", createdAt: now, updatedAt: now });
    await useStorage.getState().saveBoard({
      id: "mineCanvas", name: "내 보드", isSystem: false, folderId: "fW", createdAt: now, lastOpenedAt: now,
    } as never);
    let folders = [folderSummary("fW", null), folderSummary("mineSub", "fW")];
    configureMembership({ folderApi: fakeFolderApi({ myFolders: vi.fn(async () => folders) }) });
    await syncMyBoards();
    expect((await getDB().folders.get("mineSub"))?.parentFolderId).toBe("fW");

    folders = [];
    await syncMyBoards();

    expect(await getDB().folders.get("fW")).toBeUndefined();
    // 부모가 사라진 내 폴더는 root 로 — 그 아래 폴더는 부모(mineSub)가 살아 있어 그대로다.
    expect(await getDB().folders.get("mineSub")).toMatchObject({ name: "내 하위", parentFolderId: null });
    expect((await getDB().folders.get("mineDeep"))?.parentFolderId).toBe("mineSub");
    expect((await getDB().boards.get("mineCanvas"))?.folderId).toBeNull();
    // 화면에 쓰는 스토어도 같은 자리이고, Finder root 에 보인다.
    const data = { folders: useWorkspace.getState().folders, boards: useWorkspace.getState().boards } as never;
    const root = childrenOf(data, null);
    expect(root.folders.map((f) => f.id)).toContain("mineSub");
    expect(root.boards.map((b) => b.id)).toContain("mineCanvas");
  });

  it("moss/140 · 앱을 열 때도 부모가 사라진 내 폴더를 root 로 올린다 — 원격 사본은 건드리지 않는다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    await getDB().folders.put({ id: "lost", name: "길 잃은", parentFolderId: "gone", createdAt: now, updatedAt: now });
    await getDB().folders.put({ id: "rSub", name: "받은 하위", parentFolderId: "goneR", remote: true, createdAt: now, updatedAt: now });

    await useWorkspace.getState().loadFromStorage();

    expect((await getDB().folders.get("lost"))?.parentFolderId).toBeNull();
    expect((await getDB().folders.get("rSub"))?.parentFolderId).toBe("goneR");
    expect(useWorkspace.getState().folders.find((f) => f.id === "lost")?.parentFolderId).toBeNull();
  });

  it("내가 소유자인 공유 폴더는 원격 사본이 되지 않고 내 이름을 지킨다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    await getDB().folders.put({ id: "fMine", name: "웨딩", parentFolderId: null, createdAt: now, updatedAt: now });
    configureMembership({
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => [folderSummary("fMine", null, "owner")]) }),
    });

    await syncMyBoards();

    const mine = await getDB().folders.get("fMine");
    expect(mine?.remote).toBeUndefined();
    expect(mine?.name).toBe("웨딩");
  });

  it("서버에서 사라진 공유 폴더와 그 안 캔버스는 지워진다", async () => {
    await useStorage.getState().init();
    let folders = [folderSummary("fW", null), folderSummary("fSub", "fW")];
    let boards: BoardSummary[] = [
      { ...summary("wedding", "editor"), folderId: "fW" },
      { ...summary("invite", "editor"), folderId: "fSub" },
    ];
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => boards) }),
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => folders) }),
    });
    await syncMyBoards();
    await seedYdocNote("invite", makeNote("n1", "invite"));
    await getDB().notes.put(makeNote("n1", "invite"));

    // 안 폴더가 지워졌다(다른 멤버가 정리).
    folders = [folderSummary("fW", null)];
    boards = [{ ...summary("wedding", "editor"), folderId: "fW" }];
    await syncMyBoards();

    expect((await getDB().folders.toArray()).map((f) => f.id)).toEqual(["fW"]);
    expect(await getDB().boards.get("invite")).toBeUndefined();
    expect(await getDB().notes.get("n1")).toBeUndefined();
    expect(await getDB().boards.get("wedding")).toBeDefined();

    // 공유가 끝났다.
    folders = [];
    boards = [];
    await syncMyBoards();

    expect(await getDB().folders.count()).toBe(0);
    expect(await getDB().boards.get("wedding")).toBeUndefined();
    expect(useWorkspace.getState().folders).toEqual([]);
  });

  it("내 기기 원본 폴더는 서버에서 사라져도 남기고 공유 정보만 뗀다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    await getDB().folders.put({
      id: "mine",
      name: "내 폴더",
      parentFolderId: null,
      share: { role: "owner", ownerName: "동환", userId: "me", top: true },
      createdAt: now,
      updatedAt: now,
    });
    configureMembership({ folderApi: fakeFolderApi({ myFolders: vi.fn(async () => []) }) });

    await syncMyBoards();

    const mine = await getDB().folders.get("mine");
    expect(mine).toBeDefined();
    expect(mine?.share).toBeUndefined();
  });

  it("다른 계정이 받은 폴더는 이 계정의 목록에 없어도 지우지 않는다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    await getDB().folders.put({
      id: "theirs",
      name: "남의 폴더",
      parentFolderId: null,
      remote: true,
      share: { role: "editor", ownerName: "민지", userId: "someone-else", top: true },
      createdAt: now,
      updatedAt: now,
    });
    configureMembership({ folderApi: fakeFolderApi({ myFolders: vi.fn(async () => []) }) });

    await syncMyBoards();

    expect(await getDB().folders.get("theirs")).toBeDefined();
  });

  it("폴더 목록을 못 받으면(오프라인) 폴더를 지우지 않는다", async () => {
    await useStorage.getState().init();
    const now = Date.now();
    await getDB().folders.put({
      id: "fW",
      name: "웨딩",
      parentFolderId: null,
      remote: true,
      share: { role: "editor", ownerName: "민지", userId: "me", top: true },
      createdAt: now,
      updatedAt: now,
    });
    configureMembership({
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => {
          throw new TypeError("network");
        }),
      }),
    });

    await syncMyBoards();

    expect(await getDB().folders.get("fW")).toBeDefined();
  });

  it("다른 멤버가 공유 폴더 안에서 옮긴 캔버스는 다시 받을 때 따라간다", async () => {
    await useStorage.getState().init();
    let boards: BoardSummary[] = [{ ...summary("c", "editor"), folderId: "fA" }];
    configureMembership({
      api: fakeShareApi({ myBoards: vi.fn(async () => boards) }),
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => [
          folderSummary("fW", null),
          folderSummary("fA", "fW"),
          folderSummary("fB", "fW"),
        ]),
      }),
    });
    await syncMyBoards();

    boards = [{ ...summary("c", "editor"), folderId: "fB" }];
    await syncMyBoards();

    expect((await getDB().boards.get("c"))?.folderId).toBe("fB");
  });

  it("앱 시작과 Finder 열기가 겹치면 서버를 한 번만 부른다", async () => {
    await useStorage.getState().init();
    const myFolders = vi.fn(async () => [] as FolderSummary[]);
    configureMembership({ folderApi: fakeFolderApi({ myFolders }) });

    await Promise.all([syncMyBoards(), syncMyBoards()]);
    expect(myFolders).toHaveBeenCalledTimes(1);

    await syncMyBoards();
    expect(myFolders).toHaveBeenCalledTimes(2);
  });

  it("다른 기기 주소로 연 공유 폴더 안 캔버스는 폴더 줄과 함께 생긴다", async () => {
    await useStorage.getState().init();
    configureMembership({
      api: fakeShareApi({
        myBoards: vi.fn(async () => [{ ...summary("c", "editor"), folderId: "fSub" }]),
      }),
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => [folderSummary("fW", null), folderSummary("fSub", "fW")]),
      }),
    });

    await openSharedBoard("c");

    expect((await getDB().boards.get("c"))?.folderId).toBe("fSub");
    expect((await getDB().folders.get("fSub"))?.parentFolderId).toBe("fW");
  });
});

describe("finder-folders N5 · 폴더 공유 시작과 안팎 옮기기", () => {
  const SHARE: FolderShare = { role: "owner", ownerName: "동환", userId: "me", top: true };

  async function seedFolder(id: string, parentFolderId: string | null, over: Partial<Folder> = {}) {
    const now = Date.now();
    await getDB().folders.put({ id, name: `폴더 ${id}`, parentFolderId, createdAt: now, updatedAt: now, ...over });
  }

  it("폴더 공유는 처음 열 때만 통계에 센다", async () => {
    await seedFolder("top", null);
    configureMembership({ api: fakeShareApi(), folderApi: fakeFolderApi() });
    const gtag = vi.fn();
    vi.stubGlobal("gtag", gtag);
    await folderInviteToken("top");
    await folderInviteToken("top");
    vi.unstubAllGlobals();
    expect(gtag.mock.calls).toEqual([["event", "share_start", { target: "folder" }]]);
  });

  it("폴더를 공유하면 꼭대기를 열고 안의 폴더는 부모 id 와, 캔버스는 폴더 id 와 함께 올린다", async () => {
    await useStorage.getState().init();
    await seedFolder("top", null);
    await seedFolder("sub", "top");
    await seedFolder("grand", "sub");
    await seedFolder("outside", null);
    await getDB().boards.bulkPut([
      makeBoard("c1", { folderId: "top" }),
      makeBoard("c2", { folderId: "grand" }),
      makeBoard("c3", { folderId: "outside" }),
    ]);
    const shareFolderCall = vi.fn<FolderApi["shareFolder"]>(async (id, name, _t, parentId) => ({
      id,
      name,
      role: "owner",
      ownerName: "동환",
      parentId: parentId ?? null,
    }));
    const share = vi.fn<ShareApi["share"]>(async (id, _n, _t, folderId) => ({
      ...summary(id, "owner"),
      folderId,
    }));
    const uploadDoc = vi.fn<MembershipDeps["uploadDoc"]>(async () => {});
    configureMembership({
      api: fakeShareApi({ share }),
      folderApi: fakeFolderApi({ shareFolder: shareFolderCall }),
      uploadDoc,
    });

    const res = await shareFolder("top");

    expect(res.id).toBe("top");
    expect(shareFolderCall.mock.calls.map((c) => [c[0], c[3]])).toEqual([
      ["top", undefined],
      ["sub", "top"],
      ["grand", "sub"],
    ]);
    expect(share.mock.calls.map((c) => [c[0], c[3]]).sort()).toEqual([
      ["c1", "top"],
      ["c2", "grand"],
    ]);
    expect(uploadDoc.mock.calls.map((c) => c[0]).sort()).toEqual(["c1", "c2"]);
    expect((await getDB().folders.get("top"))?.share).toMatchObject({ top: true, role: "owner" });
    expect((await getDB().folders.get("grand"))?.share).toMatchObject({ top: false });
    expect((await getDB().folders.get("outside"))?.share).toBeUndefined();
    expect(useShare.getState().byBoard.c2.status).toBe("shared");
  });

  it("공유 폴더 밖으로 옮긴 캔버스는 unshare 가 불리고 혼자 쓰는 보드가 된다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await seedFolder("private", null);
    await getDB().boards.put(makeBoard("c", { folderId: "shared" }));
    useShare.getState().restoreShared("c", "owner");
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    const share = vi.fn<ShareApi["share"]>();
    configureMembership({ api: fakeShareApi({ unshare, share }) });

    await useWorkspace.getState().moveBoardToFolder("c", "private");

    await vi.waitFor(() => expect(unshare.mock.calls.map((c) => c[0])).toEqual(["c"]));
    await vi.waitFor(() => expect(useShare.getState().byBoard.c.status).toBe("local"));
    expect(share).not.toHaveBeenCalled();
  });

  it("root 로 빼도 unshare 가 불린다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await seedFolder("sub", "shared");
    await getDB().boards.put(makeBoard("c", { folderId: "sub" }));
    useShare.getState().restoreShared("c", "owner");
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    configureMembership({ api: fakeShareApi({ unshare }) });

    await syncMovedBoard("c", "sub", null);

    expect(unshare.mock.calls.map((c) => c[0])).toEqual(["c"]);
    expect(useShare.getState().byBoard.c.status).toBe("local");
  });

  it("unshare 가 실패하면 다음 동기화가 서버 자리로 되돌리지 않고 다시 unshare 한다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await seedFolder("private", null);
    await getDB().boards.put(makeBoard("c", { folderId: "private" }));
    useShare.getState().restoreShared("c", "owner");
    let online = false;
    const unshare = vi.fn<ShareApi["unshare"]>(async () => {
      if (!online) throw new TypeError("network");
    });
    configureMembership({
      api: fakeShareApi({
        unshare,
        myBoards: vi.fn(async () => [{ ...summary("c", "owner"), folderId: "shared" }]),
      }),
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => [
          { id: "shared", name: "폴더 shared", role: "owner" as const, ownerName: "동환", parentId: null },
        ]),
      }),
    });

    await syncMovedBoard("c", "shared", "private");
    expect(unshare).toHaveBeenCalledTimes(1);

    online = true;
    await syncMyBoards();

    expect(unshare).toHaveBeenCalledTimes(2);
    expect((await getDB().boards.get("c"))?.folderId).toBe("private");
    expect(useShare.getState().byBoard.c.status).toBe("local");

    // 알린 뒤에는 표시가 없다 — 다음 동기화는 다시 부르지 않는다.
    await syncMyBoards();
    expect(unshare).toHaveBeenCalledTimes(2);
  });

  it("공유받은 캔버스를 내 트리나 root 로 옮기면 거절하고 unshare 를 부르지 않는다", async () => {
    await useStorage.getState().init();
    const RECEIVED: FolderShare = { role: "editor", ownerName: "민지", userId: "me", top: true };
    await seedFolder("fW", null, { remote: true, share: RECEIVED });
    await seedFolder("fSub", "fW", { remote: true, share: { ...RECEIVED, top: false } });
    await seedFolder("private", null);
    await getDB().boards.bulkPut([
      makeBoard("c", { folderId: "fSub", remote: true }),
      makeBoard("solo", { folderId: null, remote: true }), // 따로 공유받은 캔버스
    ]);
    useShare.getState().restoreShared("c", "editor");
    const unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
    configureMembership({ api: fakeShareApi({ unshare }) });
    const ws = useWorkspace.getState();

    await expect(ws.moveBoardToFolder("c", "private")).rejects.toMatchObject({ code: "shared-received" });
    await expect(ws.moveBoardToFolder("c", null)).rejects.toMatchObject({ code: "shared-received" });
    await expect(ws.moveBoardToFolder("solo", "private")).rejects.toMatchObject({ code: "shared-received" });
    expect((await getDB().boards.get("c"))?.folderId).toBe("fSub");

    // 데이터 계층을 거치지 않은 호출도 둘째 문이 막는다.
    await syncMovedBoard("c", "fSub", "private");
    expect(unshare).not.toHaveBeenCalled();
    expect(useShare.getState().byBoard.c.status).toBe("shared");
  });

  it("공유받은 폴더를 내 트리로 옮기거나 꼭대기를 옮기면 거절하고 폴더 unshare 를 부르지 않는다", async () => {
    await useStorage.getState().init();
    const RECEIVED: FolderShare = { role: "editor", ownerName: "민지", userId: "me", top: true };
    await seedFolder("fW", null, { remote: true, share: RECEIVED });
    await seedFolder("fSub", "fW", { remote: true, share: { ...RECEIVED, top: false } });
    await seedFolder("private", null);
    const unshareFolder = vi.fn<FolderApi["unshareFolder"]>(async () => undefined);
    configureMembership({ folderApi: fakeFolderApi({ unshareFolder }) });
    const ws = useWorkspace.getState();

    await expect(ws.moveFolder("fSub", "private")).rejects.toMatchObject({ code: "shared-received" });
    await expect(ws.moveFolder("fSub", null)).rejects.toMatchObject({ code: "shared-received" });
    await expect(ws.moveFolder("fW", "private")).rejects.toMatchObject({ code: "shared-received" });
    expect((await getDB().folders.get("fSub"))?.parentFolderId).toBe("fW");

    await syncMovedFolder("fSub", "fW", "private");
    expect(unshareFolder).not.toHaveBeenCalled();
  });

  it("공유받은 폴더 안에서는 옮길 수 있다", async () => {
    await useStorage.getState().init();
    const RECEIVED: FolderShare = { role: "editor", ownerName: "민지", userId: "me", top: true };
    await seedFolder("fW", null, { remote: true, share: RECEIVED });
    await seedFolder("fA", "fW", { remote: true, share: { ...RECEIVED, top: false } });
    await seedFolder("fB", "fW", { remote: true, share: { ...RECEIVED, top: false } });
    await getDB().boards.put(makeBoard("c", { folderId: "fA", remote: true }));
    useShare.getState().restoreShared("c", "editor");
    const share = vi.fn<ShareApi["share"]>(async (id, _n, _t, folderId) => ({
      ...summary(id, "editor"),
      folderId,
    }));
    configureMembership({ api: fakeShareApi({ share }) });

    await useWorkspace.getState().moveBoardToFolder("c", "fB");
    await useWorkspace.getState().moveFolder("fB", "fA");

    expect((await getDB().boards.get("c"))?.folderId).toBe("fB");
    await vi.waitFor(() => expect(share.mock.calls.map((c) => [c[0], c[3]])).toEqual([["c", "fB"]]));
  });

  it("다른 계정이 남긴 옮기기 표시로는 다시 알리지 않는다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await getDB().boards.put(makeBoard("c", { folderId: null }));
    localStorage.setItem("moss.finder.pendingBoardMoves:other-account", JSON.stringify(["c"]));
    localStorage.setItem("moss.finder.pendingBoardMoves", JSON.stringify(["c"])); // 옛 키
    const share = vi.fn<ShareApi["share"]>();
    const unshare = vi.fn<ShareApi["unshare"]>();
    configureMembership({
      api: fakeShareApi({
        share,
        unshare,
        myBoards: vi.fn(async () => [{ ...summary("c", "owner"), folderId: "shared" }]),
      }),
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => [
          { id: "shared", name: "폴더 shared", role: "owner" as const, ownerName: "동환", parentId: null },
        ]),
      }),
    });

    await syncMyBoards();

    expect(unshare).not.toHaveBeenCalled();
    // 표시가 없으니 서버 자리를 따른다.
    expect((await getDB().boards.get("c"))?.folderId).toBe("shared");
    expect(localStorage.getItem("moss.finder.pendingBoardMoves:other-account")).not.toBeNull();
  });

  it("공유 폴더 안으로 옮긴 캔버스는 그 폴더 id 로 올리고 내용도 올린다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await seedFolder("newSub", "shared"); // 아직 서버에 없는 안 폴더
    await getDB().boards.put(makeBoard("c", { folderId: null }));
    const shareFolderCall = vi.fn<FolderApi["shareFolder"]>(async (id, name, _t, parentId) => ({
      id,
      name,
      role: "owner",
      ownerName: "동환",
      parentId: parentId ?? null,
    }));
    const share = vi.fn<ShareApi["share"]>(async (id, _n, _t, folderId) => ({
      ...summary(id, "owner"),
      folderId,
    }));
    const uploadDoc = vi.fn<MembershipDeps["uploadDoc"]>(async () => {});
    configureMembership({
      api: fakeShareApi({ share }),
      folderApi: fakeFolderApi({ shareFolder: shareFolderCall }),
      uploadDoc,
    });

    await syncMovedBoard("c", null, "newSub");

    expect(shareFolderCall.mock.calls.map((c) => [c[0], c[3]])).toEqual([["newSub", "shared"]]);
    expect(share.mock.calls.map((c) => [c[0], c[3]])).toEqual([["c", "newSub"]]);
    expect(uploadDoc.mock.calls.map((c) => c[0])).toEqual(["c"]);
    expect(useShare.getState().byBoard.c.status).toBe("shared");
  });

  it("공유 줄 밖에서 밖으로 옮기면 네트워크를 부르지 않는다", async () => {
    await useStorage.getState().init();
    await seedFolder("a", null);
    await seedFolder("b", null);
    await getDB().boards.put(makeBoard("c", { folderId: "a" }));
    const share = vi.fn<ShareApi["share"]>();
    const unshare = vi.fn<ShareApi["unshare"]>();
    configureMembership({ api: fakeShareApi({ share, unshare }) });

    await syncMovedBoard("c", "a", "b");

    expect(share).not.toHaveBeenCalled();
    expect(unshare).not.toHaveBeenCalled();
  });

  it("공유 폴더 안 폴더를 밖으로 옮기면 폴더 unshare 가 불리고 안 캔버스가 혼자 쓰기로 돌아간다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await seedFolder("sub", "shared", { share: { ...SHARE, top: false } });
    await seedFolder("subsub", "sub", { share: { ...SHARE, top: false } });
    await seedFolder("private", null);
    await getDB().boards.put(makeBoard("c", { folderId: "subsub" }));
    useShare.getState().restoreShared("c", "owner");
    const unshareFolder = vi.fn<FolderApi["unshareFolder"]>(async () => undefined);
    configureMembership({ folderApi: fakeFolderApi({ unshareFolder }) });

    await useWorkspace.getState().moveFolder("sub", "private");

    await vi.waitFor(() => expect(unshareFolder.mock.calls.map((c) => c[0])).toEqual(["sub"]));
    await vi.waitFor(() => expect(useShare.getState().byBoard.c.status).toBe("local"));
    expect((await getDB().folders.get("subsub"))?.share).toBeUndefined();
    expect((await getDB().folders.get("shared"))?.share).toBeDefined();
  });

  it("따로 공유를 연 꼭대기 폴더는 내 트리 안에서 옮겨도 서버를 부르지 않는다", async () => {
    await useStorage.getState().init();
    await seedFolder("top", null, { share: SHARE });
    await seedFolder("private", null);
    const shareFolderCall = vi.fn<FolderApi["shareFolder"]>();
    const unshareFolder = vi.fn<FolderApi["unshareFolder"]>();
    configureMembership({ folderApi: fakeFolderApi({ shareFolder: shareFolderCall, unshareFolder }) });

    await syncMovedFolder("top", null, "private");

    expect(shareFolderCall).not.toHaveBeenCalled();
    expect(unshareFolder).not.toHaveBeenCalled();
  });

  it("공유 폴더 안에 새로 만든 캔버스는 다음 동기화가 그 폴더로 올린다", async () => {
    await useStorage.getState().init();
    await seedFolder("shared", null, { share: SHARE });
    await getDB().boards.put(makeBoard("fresh", { folderId: "shared" }));
    const share = vi.fn<ShareApi["share"]>(async (id, _n, _t, folderId) => ({
      ...summary(id, "owner"),
      folderId,
    }));
    configureMembership({
      api: fakeShareApi({ share }),
      folderApi: fakeFolderApi({
        myFolders: vi.fn(async () => [
          { id: "shared", name: "폴더 shared", role: "owner" as const, ownerName: "동환", parentId: null },
        ]),
      }),
    });

    await syncMyBoards();

    expect(share.mock.calls.map((c) => [c[0], c[3]])).toEqual([["fresh", "shared"]]);
    expect(useShare.getState().byBoard.fresh.status).toBe("shared");
  });
});

// moss/130: 공유 캔버스·폴더 이름을 서버로 올리고, 다른 멤버가 바꾼 이름을 따른다.
describe("moss/130 · 공유 이름 동기화", () => {
  function folderSummary(
    id: string,
    parentId: string | null,
    role: "owner" | "editor" = "editor",
    name = `폴더 ${id}`,
  ): FolderSummary {
    return { id, name, role, ownerName: "민지", parentId };
  }

  it("받은 원격 사본 캔버스는 서버의 바뀐 이름을 따른다 (옛 사본도)", async () => {
    await useStorage.getState().init();
    await getDB().folders.put({ id: "fW", name: "가족여행", parentFolderId: null, remote: true, createdAt: NOW, updatedAt: NOW });
    await getDB().boards.put(makeBoard("c", { name: "새 보드", remote: true, folderId: "fW" }));
    const share = vi.fn(async () => summary("c", "editor"));
    configureMembership({
      api: fakeShareApi({
        share,
        myBoards: vi.fn(async () => [{ ...summary("c", "editor"), name: "제주 일정", folderId: "fW" }]),
      }),
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => [folderSummary("fW", null, "editor", "가족여행")]) }),
    });
    await syncMyBoards();
    expect(await getDB().boards.get("c")).toMatchObject({ name: "제주 일정", serverName: "제주 일정" });
    expect(useWorkspace.getState().boards.find((b) => b.id === "c")?.name).toBe("제주 일정");
    expect(share).not.toHaveBeenCalled();
  });

  it("다른 멤버가 내 캔버스 이름을 바꿨으면 따른다", async () => {
    await useStorage.getState().init();
    await getDB().folders.put({ id: "fW", name: "가족여행", parentFolderId: null, createdAt: NOW, updatedAt: NOW });
    await getDB().boards.put(makeBoard("c", { name: "새 보드", serverName: "새 보드", folderId: "fW" }));
    const share = vi.fn(async () => summary("c", "owner"));
    configureMembership({
      api: fakeShareApi({
        share,
        myBoards: vi.fn(async () => [{ ...summary("c", "owner"), name: "제주 일정", folderId: "fW" }]),
      }),
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => [folderSummary("fW", null, "owner", "가족여행")]) }),
    });
    await syncMyBoards();
    expect(await getDB().boards.get("c")).toMatchObject({ name: "제주 일정", serverName: "제주 일정" });
    expect(share).not.toHaveBeenCalled();
  });

  it("이 기기에서 바꾸고 못 올린 이름은 다음 동기화가 올린다 (서버 이름이 옛것인 보드도)", async () => {
    await useStorage.getState().init();
    await getDB().folders.put({ id: "fW", name: "가족여행", parentFolderId: null, createdAt: NOW, updatedAt: NOW });
    await getDB().boards.put(makeBoard("c", { name: "제주 일정", folderId: "fW" })); // serverName 없음 = 옛 행
    await getDB().boards.put(makeBoard("d", { name: "부산", serverName: "새 보드", folderId: "fW" }));
    const share = vi.fn(async (id: string, name: string) => ({ ...summary(id, "owner"), name, folderId: "fW" }));
    configureMembership({
      api: fakeShareApi({
        share,
        myBoards: vi.fn(async () => [
          { ...summary("c", "owner"), name: "새 보드", folderId: "fW" },
          { ...summary("d", "owner"), name: "새 보드", folderId: "fW" },
        ]),
      }),
      folderApi: fakeFolderApi({ myFolders: vi.fn(async () => [folderSummary("fW", null, "owner", "가족여행")]) }),
    });
    await syncMyBoards();
    expect(share).toHaveBeenCalledWith("c", "제주 일정", session.accessToken, "fW");
    expect(share).toHaveBeenCalledWith("d", "부산", session.accessToken, "fW");
    expect(await getDB().boards.get("c")).toMatchObject({ name: "제주 일정", serverName: "제주 일정" });
    expect(await getDB().boards.get("d")).toMatchObject({ name: "부산", serverName: "부산" });
  });

  it("따로 공유받은 캔버스를 편집자가 바꾼 이름은 올리지 않고 서버 이름으로 돌린다", async () => {
    await useStorage.getState().init();
    await getDB().boards.put(makeBoard("s", { name: "내 이름", serverName: "원래", remote: true }));
    const share = vi.fn(async () => summary("s", "editor"));
    configureMembership({
      api: fakeShareApi({ share, myBoards: vi.fn(async () => [{ ...summary("s", "editor"), name: "원래" }]) }),
    });
    await syncMyBoards();
    expect(share).not.toHaveBeenCalled();
    expect((await getDB().boards.get("s"))?.name).toBe("원래");
  });

  it("공유 폴더 안 캔버스 이름을 바꾸면 그 폴더 id 로 서버에 이름을 올린다", async () => {
    await useStorage.getState().init();
    const share = vi.fn(async (id: string, name: string) => ({ ...summary(id, "owner"), name, folderId: "fW" }));
    configureMembership({ api: fakeShareApi({ share }) });
    await getDB().folders.put({
      id: "fW",
      name: "가족여행",
      parentFolderId: null,
      share: { role: "owner", ownerName: "동환", userId: "me", top: true },
      createdAt: NOW,
      updatedAt: NOW,
    });
    await getDB().boards.put(makeBoard("c", { name: "새 보드", serverName: "새 보드", folderId: "fW" }));
    useShare.getState().restoreShared("c", "owner");
    await useWorkspace.getState().renameBoard("c", "제주 일정");
    await vi.waitFor(() => expect(share).toHaveBeenCalledWith("c", "제주 일정", session.accessToken, "fW"));
    await vi.waitFor(async () => expect((await getDB().boards.get("c"))?.serverName).toBe("제주 일정"));
  });

  it("공유하지 않은 캔버스 이름을 바꾸면 서버를 부르지 않는다", async () => {
    await useStorage.getState().init();
    const share = vi.fn(async () => summary("c", "owner"));
    configureMembership({ api: fakeShareApi({ share }) });
    await getDB().boards.put(makeBoard("c", { name: "새 보드" }));
    await useWorkspace.getState().renameBoard("c", "제주 일정");
    await new Promise((r) => setTimeout(r, 20));
    expect(share).not.toHaveBeenCalled();
  });

  it("공유 폴더 이름을 바꾸면 서버에 올리고, 다른 멤버의 공유받은 폴더 이름도 바뀐다", async () => {
    await useStorage.getState().init();
    // 소유자 기기: 공유 꼭대기와 안 폴더 이름을 바꾼다.
    const shareFolderFn = vi.fn(async (id: string, name: string, _t: string, parentId?: string) =>
      folderSummary(id, parentId ?? null, "owner", name),
    );
    configureMembership({ folderApi: fakeFolderApi({ shareFolder: shareFolderFn }) });
    const share = (top: boolean): FolderShare => ({ role: "owner", ownerName: "동환", userId: "me", top });
    await getDB().folders.bulkPut([
      { id: "fW", name: "가족여행", serverName: "가족여행", parentFolderId: null, share: share(true), createdAt: NOW, updatedAt: NOW },
      { id: "fSub", name: "숙소", serverName: "숙소", parentFolderId: "fW", share: share(false), createdAt: NOW, updatedAt: NOW },
    ]);
    await useWorkspace.getState().renameFolder("fW", "제주 여행");
    await useWorkspace.getState().renameFolder("fSub", "호텔");
    await vi.waitFor(() => {
      expect(shareFolderFn).toHaveBeenCalledWith("fW", "제주 여행", session.accessToken, undefined);
      expect(shareFolderFn).toHaveBeenCalledWith("fSub", "호텔", session.accessToken, "fW");
    });

    // 다른 멤버 기기: 다음 동기화에서 서버의 바뀐 이름을 받는다.
    await getDB().folders.clear();
    await getDB().folders.bulkPut([
      { id: "fW", name: "가족여행", serverName: "가족여행", parentFolderId: null, remote: true, createdAt: NOW, updatedAt: NOW },
      { id: "fSub", name: "숙소", serverName: "숙소", parentFolderId: "fW", remote: true, createdAt: NOW, updatedAt: NOW },
    ]);
    const memberShare = vi.fn(async (id: string, name: string) => folderSummary(id, null, "editor", name));
    configureMembership({
      folderApi: fakeFolderApi({
        shareFolder: memberShare,
        myFolders: vi.fn(async () => [
          folderSummary("fW", null, "editor", "제주 여행"),
          folderSummary("fSub", "fW", "editor", "호텔"),
        ]),
      }),
    });
    await syncMyBoards();
    expect(await getDB().folders.get("fW")).toMatchObject({ name: "제주 여행", serverName: "제주 여행" });
    expect(await getDB().folders.get("fSub")).toMatchObject({ name: "호텔", serverName: "호텔" });
    expect(useWorkspace.getState().folders.map((f) => f.name).sort()).toEqual(["제주 여행", "호텔"]);
    expect(memberShare).not.toHaveBeenCalled();
  });

  it("공유 폴더 안 내 폴더를 다른 멤버가 바꾸면 따르고, 내가 바꾼 것은 올린다", async () => {
    await useStorage.getState().init();
    await getDB().folders.bulkPut([
      { id: "fW", name: "가족여행", serverName: "가족여행", parentFolderId: null, remote: true, createdAt: NOW, updatedAt: NOW },
      { id: "mine", name: "숙소", serverName: "숙소", parentFolderId: "fW", createdAt: NOW, updatedAt: NOW },
      { id: "mine2", name: "맛집 목록", serverName: "맛집", parentFolderId: "fW", createdAt: NOW, updatedAt: NOW },
    ]);
    const shareFolderFn = vi.fn(async (id: string, name: string, _t: string, parentId?: string) =>
      folderSummary(id, parentId ?? null, "editor", name),
    );
    configureMembership({
      folderApi: fakeFolderApi({
        shareFolder: shareFolderFn,
        myFolders: vi.fn(async () => [
          folderSummary("fW", null, "editor", "가족여행"),
          folderSummary("mine", "fW", "editor", "호텔"),
          folderSummary("mine2", "fW", "editor", "맛집"),
        ]),
      }),
    });
    await syncMyBoards();
    expect((await getDB().folders.get("mine"))?.name).toBe("호텔");
    expect(shareFolderFn).toHaveBeenCalledWith("mine2", "맛집 목록", session.accessToken, "fW");
    expect(await getDB().folders.get("mine2")).toMatchObject({ name: "맛집 목록", serverName: "맛집 목록" });
    expect(shareFolderFn).toHaveBeenCalledTimes(1);
  });

  it("처음 공유해 올린 폴더도 서버 이름을 기준으로 적어 다른 멤버의 이름 바꾸기를 덮지 않는다", async () => {
    await useStorage.getState().init();
    const share = (top: boolean): FolderShare => ({ role: "owner", ownerName: "동환", userId: "me", top });
    await getDB().folders.bulkPut([
      { id: "fW", name: "가족여행", serverName: "가족여행", parentFolderId: null, share: share(true), createdAt: NOW, updatedAt: NOW },
      { id: "fNew", name: "숙소", parentFolderId: "fW", createdAt: NOW, updatedAt: NOW },
    ]);
    const shareFolderFn = vi.fn(async (id: string, name: string, _t: string, parentId?: string) =>
      folderSummary(id, parentId ?? null, "owner", name),
    );
    let server = [folderSummary("fW", null, "owner", "가족여행")];
    configureMembership({ folderApi: fakeFolderApi({ shareFolder: shareFolderFn, myFolders: vi.fn(async () => server) }) });
    await syncMyBoards(); // fNew 를 처음 올린다
    expect(shareFolderFn).toHaveBeenCalledWith("fNew", "숙소", session.accessToken, "fW");
    expect((await getDB().folders.get("fNew"))?.serverName).toBe("숙소");
    shareFolderFn.mockClear();
    server = [folderSummary("fW", null, "owner", "가족여행"), folderSummary("fNew", "fW", "owner", "호텔")];
    await syncMyBoards(); // 다른 멤버가 「호텔」로 바꿨다
    expect((await getDB().folders.get("fNew"))?.name).toBe("호텔");
    expect(shareFolderFn).not.toHaveBeenCalled();
  });

  it("연달아 이름을 바꾸면 앞 요청이 끝난 뒤 마지막 이름을 올린다", async () => {
    await useStorage.getState().init();
    const calls: string[] = [];
    let releaseFirst: () => void = () => {};
    const share = vi.fn(async (id: string, name: string) => {
      calls.push(name);
      if (calls.length === 1) await new Promise<void>((r) => (releaseFirst = r));
      return { ...summary(id, "owner"), name, folderId: "fW" };
    });
    configureMembership({ api: fakeShareApi({ share }) });
    await getDB().folders.put({
      id: "fW",
      name: "가족여행",
      parentFolderId: null,
      share: { role: "owner", ownerName: "동환", userId: "me", top: true },
      createdAt: NOW,
      updatedAt: NOW,
    });
    await getDB().boards.put(makeBoard("c", { name: "새 보드", serverName: "새 보드", folderId: "fW" }));
    useShare.getState().restoreShared("c", "owner");
    await useWorkspace.getState().renameBoard("c", "A");
    await vi.waitFor(() => expect(calls).toEqual(["A"]));
    await useWorkspace.getState().renameBoard("c", "B");
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(["A"]); // 앞 요청이 끝나기 전에는 보내지 않는다
    releaseFirst();
    await vi.waitFor(() => expect(calls).toEqual(["A", "B"]));
    await vi.waitFor(async () => expect((await getDB().boards.get("c"))?.serverName).toBe("B"));
  });
});
