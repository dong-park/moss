/**
 * 지운 보드의 메모는 휴지통으로 간다. 되돌리기는 지우기 전과 같게 만든다.
 *
 * 실제 Dexie·Y.Doc·y-indexeddb를 거친다. 브라우저 OPFS API만 메모리로 바꾼다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace, SYSTEM_BOARD_ID, __trashIdleForTest, __resetBoardDocsForTest } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB, type Connection, type Note, type TrashEntry } from "@/state/db/schema";
import { getBlob, putBlob } from "@/state/db/opfs";
import { flushAll } from "@/state/cardPersist";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readConnections, readNotes, readStrokes } from "@/state/ydoc/model";
import { planFirstWallMove } from "@/state/share/firstWall";
import { addMemo, bootBoard, setupNavigatorStorage, sleep, teardown, waitFor, ws } from "@/components/workspace/__tests__/undoTestKit";
import { installFakeOPFS } from "./fakeOpfs";

beforeEach(() => {
  setupNavigatorStorage();
  installFakeOPFS();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await __trashIdleForTest();
  useWorkspace.setState({ pendingBoardUndo: null, pendingFolderUndo: null });
  await teardown();
});

const trashIds = async () => (await getDB().trash.toArray()).map((e) => e.id).sort();
const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));

async function docOf(boardId: string) {
  const handle = getOrOpenBoardDoc(boardId);
  await handle.whenLoaded;
  return {
    notes: byId(readNotes(handle.doc)),
    connections: byId(readConnections(handle.doc)),
    strokes: byId(readStrokes(handle.doc)),
  };
}

interface Seeded {
  board: string;
  a: string;
  b: string;
  photo: string;
  ref: string;
  frame: string;
  inFrame: string;
  line: string;
  memos: string[];
}

/** 메모 둘(잇는 선 하나), 사진, 메모판과 그 안 메모, 벽 획이 든 보드를 만들어 연 채로 둔다. */
async function seedBoard(name = "P"): Promise<Seeded> {
  const board = await bootBoard(name);
  const ref = await putBlob(`${name}.png`, new Blob(["photo-bytes"]));
  const a = addMemo(100, 100);
  const b = addMemo(900, 100);
  ws().setTitle(a, "첫 메모");
  ws().setContent(b, "둘째 본문");
  const photo = ws().addPhotoAt(100, 900, { ref, mediaType: "image/png", naturalW: 100, naturalH: 100 });
  const frame = ws().addFrameAt(2000, 2000);
  const inFrame = addMemo(2100, 2100);
  ws().resolveMembership([inFrame]);
  const line = ws().connectCards(a, "right", b, "left")!;
  ws().addWallStroke({ points: [{ x: 1, y: 2 }, { x: 30, y: 40 }], color: "red", width: "thick" });
  useWorkspace.setState({ editingId: null, selectedIds: [], expandedCardId: null });
  await waitFor(async () => !!(await getDB().connections.get(line)), "연결선 미러");
  return { board, a, b, photo, ref, frame, inFrame, line, memos: [a, b, photo, inFrame].sort() };
}

/** 새로고침 흉내 — 메모리의 되돌리기와 열린 문서가 사라지고 저장소에서 다시 읽는다. */
async function reload() {
  await flushAll();
  useWorkspace.setState({ pendingBoardUndo: null, pendingFolderUndo: null, trashCount: 0 });
  await __resetBoardDocsForTest();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], connections: [], boards: [], currentBoardId: SYSTEM_BOARD_ID });
  await useStorage.getState().init();
  await ws().loadFromStorage();
}

