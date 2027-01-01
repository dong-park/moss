/**
 * 서버에 저장된 보드를 지울 때 — 서버 사본을 지우기 직전에 이 기기에 없던 메모와 사진을 받아 휴지통에 남긴다.
 * 가짜인 것은 네트워크 끝(서버 API·sync provider·OPFS)뿐이다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { AuthRequestError, useAuth } from "@/state/auth";
import type { AuthSession } from "@/state/auth/types";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { configureCollab, resetCollabStore } from "@/state/collab";
import { getDB, type Board, type Note } from "@/state/db/schema";
import { getBlob, putBlob } from "@/state/db/opfs";
import { configureMembership, resetMembershipDeps, syncMyBoards, unshareRemovedBoards } from "@/state/membership";
import { useShare, type ShareApi } from "@/state/share";
import { attachmentCacheRef, configureAttachments, resetAttachments } from "@/state/share/attachments";
import { resetShareStore } from "@/state/share/store";
import { useStorage } from "@/state/storage";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { deleteNote, putConnection, putNote, readNotes, setDocFile } from "@/state/ydoc/model";
import { useWorkspace } from "@/state/workspace";
import { addMemo, bootBoard, setupNavigatorStorage, sleep, teardown, ws } from "@/components/workspace/__tests__/undoTestKit";
import { installFakeOPFS } from "./fakeOpfs";

const ME = "5f9e0de3-54d7-4386-b8cc-ea70035bf029";
const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "");
const token = `${enc({ alg: "HS256" })}.${enc({ exp: 9_999_999_999 })}.sig`;
const session: AuthSession = { accessToken: token, refreshToken: token, user: { id: ME, name: "동환", avatar: null } };

let server: Y.Doc;
let online: boolean;
let unshare: ReturnType<typeof vi.fn<ShareApi["unshare"]>>;
let download: ReturnType<typeof vi.fn<(boardId: string, fileId: string, token: string) => Promise<Blob>>>;
let onServer: string[];
let roleOnServer: "owner" | "editor";
let api: ShareApi;

function note(id: string, over: Partial<Note> = {}): Note {
  return {
    id, boardId: "B", kind: "text", x: 0, y: 0, width: 200, rotation: 0, content: id,
    aiOptOut: false, createdAt: 1, updatedAt: 1, lastVisitedAt: 1, ...over,
  };
}

beforeEach(() => {
  setupNavigatorStorage();
  installFakeOPFS();
  localStorage.clear();
  server = new Y.Doc();
  online = true;
  onServer = [];
  roleOnServer = "owner";
  unshare = vi.fn<ShareApi["unshare"]>(async () => undefined);
  download = vi.fn(async () => new Blob(["server-photo"]));
  useAuth.setState({ session, user: session.user, status: "authenticated", hydrated: true, hydrating: false });
  configureCollab({
    syncUrl: () => "ws://sync.test",
    fetchBoardToken: async () => {
      if (!online) throw new TypeError("network");
      return { boardToken: "bt", expiresInSeconds: 3600 };
    },
    providerFactory: {
      create: (config) => ({
        awareness: null,
        connect: () => {
          Y.applyUpdate(server, Y.encodeStateAsUpdate(config.document), "remote");
          Y.applyUpdate(config.document, Y.encodeStateAsUpdate(server), "remote");
          config.onSynced?.();
        },
        disconnect: () => {},
        destroy: () => {},
      }),
    },
  });
  configureAttachments({ files: { upload: vi.fn(), download } });
  api = {
    members: vi.fn(async () => [{ id: ME, name: "동환", avatar: null, role: "owner" as const }]),
    unshare,
    myBoards: vi.fn(async () => onServer.map((id) => ({ id, name: "함께", role: roleOnServer, ownerName: "동환" }))),
  } as unknown as ShareApi;
  configureMembership({
    api,
    folderApi: { myFolders: async () => [] } as never,
    uploadDoc: async () => undefined,
    notify: () => undefined,
  });
});

afterEach(async () => {
  useWorkspace.setState({ pendingBoardUndo: null, pendingFolderUndo: null });
  useAuth.setState({ session: null, user: null, status: "anonymous" });
  resetAttachments();
  resetCollabStore();
  resetMembershipDeps();
  resetShareStore();
  await teardown();
});

/** 서버 보드 B를 지우고 되돌리기 기간을 끝낸 상태로 만든다. */
async function deleteServerBoard(): Promise<{ board: Board; mine: string }> {
  await bootBoard("다른 보드");
  const id = await ws().createBoard("함께");
  const mine = addMemo(0, 0);
  ws().setTitle(mine, "내 메모");
  useShare.getState().restoreShared(id, "owner");
  const board = (await getDB().boards.get(id))!;
  await ws().removeBoardWithUndo(id);
  useWorkspace.setState({ pendingBoardUndo: null });
  return { board, mine };
}

