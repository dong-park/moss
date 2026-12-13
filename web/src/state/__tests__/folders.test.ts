import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB, resetDB } from "@/state/db/schema";
import { FolderOpError } from "@/state/folders";

// finder-folders N1: web 폴더 데이터 층 — 폴더 목록(B안)과 보드 folderId.

let originalStorage: PropertyDescriptor | undefined;

beforeEach(async () => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    value: {
      persist: vi.fn(async () => true),
      persisted: vi.fn(async () => false),
      estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
      getDirectory: vi.fn(),
    },
    configurable: true,
    writable: true,
  });
  await useStorage.getState().init();
});

afterEach(async () => {
  vi.useRealTimers();
  useWorkspace.getState().clearFolderUndo();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [],
    boards: [],
    folders: [],
    currentBoardId: SYSTEM_BOARD_ID,
    pendingFolderUndo: null,
  });
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

async function addBoard(id: string, folderId: string | null): Promise<void> {
  await useStorage.getState().saveBoard({ id, name: id, isSystem: false, folderId });
}

describe("폴더 만들기·이름 바꾸기·옮기기", () => {
  it("폴더를 만들면 root 아래 목록에 생기고 이름을 바꿀 수 있다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("여행");
    const b = await ws.createFolder("제주", a);
    expect(useWorkspace.getState().folders.map((f) => [f.name, f.parentFolderId])).toEqual(
      expect.arrayContaining([
        ["여행", null],
        ["제주", a],
      ]),
    );
    await ws.renameFolder(b, "부산");
    expect((await getDB().folders.get(b))?.name).toBe("부산");
    expect(useWorkspace.getState().folders.find((f) => f.id === b)?.name).toBe("부산");
  });

  it("폴더를 자기 자신 아래로 옮기면 거부한다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    await expect(ws.moveFolder(a, a)).rejects.toMatchObject({ code: "cycle" });
    expect((await getDB().folders.get(a))?.parentFolderId).toBeNull();
  });

  it("폴더를 자기 손자 아래로 옮기면 거부한다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    const b = await ws.createFolder("B", a);
    const c = await ws.createFolder("C", b);
    const err = await ws.moveFolder(a, c).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FolderOpError);
    expect((err as FolderOpError).code).toBe("cycle");
    expect((await getDB().folders.get(a))?.parentFolderId).toBeNull();
  });

  it("폴더를 다른 가지로 옮기고 root로 꺼낼 수 있다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    const b = await ws.createFolder("B");
    const c = await ws.createFolder("C", a);
    await ws.moveFolder(c, b);
    expect((await getDB().folders.get(c))?.parentFolderId).toBe(b);
    await ws.moveFolder(c, null);
    expect((await getDB().folders.get(c))?.parentFolderId).toBeNull();
  });

  it("없는 폴더 아래로는 옮기지 못한다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    await expect(ws.moveFolder(a, "nope")).rejects.toMatchObject({ code: "not-found" });
    await expect(ws.createFolder("B", "nope")).rejects.toMatchObject({ code: "not-found" });
  });

  it("보드를 폴더로 옮기고 root로 꺼낸다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    await addBoard("b1", null);
    await ws.moveBoardToFolder("b1", a);
    expect((await getDB().boards.get("b1"))?.folderId).toBe(a);
    expect(useWorkspace.getState().boards.find((b) => b.id === "b1")?.folderId).toBe(a);
    await ws.moveBoardToFolder("b1", null);
    expect((await getDB().boards.get("b1"))?.folderId).toBeNull();
    await expect(ws.moveBoardToFolder("b1", "nope")).rejects.toMatchObject({
      code: "not-found",
    });
  });
});

