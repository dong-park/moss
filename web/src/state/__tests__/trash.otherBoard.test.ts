/**
 * FEAT-trash AC-5 — 다른 보드에서 복구를 눌러도 메모가 원래 보드의 문서로 돌아간다.
 * 문서가 원본이고 Dexie는 사본이라, 판정은 모두 보드 문서를 디스크에서 다시 열어 한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace, __resetBoardDocsForTest, __trashIdleForTest } from "@/state/workspace";
import { getDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { useToasts } from "@/state/notifications";
import { useShare } from "@/state/share";
import { resetShareStore } from "@/state/share/store";
import { useStorage } from "@/state/storage";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readConnections, readNote, readNotes, updateNoteField } from "@/state/ydoc/model";
import { UNTRACKED_ORIGIN } from "@/state/ydoc/origin";
import {
  addMemo,
  bootBoard,
  card,
  doc,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  teardown,
  um,
  waitFor,
  ws,
} from "@/components/workspace/__tests__/undoTestKit";

beforeEach(() => {
  setupNavigatorStorage();
  useToasts.getState().clear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await __trashIdleForTest();
  resetShareStore();
  await teardown();
});

const trashIds = async () => (await getDB().trash.toArray()).map((e) => e.id).sort();
const toastTitles = () => useToasts.getState().toasts.map((x) => x.title);

/** B를 만들어 채우고 지운 뒤 A로 옮겨 온다. */
async function onOtherBoard(fill: () => string[], name = "여행"): Promise<{ b: string; a: string; ids: string[] }> {
  const b = await bootBoard(name);
  const ids = fill();
  await flushAll();
  // connectCards의 저장은 늦게 나간다 — 문서와 미러에 닿은 뒤에 지운다.
  const lines = ws().connections.length;
  await waitFor(async () => readConnections(doc()).length === lines && (await getDB().connections.count()) === lines, "연결선");
  ws().removeSelected(ids);
  await waitFor(async () => (await getDB().trash.count()) >= ids.length, "휴지통");
  await __trashIdleForTest();
  const a = await ws().createBoard("지금 보드");
  await readyCheck(a);
  return { a, b, ids };
}

/** 메모리의 문서를 모두 닫고 디스크에서 다시 읽는다 — 새로고침과 같다. */
async function fromDisk(boardId: string) {
  await __trashIdleForTest();
  await __resetBoardDocsForTest();
  const handle = getOrOpenBoardDoc(boardId);
  await handle.whenLoaded;
  return { notes: readNotes(handle.doc), connections: readConnections(handle.doc), note: (id: string) => readNote(handle.doc, id) };
}

/** 보드 문서의 디스크 쓰기만 실패시킨다. */
function breakDocWrites() {
  const real = IDBDatabase.prototype.transaction;
  return vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, names, mode, options) {
    if (names === "updates" && mode === "readwrite") throw new Error("disk full");
    return real.call(this, names, mode, options);
  });
}