describe.each([
  { where: "지금 보고 있는 보드", current: true },
  { where: "다른 보드", current: false },
])("$where를 지우면", ({ current }) => {
  async function seedAndStand() {
    const s = await seedBoard();
    if (!current) await ws().setCurrentBoard(SYSTEM_BOARD_ID);
    return s;
  }

  it("메모와 사진이 휴지통에 들어가고 메모판은 들어가지 않는다", async () => {
    const s = await seedAndStand();
    await ws().removeBoardWithUndo(s.board);

    expect(ws().currentBoardId).toBe(SYSTEM_BOARD_ID);
    expect(await trashIds()).toEqual(s.memos);
    const entries = new Map((await getDB().trash.toArray()).map((e) => [e.id, e] as [string, TrashEntry]));
    expect(entries.get(s.a)).toMatchObject({ boardName: "P", note: { title: "첫 메모", boardId: s.board } });
    expect(entries.get(s.b)?.note.content).toBe("둘째 본문");
    expect(entries.get(s.photo)?.note.attachmentRef).toBe(s.ref);
    expect((await getDB().trashConnections.toArray()).map((c) => c.id)).toEqual([s.line]);
    expect(await getBlob(s.ref)).not.toBeNull();
    await waitFor(() => ws().trashCount === 4, "휴지통 개수");
  });

  it("기본 보드의 미러·문서·화면과 공유할 내용에 나타나지 않는다", async () => {
    const s = await seedAndStand();
    await ws().removeBoardWithUndo(s.board);
    ws().clearBoardUndo();
    await reload();

    expect(await getDB().notes.toArray()).toEqual([]);
    expect(ws().cards).toEqual([]);
    expect((await docOf(SYSTEM_BOARD_ID)).notes).toEqual([]);
    const plan = await planFirstWallMove();
    expect(plan.notes).toEqual([]);
    expect(plan.connections).toEqual([]);
  });

  it("되돌리면 보드·메모·연결선·벽 획·메모판 소속이 지우기 전과 같고 휴지통이 빈다", async () => {
    const s = await seedAndStand();
    await flushAll();
    const before = {
      doc: await docOf(s.board),
      board: (await getDB().boards.get(s.board))!,
      notes: byId(await getDB().notes.toArray()),
      lines: byId(await getDB().connections.toArray()),
    };
    expect(before.notes.find((n) => n.id === s.inFrame)?.frameId).toBe(s.frame);

    await ws().removeBoardWithUndo(s.board);
    await ws().undoBoardRemove();

    expect(await getDB().boards.get(s.board)).toEqual(before.board);
    const shared = ({ id, boardId, kind, content, title, frameId, attachmentRef, x, y }: Note) =>
      ({ id, boardId, kind, content, title, frameId, attachmentRef, x, y });
    expect(byId(await getDB().notes.toArray()).map(shared)).toEqual(before.notes.map(shared));
    expect(byId(await getDB().connections.toArray())).toEqual(before.lines);
    expect(await trashIds()).toEqual([]);
    expect(await getDB().trashConnections.count()).toBe(0);
    await ws().setCurrentBoard(s.board);
    expect(await docOf(s.board)).toEqual(before.doc);
    expect(ws().cards.map((c) => c.id).sort()).toEqual([...s.memos, s.frame].sort());
    expect(ws().connections.map((c) => c.id)).toEqual([s.line]);
    expect(ws().wallStrokes).toHaveLength(1);
  });

  it("되돌리기 전에 새로고침해도 휴지통에서 찾아 기본 보드에 되살리고, 다시 새로고침해도 남는다", async () => {
    const s = await seedAndStand();
    await ws().removeBoardWithUndo(s.board);
    await reload();
    expect(await trashIds()).toEqual(s.memos);

    for (const id of [s.a, s.b, s.photo]) await ws().restoreFromTrash(id);

    expect(ws().cards.map((c) => c.id).sort()).toEqual([s.a, s.b, s.photo].sort());
    expect(ws().connections.map((c) => c.id)).toEqual([s.line]);
    await reload();
    expect(ws().cards.map((c) => c.id).sort()).toEqual([s.a, s.b, s.photo].sort());
    expect(ws().connections.map((c) => c.id)).toEqual([s.line]);
    expect((await getDB().notes.get(s.a))?.boardId).toBe(SYSTEM_BOARD_ID);
    expect(await trashIds()).toEqual([s.inFrame]);
    expect(await getBlob(s.ref)).not.toBeNull();
  });
});

describe("미러가 늦거나 비었을 때", () => {
  it("막 쓴 글(미러 0.3초 전)도 휴지통 행에 남는다", async () => {
    const board = await bootBoard("P");
    const a = addMemo(0, 0);
    await flushAll();
    ws().setContent(a, "방금 쓴 글");
    await ws().removeBoardWithUndo(board);
    expect((await getDB().trash.get(a))?.note.content).toBe("방금 쓴 글");
    await sleep(400);
    expect(await getDB().notes.get(a)).toBeUndefined();
  });

  it("미러에 없고 보드 문서에만 있는 메모도 휴지통에 들어간다", async () => {
    const s = await seedBoard();
    await ws().setCurrentBoard(SYSTEM_BOARD_ID);
    await flushAll();
    await getDB().notes.clear();
    await ws().removeBoardWithUndo(s.board);
    expect(await trashIds()).toEqual(s.memos);
  });

  it("다른 보드로 옮겨 간 메모는 옛 보드 문서에 남아 있어도 휴지통에 넣지 않는다", async () => {
    const s = await seedBoard();
    await ws().setCurrentBoard(SYSTEM_BOARD_ID);
    await flushAll();
    await getDB().notes.update(s.a, { boardId: "elsewhere" });
    await ws().removeBoardWithUndo(s.board);
    expect(await trashIds()).toEqual(s.memos.filter((id) => id !== s.a));
    expect((await getDB().notes.get(s.a))?.boardId).toBe("elsewhere");
  });

  it("빈 글상자는 휴지통에 쌓지 않는다", async () => {
    const board = await bootBoard("P");
    addMemo(0, 0, "textbox");
    await flushAll();
    await ws().removeBoardWithUndo(board);
    expect(await trashIds()).toEqual([]);
  });
});