describe("폴더 지우기와 되돌리기", () => {
  it("폴더를 지우면 안의 폴더·캔버스·메모가 함께 지워지고 되돌리기로 살아난다", async () => {
    const ws = useWorkspace.getState();
    const db = getDB();
    const a = await ws.createFolder("A");
    const b = await ws.createFolder("B", a);
    const keep = await ws.createFolder("Keep");
    await addBoard("in-a", a);
    await addBoard("in-b", b);
    await addBoard("outside", keep);
    await db.notes.bulkPut([
      note("n1", "in-a"),
      note("n2", "in-b"),
      note("n3", "outside"),
    ]);
    await db.connections.put({
      id: "c1",
      sourceNoteId: "n1",
      targetNoteId: "n2",
      source: "manual",
      status: "active",
      createdAt: 1,
    });

    await useWorkspace.getState().removeFolderWithUndo(a);

    expect(await db.folders.get(a)).toBeUndefined();
    expect(await db.folders.get(b)).toBeUndefined();
    expect(await db.boards.get("in-a")).toBeUndefined();
    expect(await db.boards.get("in-b")).toBeUndefined();
    expect(await db.notes.get("n1")).toBeUndefined();
    expect(await db.notes.get("n2")).toBeUndefined();
    expect(await db.connections.get("c1")).toBeUndefined();
    // 밖의 것은 그대로다.
    expect(await db.folders.get(keep)).toBeDefined();
    expect(await db.boards.get("outside")).toBeDefined();
    expect(await db.notes.get("n3")).toBeDefined();
    expect(useWorkspace.getState().folders.map((f) => f.id)).toEqual([keep]);
    expect(useWorkspace.getState().pendingFolderUndo).not.toBeNull();

    await useWorkspace.getState().undoFolderRemove();

    expect((await db.folders.get(a))?.parentFolderId).toBeNull();
    expect((await db.folders.get(b))?.parentFolderId).toBe(a);
    expect((await db.boards.get("in-a"))?.folderId).toBe(a);
    expect((await db.boards.get("in-b"))?.folderId).toBe(b);
    expect(await db.notes.get("n1")).toBeDefined();
    expect(await db.notes.get("n2")).toBeDefined();
    expect(await db.connections.get("c1")).toBeDefined();
    expect(useWorkspace.getState().folders.map((f) => f.id).sort()).toEqual(
      [a, b, keep].sort(),
    );
    expect(useWorkspace.getState().pendingFolderUndo).toBeNull();
  });

  it("폴더 지우기가 도중에 실패하면 아무것도 지우지 않는다", async () => {
    const ws = useWorkspace.getState();
    const db = getDB();
    const a = await ws.createFolder("A");
    await addBoard("x1", a);
    await addBoard("x2", a);
    await db.notes.bulkPut([note("m1", "x1"), note("m2", "x2")]);
    const spy = vi.spyOn(db.folders, "bulkDelete").mockRejectedValueOnce(new Error("boom"));
    await expect(useWorkspace.getState().removeFolderWithUndo(a)).rejects.toThrow("boom");
    spy.mockRestore();
    expect(await db.folders.get(a)).toBeDefined();
    expect(await db.boards.get("x1")).toBeDefined();
    expect(await db.boards.get("x2")).toBeDefined();
    expect(await db.notes.get("m1")).toBeDefined();
    expect(await db.notes.get("m2")).toBeDefined();
  });

  it("되돌리기 기간이 지나면 되돌릴 수 없다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    await ws.removeFolderWithUndo(a);
    expect(useWorkspace.getState().pendingFolderUndo).not.toBeNull();
    vi.advanceTimersByTime(6000);
    expect(useWorkspace.getState().pendingFolderUndo).toBeNull();
    await useWorkspace.getState().undoFolderRemove();
    expect(await getDB().folders.get(a)).toBeUndefined();
  });
});

describe("기본 캔버스", () => {
  it("기본 캔버스를 폴더로 옮기면 거부한다", async () => {
    const ws = useWorkspace.getState();
    await useStorage
      .getState()
      .saveBoard({ id: SYSTEM_BOARD_ID, name: "", isSystem: true });
    const a = await ws.createFolder("A");
    await expect(ws.moveBoardToFolder(SYSTEM_BOARD_ID, a)).rejects.toMatchObject({
      code: "system-board",
    });
    expect((await getDB().boards.get(SYSTEM_BOARD_ID))?.folderId ?? null).toBeNull();
  });

  it("기본 캔버스를 지우면 거부한다", async () => {
    const ws = useWorkspace.getState();
    await useStorage
      .getState()
      .saveBoard({ id: SYSTEM_BOARD_ID, name: "", isSystem: true });
    await expect(ws.removeBoard(SYSTEM_BOARD_ID)).rejects.toThrow();
    await expect(ws.removeBoardWithUndo(SYSTEM_BOARD_ID)).rejects.toThrow();
    expect(await getDB().boards.get(SYSTEM_BOARD_ID)).toBeDefined();
  });

  it("폴더 지우기는 잘못 들어간 기본 캔버스를 지우지 않고 root로 돌려놓는다", async () => {
    const ws = useWorkspace.getState();
    const a = await ws.createFolder("A");
    // 옛 데이터나 다른 경로로 기본 캔버스에 folderId가 붙은 경우를 흉내 낸다.
    await useStorage
      .getState()
      .saveBoard({ id: SYSTEM_BOARD_ID, name: "", isSystem: true, folderId: a });
    await getDB().notes.put(note("sys-note", SYSTEM_BOARD_ID));
    await ws.removeFolderWithUndo(a);
    const sys = await getDB().boards.get(SYSTEM_BOARD_ID);
    expect(sys).toBeDefined();
    expect(sys?.folderId ?? null).toBeNull();
    expect(await getDB().notes.get("sys-note")).toBeDefined();
  });
});

function note(id: string, boardId: string) {
  return {
    id,
    boardId,
    kind: "text" as const,
    x: 0,
    y: 0,
    width: 200,
    rotation: 0,
    content: id,
    aiOptOut: false,
    createdAt: 1,
    updatedAt: 1,
    lastVisitedAt: 1,
  };
}
