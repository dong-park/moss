import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoveManifest, MoveOp, MoveRequest } from "../protocol";

/**
 * 두 출처를 한 프로세스에서 흉내 낸다. 출처마다 IndexedDB·OPFS·localStorage 를 따로 두고 모듈도 새로
 * 불러온다. 옛 주소가 답한 값은 structuredClone 으로 넘겨 실제 postMessage 와 같은 모양으로 받는다.
 */
const SELF = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

interface World {
  idb: IDBFactory;
  opfs: StorageManager;
  local: Map<string, string>;
}

let current: World;

async function newWorld(): Promise<World> {
  const { installFakeOPFS } = await import("@/state/__tests__/fakeOpfs");
  installFakeOPFS();
  return { idb: new IDBFactory(), opfs: navigator.storage, local: new Map() };
}

async function enter(world: World, userId = SELF) {
  current = world;
  globalThis.indexedDB = world.idb;
  Object.defineProperty(navigator, "storage", { value: world.opfs, configurable: true, writable: true });
  vi.resetModules();
  const Dexie = (await import("dexie")).default;
  Dexie.dependencies.indexedDB = world.idb;
  vi.doMock("@/state/membership", () => ({ syncMyBoards: vi.fn(async () => {}) }));
  const { useAuth } = await import("@/state/auth");
  const session = { accessToken: "a", refreshToken: "r", user: { id: userId, name: "나", avatar: null } };
  useAuth.setState({
    status: "authenticated", user: session.user, session, hydrated: true,
    ensureSession: async () => session,
  });
  const storage = (await import("@/state/storage")).useStorage;
  await storage.getState().init();
  return {
    storage: storage.getState,
    db: (await import("@/state/db/schema")).getDB(),
    opfs: await import("@/state/db/opfs"),
    ydoc: await import("@/state/ydoc"),
    model: await import("@/state/ydoc/model"),
    stored: await import("../storedDoc"),
    source: await import("../source"),
    receive: await import("../receive"),
    moved: await import("../moved"),
    active: await import("@/state/ydoc/activeDoc"),
    Y: await import("yjs"),
  };
}

type Env = Awaited<ReturnType<typeof enter>>;

const note = (id: string, boardId: string, extra = {}) => ({
  id, boardId, kind: "text" as const, x: 1, y: 2, width: 240, rotation: 0, content: `글 ${id}`,
  aiOptOut: false, createdAt: 1, updatedAt: 1, lastVisitedAt: 1, ...extra,
});
const board = (id: string, extra = {}) => ({
  id, name: `보드 ${id}`, isSystem: false, createdAt: 1, updatedAt: 1, lastOpenedAt: 1, ...extra,
});
const line = (id: string, a: string, b: string) => ({
  id, sourceNoteId: a, targetNoteId: b, source: "manual" as const, status: "active" as const, createdAt: 1,
});

async function writeDoc(env: Env, id: string, write: (doc: import("yjs").Doc) => void) {
  const handle = env.ydoc.openBoardDoc(id);
  await handle.whenLoaded;
  write(handle.doc);
  await handle.destroy();
}

async function readDoc(env: Env, id: string) {
  const doc = new env.Y.Doc();
  const update = await env.stored.readStoredBoardUpdate(id);
  if (update) env.Y.applyUpdate(doc, update);
  return {
    notes: env.model.readNotes(doc), lines: env.model.readConnections(doc), strokes: env.model.readStrokes(doc),
    meta: env.model.readBoard(doc),
  };
}

async function seed(env: Env) {
  await env.db.folders.bulkPut([
    { id: "f1", name: "바깥", parentFolderId: null, createdAt: 1, updatedAt: 1 },
    { id: "f2", name: "안", parentFolderId: "f1", createdAt: 1, updatedAt: 1 },
  ]);
  const b1 = board("b1", { folderId: "f2", wallMaterial: "cork" });
  await env.db.boards.bulkPut([b1, board("b2")]);
  await writeDoc(env, "b1", (doc) => {
    env.model.putBoard(doc, b1);
    env.model.putNote(doc, note("n1", "b1", { overlay: "펜", content: "![](opfs://pic.png)" }));
    env.model.putNote(doc, note("n2", "b1", { kind: "photo", attachmentRef: "opfs:photo.jpg" }));
    env.model.putConnection(doc, line("c1", "n1", "n2"));
    env.model.putStroke(doc, {
      id: "s1", boardId: "b1", points: [{ x: 1, y: 1 }], color: "red", width: "thin", createdAt: 1, updatedAt: 1,
    });
  });
  await writeDoc(env, "b2", (doc) => env.model.putNote(doc, note("n3", "b2")));
  await env.db.trash.put({ id: "t1", note: note("t1", "b1", { attachmentRef: "opfs:gone.webm" }), boardName: "보드 b1", deletedAt: 9 });
  await env.db.trashConnections.put(line("tc1", "t1", "n1"));
  await env.opfs.putBlob("pic.png", new Blob(["그림"]));
  await env.opfs.putBlob("photo.jpg", new Blob(["사진 내용"]));
  await env.opfs.putBlob("gone.webm", new Blob(["녹음"]));
}

