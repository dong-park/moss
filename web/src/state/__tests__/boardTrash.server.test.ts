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
import { putConnection, putNote, setDocFile } from "@/state/ydoc/model";
import { useWorkspace } from "@/state/workspace";
import { addMemo, bootBoard, setupNavigatorStorage, teardown, ws } from "@/components/workspace/__tests__/undoTestKit";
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
  const api = {
    members: vi.fn(async () => [{ id: ME, name: "동환", avatar: null, role: "owner" as const }]),
    unshare,
    myBoards: vi.fn(async () => onServer.map((id) => ({ id, name: "함께", role: "owner" as const, ownerName: "동환" }))),
  } as unknown as ShareApi;
  configureMembership({
    api,
    folderApi: { myFolders: async () => [] } as never,
    uploadDoc: async () => undefined,
    notify: () => undefined,
  });
});

afterEach(async () => {
  useWorkspace.setState({ pendingBoardUndo: null });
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