describe("되돌리기 기간 안의 다른 동작", () => {
  it("휴지통에서 먼저 되살린 메모는 되돌려도 두 보드에 생기지 않는다", async () => {
    const s = await seedBoard();
    await ws().removeBoardWithUndo(s.board);
    await ws().restoreFromTrash(s.a);
    await ws().undoBoardRemove();

    expect((await getDB().notes.get(s.a))?.boardId).toBe(SYSTEM_BOARD_ID);
    expect((await docOf(s.board)).notes.map((n) => n.id)).not.toContain(s.a);
    expect((await docOf(SYSTEM_BOARD_ID)).notes.map((n) => n.id)).toContain(s.a);
    expect((await getDB().notes.get(s.b))?.boardId).toBe(s.board);
  });

  it("영구 삭제한 메모는 되돌려도 돌아오지 않는다", async () => {
    const s = await seedBoard();
    await ws().removeBoardWithUndo(s.board);
    await useStorage.getState().purgeTrash([s.b]);
    await ws().undoBoardRemove();
    expect((await docOf(s.board)).notes.map((n) => n.id)).not.toContain(s.b);
    expect(await getDB().notes.get(s.b)).toBeUndefined();
  });

  it("되돌린 뒤 같은 보드를 다시 지워도 앞 타이머가 새 되돌리기를 끊지 않는다", async () => {
    const s = await seedBoard();
    const timers = vi.spyOn(globalThis, "setTimeout");
    await ws().removeBoardWithUndo(s.board);
    const first = timers.mock.calls.filter((c) => c[1] === 5000).at(-1)![0] as () => void;
    timers.mockRestore();
    await ws().undoBoardRemove();
    await sleep(5);
    await ws().removeBoardWithUndo(s.board);
    first();
    expect(ws().pendingBoardUndo?.board.id).toBe(s.board);
  });
});

describe("메모판 배경 파일", () => {
  async function withBackground() {
    const s = await seedBoard();
    const bg = await putBlob("bg.png", new Blob(["bg"]));
    ws().setFrameBackground(s.frame, { ref: bg, mediaType: "image/png", w: 800, h: 800 });
    await flushAll();
    return { ...s, bg };
  }

  it("보던 보드를 지웠다 되돌리면 배경이 남는다", async () => {
    const s = await withBackground();
    await ws().removeBoardWithUndo(s.board);
    await __trashIdleForTest();
    await ws().setCurrentBoard(await ws().createBoard("딴 데"));
    await __trashIdleForTest();
    await ws().undoBoardRemove();
    await ws().setCurrentBoard(s.board);
    expect(ws().cards.find((c) => c.id === s.frame)?.attachmentRef).toBe(s.bg);
    expect(await getBlob(s.bg)).not.toBeNull();
  });

  it("되돌리기 기간이 끝나면 배경만 지우고 휴지통 사진은 남긴다", async () => {
    const s = await withBackground();
    await ws().removeBoardWithUndo(s.board);
    await __trashIdleForTest();
    ws().clearBoardUndo();
    await __trashIdleForTest();
    expect(await getBlob(s.bg)).toBeNull();
    expect(await getBlob(s.ref)).not.toBeNull();
  });
});

describe("보드를 함께 지우는 다른 길", () => {
  it("되돌리기 없는 removeBoard(브리지 boards.delete)도 메모를 휴지통에 넣는다", async () => {
    const s = await seedBoard();
    await ws().removeBoard(s.board);
    expect(await trashIds()).toEqual(s.memos);
    expect(await getDB().notes.toArray()).toEqual([]);
  });

  it("폴더를 지우면 안 보드의 메모가 휴지통에 들어가고, 확정돼도 사진이 남는다", async () => {
    const s = await seedBoard();
    const folder = await ws().createFolder("F");
    await ws().moveBoardToFolder(s.board, folder);
    await ws().removeFolderWithUndo(folder);
    expect(await trashIds()).toEqual(s.memos);
    ws().clearFolderUndo();
    await __trashIdleForTest();
    expect(await getBlob(s.ref)).not.toBeNull();
    await reload();
    await ws().restoreFromTrash(s.photo);
    expect(ws().cards.map((c) => c.id)).toEqual([s.photo]);
  });

  it("폴더를 되돌리면 메모·연결선·판 소속이 돌아오고 휴지통이 빈다", async () => {
    const s = await seedBoard();
    const folder = await ws().createFolder("F");
    await ws().moveBoardToFolder(s.board, folder);
    await flushAll();
    const before = await docOf(s.board);
    await ws().removeFolderWithUndo(folder);
    await ws().undoFolderRemove();
    expect(await trashIds()).toEqual([]);
    expect(await getDB().trashConnections.count()).toBe(0);
    expect((await getDB().notes.get(s.inFrame))?.frameId).toBe(s.frame);
    expect((await getDB().connections.toArray()).map((c: Connection) => c.id)).toEqual([s.line]);
    expect(await docOf(s.board)).toEqual(before);
  });
});