/** 옛 주소에 요청하고 새 주소로 돌아온다. 모듈은 옛 세계의 것을 그대로 붙든다. */
async function connect(oldWorld: World, onStatus = vi.fn()) {
  const env = await enter(oldWorld);
  const source = env.source.createMoveSource(onStatus);
  const inOld = async <T,>(run: () => Promise<T>): Promise<T> => {
    const back = current;
    swap(oldWorld);
    try {
      return await run();
    } finally {
      swap(back);
    }
  };
  const request = ((op: MoveOp, args: unknown) =>
    inOld(async () => structuredClone(await source.handle(op, args)))) as MoveRequest;
  return { env, request, onStatus, inOld };
}

function swap(world: World) {
  current = world;
  globalThis.indexedDB = world.idb;
  Object.defineProperty(navigator, "storage", { value: world.opfs, configurable: true, writable: true });
}

async function dump(env: Env) {
  const boards = await env.db.boards.toArray();
  const files = await env.opfs.listBlobs();
  return {
    boards,
    folders: await env.db.folders.toArray(),
    trash: await env.db.trash.toArray(),
    trashConnections: await env.db.trashConnections.toArray(),
    docs: await Promise.all(boards.map((b) => readDoc(env, b.id))),
    files: await Promise.all(files.map(async (f) => [f.name, await (await env.opfs.getBlob(`opfs:${f.name}`))!.text()])),
  };
}

let oldWorld: World;
let newer: World;

beforeEach(async () => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => current.local.get(k) ?? null,
    setItem: (k: string, v: string) => void current.local.set(k, String(v)),
    removeItem: (k: string) => void current.local.delete(k),
  });
  oldWorld = await newWorld();
  newer = await newWorld();
  await seed(await enter(oldWorld));
});

afterEach(() => {
  vi.doUnmock("@/state/membership");
  vi.unstubAllGlobals();
});