describe("지운 서버 보드의 내용", () => {
  it("이 기기에 없던 다른 멤버의 메모·연결선·사진을 휴지통에 남긴 뒤 서버 사본을 지운다", async () => {
    const { board, mine } = await deleteServerBoard();
    putNote(server, note("theirs", { boardId: board.id, content: "다른 멤버 글" }));
    putNote(server, note("pic", { boardId: board.id, kind: "photo", content: "", attachmentRef: "opfs:pic.png" }));
    putNote(server, note("judge", { boardId: board.id, kind: "frame", content: "{}" }));
    putConnection(server, {
      id: "line", sourceNoteId: "theirs", targetNoteId: mine, source: "manual", status: "active", createdAt: 1,
    });
    setDocFile(server, "opfs:pic.png", "file-1");
    unshare.mockImplementation(async () => {
      // 서버에서 지우는 순간에는 이미 다 남아 있다.
      expect(await getDB().trash.get("theirs")).toBeDefined();
      expect(await getBlob("opfs:pic.png")).not.toBeNull();
    });

    await unshareRemovedBoards([board]);

    expect(unshare).toHaveBeenCalledTimes(1);
    expect((await getDB().trash.toArray()).map((e) => e.id).sort()).toEqual([mine, "theirs", "pic"].sort());
    expect(await getDB().trash.get("theirs")).toMatchObject({ boardName: "함께", note: { content: "다른 멤버 글" } });
    expect(await getDB().trashConnections.get("line")).toBeDefined();

    await ws().setCurrentBoard(SYSTEM_BOARD_ID);
    await ws().restoreFromTrash("theirs");
    expect(ws().cards.map((c) => c.id)).toEqual(["theirs"]);
  });

  it("받지 못하면(오프라인) 서버 사본을 지우지 않고 표시를 남겨 다음에 다시 한다", async () => {
    const { board } = await deleteServerBoard();
    putNote(server, note("theirs", { boardId: board.id }));
    online = false;
    await unshareRemovedBoards([board]);
    expect(unshare).not.toHaveBeenCalled();
    expect(await getDB().serverDeletes.get([ME, board.id])).toBeDefined();

    online = true;
    onServer = [board.id];
    await syncMyBoards();
    expect(unshare).toHaveBeenCalledTimes(1);
    expect(await getDB().trash.get("theirs")).toBeDefined();
    expect(await getDB().boards.get(board.id)).toBeUndefined();
  });

  it("사진을 못 받으면 미루고, 서버에도 없는 사진이면 기다리지 않는다", async () => {
    const { board } = await deleteServerBoard();
    putNote(server, note("pic", { boardId: board.id, kind: "photo", attachmentRef: "opfs:x.png" }));
    setDocFile(server, "opfs:x.png", "file-x");
    download.mockRejectedValueOnce(new AuthRequestError("잠시 뒤", 503));
    await unshareRemovedBoards([board]);
    expect(unshare).not.toHaveBeenCalled();
    download.mockRejectedValueOnce(new AuthRequestError("없음", 404));
    await unshareRemovedBoards([board]);
    expect(unshare).toHaveBeenCalledTimes(1);
  });

  it("보드별 이름으로 받아 둔 사진은 다시 받지 않고 보드와 상관없는 이름으로 남긴다", async () => {
    const { board } = await deleteServerBoard();
    putNote(server, note("pic", { boardId: board.id, kind: "photo", attachmentRef: "opfs:y.png" }));
    await putBlob(attachmentCacheRef(board.id, "opfs:y.png").slice("opfs:".length), new Blob(["cached"]));
    await unshareRemovedBoards([board]);
    expect(download).not.toHaveBeenCalled();
    expect(await getBlob("opfs:y.png")).not.toBeNull();
  });

  it("사용자가 영구 삭제한 메모는 서버에 남아 있어도 휴지통에 다시 넣지 않는다", async () => {
    const { board, mine } = await deleteServerBoard();
    await useStorage.getState().purgeTrash([mine]);
    await unshareRemovedBoards([board]);
    expect(await getDB().trash.count()).toBe(0);
  });

  it("보드가 서버에서 다시 들어오면 메모가 보드와 휴지통에 함께 있지 않다", async () => {
    const { board, mine } = await deleteServerBoard();
    unshare.mockRejectedValue(new AuthRequestError("권한이 없어요", 403));
    onServer = [board.id];
    await syncMyBoards();
    expect(await getDB().boards.get(board.id)).toMatchObject({ remote: true });
    expect(await getDB().trash.count()).toBe(0);
    expect((await getDB().notes.get(mine))?.boardId).toBe(board.id);
  });
});