describe("다른 보드에서 누른 복구", () => {
  it("원래 보드 문서의 원래 자리로 돌아가고, 다시 열어도 있다", async () => {
    const { a, b, ids } = await onOtherBoard(() => [addMemo(300, 200)]);
    const at = (await getDB().trash.get(ids[0]))!.note;

    await ws().restoreFromTrash(ids[0]);

    expect(await trashIds()).toEqual([]);
    expect(ws().currentBoardId).toBe(a);
    expect(ws().cards).toEqual([]);
    expect((await fromDisk(b)).note(ids[0])).toMatchObject({ x: at.x, y: at.y, boardId: b });
    await ws().setCurrentBoard(b);
    expect(card(ids[0])).toMatchObject({ x: at.x, y: at.y });
    expect(toastTitles()).toEqual(["「여행」에 돌려놨어요"]);
  });

  it("지금 보드의 ⌘Z 기록에 섞이지 않는다", async () => {
    const { ids } = await onOtherBoard(() => [addMemo(0, 0), addMemo(400, 0)]);
    await ws().restoreFromTrash(ids[0]);
    await ws().restoreFromTrash(ids[1]);
    expect(um().undoStack.length).toBe(0);
    pressUndo();
    await __trashIdleForTest();
    expect(await trashIds()).toEqual([]);
  });

  it("연결선과 붙은 스티커도 원래 보드 문서로 함께 돌아간다", async () => {
    let sticker = "";
    let line = "";
    const { b, ids } = await onOtherBoard(() => {
      const m = addMemo(100, 100);
      const n = addMemo(600, 100);
      sticker = ws().addStickerAt(150, 150, "😍");
      expect(card(sticker).stickerOn).toBe(m);
      line = ws().connectCards(m, "right", n, "left")!;
      return [m, n];
    });
    const was = (await getDB().trash.get(sticker))!.note;
    await ws().restoreFromTrash(ids[0]);
    await ws().restoreFromTrash(ids[1]);

    expect(await trashIds()).toEqual([]);
    expect(await getDB().trashConnections.count()).toBe(0);
    const disk = await fromDisk(b);
    expect(disk.notes.map((n) => n.id).sort()).toEqual([...ids, sticker].sort());
    expect(disk.note(sticker)).toMatchObject({ x: was.x, y: was.y, stickerOn: ids[0] });
    expect(disk.connections.map((c) => c.id)).toEqual([line]);
  });

  it("스티커만 되살렸는데 그 보드에 붙었던 카드가 없으면 벽 스티커로 돌아간다", async () => {
    let sticker = "";
    const { b } = await onOtherBoard(() => {
      const m = addMemo(100, 100);
      sticker = ws().addStickerAt(150, 150, "😍");
      return [m];
    });
    await ws().restoreFromTrash(sticker);
    const back = (await fromDisk(b)).note(sticker);
    expect(back).toBeDefined();
    expect(back!.stickerOn).toBeUndefined();
  });

  it("문서 쓰기가 실패하면 휴지통에 그대로 남고, 다시 누르면 돌아간다", async () => {
    let sticker = "";
    const { b, ids } = await onOtherBoard(() => {
      const m = addMemo(100, 100);
      const n = addMemo(600, 100);
      sticker = ws().addStickerAt(150, 150, "😍");
      ws().connectCards(m, "right", n, "left");
      return [m, n];
    });
    const all = [...ids, sticker].sort();
    const broken = breakDocWrites();
    await expect(ws().restoreFromTrash(ids[0])).rejects.toThrow();

    expect(await trashIds()).toEqual(all);
    expect(await getDB().trashConnections.count()).toBe(1);
    expect(await getDB().notes.bulkGet(all)).toEqual([undefined, undefined, undefined]);
    expect(toastTitles()).toEqual([]);
    // 메모리의 문서에도 남기지 않는다 — 나중에 저장이 풀려도 휴지통과 보드에 함께 있지 않다.
    expect(readNotes(getOrOpenBoardDoc(b).doc)).toEqual([]);

    broken.mockRestore();
    await ws().restoreFromTrash(ids[0]);
    expect(await trashIds()).toEqual([ids[1]]);
    expect((await fromDisk(b)).notes.map((n) => n.id).sort()).toEqual([ids[0], sticker].sort());
  });

  it("보드 문서에 이미 있는 메모는 휴지통의 옛 값으로 덮지 않는다", async () => {
    const { b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    const entry = (await getDB().trash.get(ids[0]))!;
    await ws().restoreFromTrash(ids[0]);
    const handle = getOrOpenBoardDoc(b);
    await handle.whenLoaded;
    updateNoteField(handle.doc, ids[0], "content", "그새 고친 글", UNTRACKED_ORIGIN);
    await getDB().trash.put(entry);

    await ws().restoreFromTrash(ids[0]);
    expect((await getDB().notes.get(ids[0]))?.content).toBe("그새 고친 글");
    expect((await fromDisk(b)).note(ids[0])?.content).toBe("그새 고친 글");
  });

  it("되살리는 도중 그 보드로 옮겨 가도 메모가 보인다", async () => {
    const { b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    const restoring = ws().restoreFromTrash(ids[0]);
    await ws().setCurrentBoard(b);
    await restoring;
    expect(ws().cards.map((c) => c.id)).toEqual(ids);
  });

  it("쓸 수 없는 보드면 되살리지 않고 알린다", async () => {
    const { b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    useShare.setState({ byBoard: { [b]: { status: "revoked", inviteToken: null } } });
    await ws().restoreFromTrash(ids[0]);
    expect(await trashIds()).toEqual(ids);
    expect(toastTitles()).toEqual(["보기 권한만 있는 보드예요"]);
  });

  it("이름 없는 보드도 이름으로 알린다", async () => {
    const { b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    useWorkspace.setState((s) => ({ boards: s.boards.map((x) => (x.id === b ? { ...x, name: "" } : x)) }));
    await ws().restoreFromTrash(ids[0]);
    expect(toastTitles()).toEqual(["「이름 없는 보드」에 돌려놨어요"]);
  });
});

describe("지금 보드로 오는 복구는 그대로다", () => {
  it("끌어 놓으면 지금 보드의 그 자리에 오고 안내가 없다", async () => {
    const { a, b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    await ws().restoreFromTrash(ids[0], { x: 500, y: 400 });
    expect(ws().cards.map((c) => c.id)).toEqual(ids);
    expect(toastTitles()).toEqual([]);
    expect((await fromDisk(a)).note(ids[0])).toBeDefined();
    expect((await fromDisk(b)).notes).toEqual([]);
  });

  it("되살리는 도중 다른 보드로 떠나도 원래 보드 문서에 남고 다른 보드에는 안 보인다", async () => {
    const { a, b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    await ws().setCurrentBoard(b);
    const restoring = ws().restoreFromTrash(ids[0]);
    await ws().setCurrentBoard(a);
    await restoring;
    expect(ws().cards).toEqual([]);
    expect((await fromDisk(b)).note(ids[0])).toBeDefined();
  });

  it("원래 보드가 지워졌으면 지금 보드에 오고 안내가 없다", async () => {
    const { a, b, ids } = await onOtherBoard(() => [addMemo(0, 0)]);
    await ws().removeBoard(b);
    await ws().restoreFromTrash(ids[0]);
    expect(ws().cards.map((c) => c.id)).toEqual(ids);
    expect(toastTitles()).toEqual([]);
    expect((await fromDisk(a)).note(ids[0])).toBeDefined();
  });
});

it("표 보기의 되돌리기도 다른 보드 문서에 메모를 쓴다", async () => {
  const { b, ids } = await onOtherBoard(() => [addMemo(0, 0), addMemo(400, 0)]);
  for (const id of ids) {
    await useStorage.getState().restoreNote(id, { boardId: null, x: 0, y: 0 }, { origin: UNTRACKED_ORIGIN });
  }
  expect((await fromDisk(b)).notes.map((n) => n.id).sort()).toEqual([...ids].sort());
  expect((await fromDisk(SYSTEM_BOARD_ID)).notes).toEqual([]);
});