describe("자료 옮기기", () => {
  it("모든 종류의 개수와 내용이 같고 옛 자료는 그대로다", async () => {
    const { env: old, request, onStatus, inOld } = await connect(oldWorld);
    const before = await dump(old);
    const env = await enter(newer);
    const report = await env.receive.receiveMove(request);
    expect(report.complete).toBe(true);
    expect(report.counts).toEqual({
      boards: { moved: 3, total: 3 }, cards: { moved: 3, total: 3 }, lines: { moved: 1, total: 1 },
      strokes: { moved: 1, total: 1 }, files: { moved: 3, total: 3 }, trash: { moved: 1, total: 1 },
      folders: { moved: 2, total: 2 },
    });
    const after = await dump(env);
    for (const [i, b] of before.boards.entries()) {
      const j = after.boards.findIndex((x) => x.id === b.id);
      expect(after.boards[j]).toEqual(b);
      expect(after.docs[j]).toEqual(before.docs[i]);
    }
    for (const kind of ["folders", "trash", "trashConnections", "files"] as const) {
      expect(after[kind]).toEqual(before[kind]);
    }
    // 검색과 표가 읽는 목록도 채워진다.
    expect((await env.db.notes.toArray()).map((n) => n.id).sort()).toEqual(["n1", "n2", "n3"]);
    expect(await inOld(() => dump(old))).toEqual(before);
    expect(onStatus).toHaveBeenLastCalledWith("done");
    expect(oldWorld.local.get("moss:movedTo")).toBe("https://memo.dooda.space");
  });

  it("두 번 옮겨도 늘지 않고, 새 주소에서 고치거나 지운 것을 되돌리지 않는다", async () => {
    const { request } = await connect(oldWorld);
    const env = await enter(newer);
    await env.receive.receiveMove(request);
    await writeDoc(env, "b1", (doc) => {
      env.model.updateNoteField(doc, "n1", "content", "새 주소에서 고침");
      env.model.deleteNote(doc, "n2");
    });
    await env.db.notes.delete("n2");
    await env.db.trash.delete("t1");
    await env.db.boards.delete("b2");
    await env.db.folders.delete("f2");
    await env.db.boards.update("b1", { folderId: null, name: "새 이름", serverName: "옛 이름" });
    const report = await env.receive.receiveMove(request);
    expect(report.complete).toBe(true);
    const doc = await readDoc(env, "b1");
    expect(doc.notes.map((n) => [n.id, n.content])).toEqual([["n1", "새 주소에서 고침"]]);
    expect(await env.db.trash.count()).toBe(0);
    expect(await env.db.boards.get("b2")).toBeUndefined();
    expect(await env.db.folders.get("f2")).toBeUndefined();
    expect(await env.db.boards.get("b1")).toMatchObject({ folderId: null, name: "새 이름" });
  });

  it("서버가 먼저 연 보드와 폴더에는 기기에만 있던 자리를 채운다", async () => {
    const { request } = await connect(oldWorld);
    const env = await enter(newer);
    await env.db.boards.put(board("b1", { name: "보드 b1", serverName: "보드 b1", remote: true, folderId: null }));
    await env.receive.receiveMove(request);
    expect(await env.db.boards.get("b1")).toMatchObject({ folderId: "f2", wallMaterial: "cork" });
    expect((await env.db.boards.get("b1"))?.remote).toBeUndefined();
  });

  it("서버에 못 올린 폴더 이름도 옮기고, 새 주소에서 바꾼 이름은 둔다", async () => {
    const { request } = await connect(oldWorld);
    const env = await enter(newer);
    const server = { name: "이름 없는 보드", serverName: "이름 없는 보드", createdAt: 5, updatedAt: 5 };
    await env.db.folders.bulkPut([
      { id: "f1", parentFolderId: null, ...server },
      { id: "f2", parentFolderId: "f1", ...server, name: "새로 지음" },
    ]);
    await env.receive.receiveMove(request);
    const f1 = await env.db.folders.get("f1");
    // serverName 이 비어 있어야 다음 동기화가 이 이름을 서버로 올린다.
    expect([f1?.name, f1?.serverName]).toEqual(["바깥", undefined]);
    expect((await env.db.folders.get("f2"))?.name).toBe("새로 지음");
  });

  it("중간에 끊기면 넘기지 않고, 다시 누르면 이어서 끝낸다", async () => {
    const { request } = await connect(oldWorld);
    const env = await enter(newer);
    const { MoveDisconnectedError } = await import("../protocol");
    const cut = (async (op: MoveOp, args: never) => {
      if (op === "file" && (args as { name: string }).name === "photo.jpg") throw new MoveDisconnectedError();
      return request(op, args);
    }) as MoveRequest;
    await expect(env.receive.receiveMove(cut)).rejects.toBeInstanceOf(MoveDisconnectedError);
    expect(oldWorld.local.has("moss:movedTo")).toBe(false);
    expect((await env.receive.receiveMove(request)).complete).toBe(true);
    expect(await env.db.trash.count()).toBe(1);
    expect(await env.db.trashConnections.count()).toBe(1);
  });

  it("빠진 파일이 있으면 몇 개인지 알리고 성공으로 치지 않는다", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { request, onStatus } = await connect(oldWorld);
    const env = await enter(newer);
    const lossy = (async (op: MoveOp, args: never) => {
      if (op === "file" && (args as { name: string }).name === "pic.png") throw new Error("읽기 실패");
      return request(op, args);
    }) as MoveRequest;
    const report = await env.receive.receiveMove(lossy);
    expect(report.complete).toBe(false);
    expect(report.counts.files).toEqual({ moved: 2, total: 3 });
    expect(onStatus).toHaveBeenLastCalledWith("incomplete");
    expect(oldWorld.local.has("moss:movedTo")).toBe(false);
  });

  it("옛 형식에서 바꾸지 못한 보드는 빠진 것으로 센다", async () => {
    const { request } = await connect(oldWorld);
    const env = await enter(newer);
    const broken = (async (op: MoveOp, args: never) => {
      const value = await request(op, args);
      return op === "manifest" ? { ...(value as MoveManifest), brokenBoards: ["b2"] } : value;
    }) as MoveRequest;
    const report = await env.receive.receiveMove(broken);
    expect(report.complete).toBe(false);
    expect(report.counts.boards).toEqual({ moved: 2, total: 3 });
  });

  it("옮기는 동안 옛 주소에서 고치면 다시 받아 빠뜨리지 않는다", async () => {
    const { env: old, request, inOld } = await connect(oldWorld);
    const env = await enter(newer);
    let edited = false;
    const racing = (async (op: MoveOp, args: never) => {
      if (op === "finish" && !edited) {
        edited = true;
        await inOld(() => writeDoc(old, "b2", (doc) => old.model.putNote(doc, note("late", "b2"))));
      }
      return request(op, args);
    }) as MoveRequest;
    expect((await env.receive.receiveMove(racing)).complete).toBe(true);
    expect((await readDoc(env, "b2")).notes.map((n) => n.id).sort()).toEqual(["late", "n3"]);
  });

  it("계정이 다르면 보드를 하나도 받지 않는다", async () => {
    const { env: old, request, inOld } = await connect(oldWorld);
    await inOld(() => old.storage().updateSettings({ ownerUserId: OTHER }));
    const env = await enter(newer);
    const spy = vi.fn(request);
    await expect(env.receive.receiveMove(spy as MoveRequest)).rejects.toBeInstanceOf(env.receive.MoveAccountError);
    expect(spy.mock.calls.map((c) => c[0])).toEqual(["manifest"]);
    expect(await env.db.boards.get("b1")).toBeUndefined();
  });

  it("없는 문서를 읽어도 새로 만들지 않는다", async () => {
    const env = await enter(newer);
    expect(await env.stored.readStoredBoardUpdate("nope")).toBeNull();
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain("moss-board-nope");
  });
});