const docIds = async (boardId: string) => {
  const handle = getOrOpenBoardDoc(boardId);
  await handle.whenLoaded;
  return readNotes(handle.doc).map((n) => n.id).sort();
};
const trashIds = async () => (await getDB().trash.toArray()).map((e) => e.id).sort();

/** 편집자로 받은 보드를 연 상태. 메모 둘은 소유자가 썼다. */
async function openReceivedBoard(): Promise<string> {
  roleOnServer = "editor";
  const id = "11111111-1111-4111-8111-111111111111";
  onServer = [id];
  putNote(server, note("o1", { boardId: id, content: "소유자 글 1" }));
  putNote(server, note("o2", { boardId: id, content: "소유자 글 2" }));
  await bootBoard("내 보드");
  await syncMyBoards();
  const handle = getOrOpenBoardDoc(id);
  await handle.whenLoaded;
  Y.applyUpdate(handle.doc, Y.encodeStateAsUpdate(server), "remote");
  await ws().setCurrentBoard(id);
  await sleep(400);
  expect(ws().cards.map((c) => c.id).sort()).toEqual(["o1", "o2"]);
  return id;
}

/** 보드를 다시 열어 서버와 맞춘 뒤 서버에 남은 메모. */
async function serverIdsAfterSync(boardId: string): Promise<string[]> {
  const handle = getOrOpenBoardDoc(boardId);
  await handle.whenLoaded;
  Y.applyUpdate(server, Y.encodeStateAsUpdate(handle.doc));
  return readNotes(server).map((n) => n.id).sort();
}

describe("편집자가 공유받은 보드를 지웠다 되돌린다", () => {
  it("되돌리면 화면·문서·서버의 메모가 그대로다", async () => {
    const id = await openReceivedBoard();
    await ws().removeBoardWithUndo(id);
    expect(await trashIds()).toEqual(["o1", "o2"]);
    await ws().undoBoardRemove();
    await ws().setCurrentBoard(id);
    expect(ws().cards.map((c) => c.id).sort()).toEqual(["o1", "o2"]);
    expect(await serverIdsAfterSync(id)).toEqual(["o1", "o2"]);
    expect(await trashIds()).toEqual([]);
  });

  it("5초 안에 동기화가 보드를 되살린 뒤 되돌려도 남의 메모를 지우지 않는다", async () => {
    const id = await openReceivedBoard();
    await ws().removeBoardWithUndo(id);
    await syncMyBoards(); // 보드 목록을 열면 돈다
    expect(await getDB().boards.get(id)).toBeDefined();
    expect(ws().pendingBoardUndo?.ready).toBe(true); // 알림이 아직 떠 있다
    await ws().undoBoardRemove();
    await ws().setCurrentBoard(id);
    expect(ws().cards.map((c) => c.id).sort()).toEqual(["o1", "o2"]);
    expect(await docIds(id)).toEqual(["o1", "o2"]);
    expect(await serverIdsAfterSync(id)).toEqual(["o1", "o2"]);
    expect(await trashIds()).toEqual([]);
  });

  it("지우기 전에 보낸 동기화의 응답이 삭제 뒤에 와도 되돌리기가 메모를 지킨다", async () => {
    const id = await openReceivedBoard();
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const myBoards = api.myBoards;
    configureMembership({ api: { ...api, myBoards: async (t) => { await gate; return myBoards(t); } } });
    const syncing = syncMyBoards();
    await ws().removeBoardWithUndo(id);
    answer();
    await syncing;
    await ws().undoBoardRemove();
    expect(await docIds(id)).toEqual(["o1", "o2"]);
    expect(await trashIds()).toEqual([]);
  });

  it("보드가 든 폴더를 지우고 동기화가 돈 뒤 되돌려도 메모가 남는다", async () => {
    const id = await openReceivedBoard();
    const folder = await ws().createFolder("F");
    await getDB().boards.update(id, { folderId: folder });
    await ws().removeFolderWithUndo(folder);
    await syncMyBoards();
    await ws().undoFolderRemove();
    expect(await docIds(id)).toEqual(["o1", "o2"]);
    expect((await getDB().boards.get(id))?.folderId).toBe(folder);
  });

  it("되살아난 뒤 더 새로워진 메모를 지우기 전 글로 덮지 않는다", async () => {
    const id = await openReceivedBoard();
    await ws().removeBoardWithUndo(id);
    await syncMyBoards();
    await useStorage.getState().saveNote({ id: "o1", content: "소유자가 방금 고친 글" });
    await ws().undoBoardRemove();
    expect((await getDB().notes.get("o1"))?.content).toBe("소유자가 방금 고친 글");
  });

  it("되살아난 보드에서 다시 지운 메모는 되돌려도 휴지통에 남는다", async () => {
    const id = await openReceivedBoard();
    await ws().removeBoardWithUndo(id);
    await syncMyBoards();
    const handle = getOrOpenBoardDoc(id);
    await handle.whenLoaded;
    await sleep(5);
    await useStorage.getState().trashNote("o1");
    deleteNote(handle.doc, "o1");
    await ws().undoBoardRemove();
    expect(await trashIds()).toEqual(["o1"]);
    expect(await getDB().notes.get("o1")).toBeUndefined();
    expect(await docIds(id)).toEqual(["o2"]);
  });

  it("영구 삭제했거나 다른 보드로 되살린 메모는 동기화가 끼어도 되돌아오지 않는다", async () => {
    const id = await openReceivedBoard();
    await ws().removeBoardWithUndo(id);
    await useStorage.getState().purgeTrash(["o1"]);
    await ws().restoreFromTrash("o2");
    const moved = (await getDB().notes.get("o2"))?.boardId;
    expect(moved).not.toBe(id);
    await syncMyBoards();
    await ws().undoBoardRemove();
    expect(await docIds(id)).toEqual([]);
    expect(await getDB().notes.get("o1")).toBeUndefined();
    expect((await getDB().notes.get("o2"))?.boardId).toBe(moved);
  });

  it("되돌리지 않으면 다음 동기화에서 보드와 메모가 돌아오고 서버는 그대로다", async () => {
    const id = await openReceivedBoard();
    await ws().removeBoardWithUndo(id);
    ws().clearBoardUndo();
    await sleep(50);
    expect(unshare).not.toHaveBeenCalled();
    await syncMyBoards();
    expect(await trashIds()).toEqual([]);
    expect(await docIds(id)).toEqual(["o1", "o2"]);
    expect(readNotes(server)).toHaveLength(2);
  });
});

describe("소유자의 되돌리기와 동기화가 겹칠 때", () => {
  it("다른 탭의 동기화가 보드를 되살린 뒤 이 탭에서 되돌려도 메모가 남는다", async () => {
    await bootBoard("다른 보드");
    const id = await ws().createBoard("함께");
    const mine = addMemo(0, 0);
    await sleep(350);
    useShare.getState().restoreShared(id, "owner");
    await ws().removeBoardWithUndo(id);
    onServer = [id];
    configureMembership({
      api: { ...api, members: async () => [
        { id: ME, name: "동환", avatar: null, role: "owner" },
        { id: "new", name: "새 멤버", avatar: null, role: "editor" },
      ] },
    });
    // 다른 탭에는 이 탭의 되돌리기 상태가 없다.
    const pending = ws().pendingBoardUndo;
    useWorkspace.setState({ pendingBoardUndo: null });
    await syncMyBoards();
    useWorkspace.setState({ pendingBoardUndo: pending });
    expect(unshare).not.toHaveBeenCalled();
    await ws().undoBoardRemove();
    expect(await docIds(id)).toEqual([mine]);
    expect((await getDB().notes.get(mine))?.boardId).toBe(id);
  });

  it("폴더를 되돌리는 도중 동기화가 끼어도 서버 사본을 지우지 않는다", async () => {
    await bootBoard("다른 보드");
    const id = await ws().createBoard("함께");
    const mine = addMemo(0, 0);
    const folder = await ws().createFolder("F");
    await ws().moveBoardToFolder(id, folder);
    useShare.getState().restoreShared(id, "owner");
    await ws().removeFolderWithUndo(folder);
    onServer = [id];
    const original = useStorage.getState().restoreRemovedBoards;
    useStorage.setState({
      restoreRemovedBoards: async (...args) => {
        await syncMyBoards();
        ws().clearFolderUndo(); // 되돌리는 도중 만료 타이머가 닫으려 해도 확정하지 않는다
        return original(...args);
      },
    });
    try {
      await ws().undoFolderRemove();
    } finally {
      useStorage.setState({ restoreRemovedBoards: original });
    }
    expect(unshare).not.toHaveBeenCalled();
    expect(await docIds(id)).toEqual([mine]);
    expect(ws().pendingFolderUndo).toBeNull();
  });
});

describe("서버 내용을 받다 끊겼을 때", () => {
  it("받은 직후 휴지통에 쓰기 전에 탭이 닫혀도 다음 시도가 남의 메모를 남긴다", async () => {
    const { board } = await deleteServerBoard();
    putNote(server, note("theirs", { boardId: board.id, content: "다른 멤버 글" }));
    const original = useStorage.getState().trashLateNotes;
    useStorage.setState({ trashLateNotes: async () => { throw new Error("탭 닫힘"); } });
    await unshareRemovedBoards([board]);
    useStorage.setState({ trashLateNotes: original });
    expect(unshare).not.toHaveBeenCalled();
    await sleep(50);
    onServer = [board.id];
    await syncMyBoards();
    expect(unshare).toHaveBeenCalledTimes(1);
    expect(await getDB().trash.get("theirs")).toBeDefined();
  });

  it("휴지통에 넣은 남의 메모를 영구 삭제했으면 서버 지우기를 다시 해도 돌아오지 않는다", async () => {
    const { board } = await deleteServerBoard();
    putNote(server, note("theirs", { boardId: board.id }));
    unshare.mockRejectedValueOnce(new TypeError("network"));
    await unshareRemovedBoards([board]);
    expect(await getDB().trash.get("theirs")).toBeDefined();
    await useStorage.getState().purgeTrash(["theirs"]);
    await unshareRemovedBoards([board]);
    expect(unshare).toHaveBeenCalledTimes(2);
    expect(await getDB().trash.get("theirs")).toBeUndefined();
  });
});
