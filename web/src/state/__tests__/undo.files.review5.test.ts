/**
 * cmd-z-undo 웨이브 5 코드 리뷰 회귀 — 사진 파일은 무엇이든 그 파일을 가리키는 동안 지우지 않는다.
 *
 * W5-1: 함을 지운 뒤 5초 되돌리기를 기다리는 스냅샷이 가리키는 파일을 청소가 지웠다(파일 규칙 5번).
 *       finder-folders N9 뒤로는 파일함 대신 Finder 폴더 지우기의 되돌리기 스냅샷으로 같은 규칙을 본다.
 * W5-2: 사진 카드를 만든 같은 틱에 다른 보드로 옮기면 미러 행이 kind "text", ref 없음이 됐다.
 * 대조군 R1~R13: 판 삭제 한 사이클과 청소 시점마다 기대한 파일만 지운다.
 *
 * purgeAttachments·deleteBlob·putBlob·getBlob은 실제 함수다. 브라우저 OPFS API만 메모리로 바꾼다.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useWorkspace, __trashIdleForTest } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB } from "@/state/db/schema";
import { getBlob, putBlob } from "@/state/db/opfs";
import { flushAll } from "@/state/cardPersist";
import { readFrameContent } from "@/state/frameContent";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readNote as readNoteIn } from "@/state/ydoc/model";
import {
  addMemo,
  bootBoard,
  card,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  sleep,
  teardown,
  um,
  waitFor,
  ws,
} from "@/components/workspace/__tests__/undoTestKit";
import { installFakeOPFS } from "./fakeOpfs";

let removed: string[] = [];
beforeEach(() => {
  setupNavigatorStorage();
  removed = installFakeOPFS().removed;
});
afterEach(async () => {
  await __trashIdleForTest();
  await teardown();
});

const A = "opfs:a.png";
const B = "opfs:b.png";
const P = "opfs:p.png";
const idle = () => __trashIdleForTest();
const mirror = (id: string) => getDB().notes.get(id);
const settle = async () => {
  await idle();
  await sleep(50);
  await idle();
};

function photoIn(x: number, y: number, ref: string): string {
  const id = ws().addPhotoAt(x, y, { ref, mediaType: "image/png", naturalW: 100, naturalH: 100 });
  useWorkspace.setState({ editingId: null, selectedIds: [] });
  return id;
}

/** V 옆 캔버스 S 를 폴더 F 에 두고, S 에 사진 P(파일 R)를 만든 뒤 V 로 돌아온다. */
async function photoInFolder(name: string) {
  const v = await bootBoard("V");
  const w = await ws().createBoard("W");
  const s = await ws().createBoard("S");
  const folder = await ws().createFolder("F");
  await ws().moveBoardToFolder(s, folder);
  const R = await putBlob(name, new Blob(["photo-bytes"]));
  await readyCheck(s);
  const p = photoIn(100, 100, R);
  await waitFor(async () => (await mirror(p))?.attachmentRef === R, "P mirror");
  await ws().setCurrentBoard(v);
  await idle();
  expect(await getBlob(R)).not.toBeNull(); // S 미러 행이 쥔다
  return { v, w, s, folder, R, p };
}

const deleteFolder = async (folder: string) => {
  await ws().removeFolderWithUndo(folder);
  expect(ws().pendingFolderUndo).not.toBeNull();
};

const photo = (ref: string, w = 800, h = 800) => ({ ref, mediaType: "image/png", w, h });
function frameWith(ref: string, x = 0, y = 0) {
  const f = ws().addFrameAt(x, y);
  ws().setFrameBackground(f, photo(ref));
  useWorkspace.setState({ editingId: null, selectedIds: [] });
  return f;
}

describe("W5-1 폴더 삭제 5초 되돌리기 동안 그 안 캔버스의 사진 파일을 지우지 않는다", () => {
  it("1: 폴더를 지운 뒤 cmd+z, 토스트 되돌리기 — 안 캔버스 P의 사진 파일이 남는다", async () => {
    const { s, folder, R, p } = await photoInFolder("p1.png");
    await deleteFolder(folder);
    pressUndo(); // 사용자는 cmd+z부터 누른다 — 폴더 삭제는 기록 밖이다
    await settle();
    expect(await getBlob(R)).not.toBeNull();
    await ws().undoFolderRemove(); // 토스트의 되돌리기
    expect((await mirror(p))?.attachmentRef).toBe(R);
    await ws().setCurrentBoard(s);
    await idle();
    expect(card(p).attachmentRef).toBe(R);
    expect(await getBlob(R)).not.toBeNull();
    expect(removed).not.toContain(R);
  });

  it("2: 폴더를 지운 뒤 다른 보드로 갔다가 토스트 되돌리기 — 사진 파일이 남는다", async () => {
    const { w, s, folder, R, p } = await photoInFolder("p2.png");
    await deleteFolder(folder);
    await ws().setCurrentBoard(w);
    await settle();
    await ws().undoFolderRemove();
    expect((await mirror(p))?.attachmentRef).toBe(R);
    await ws().setCurrentBoard(s);
    await idle();
    expect(card(p).attachmentRef).toBe(R);
    expect(await getBlob(R)).not.toBeNull();
  });

  it("3: 폴더 지우기가 도는 동안 누른 cmd+z도 그 파일을 지우지 않는다", async () => {
    const { folder, R, p } = await photoInFolder("p3.png");
    const removing = ws().removeFolderWithUndo(folder);
    pressUndo(); // 스냅샷이 서기 전 — 미러 행이 사라지는 틈
    await removing;
    await settle();
    await ws().undoFolderRemove();
    expect((await mirror(p))?.attachmentRef).toBe(R);
    expect(await getBlob(R)).not.toBeNull();
  });

  it("4: 삭제가 확정돼도 휴지통 메모의 파일은 남고, 영구 삭제하면 지운다(누수 없음)", async () => {
    const { folder, R, p } = await photoInFolder("p4.png");
    await deleteFolder(folder);
    await settle();
    expect(await getBlob(R)).not.toBeNull();
    ws().clearFolderUndo();
    await settle();
    expect(await getBlob(R)).not.toBeNull(); // 지운 보드의 메모는 휴지통에 있다
    await useStorage.getState().purgeTrash([p]);
    expect(await getBlob(R)).toBeNull();
    expect(removed).toEqual([R]);
  });

  it("5: 둘째 폴더를 지워 첫 스냅샷이 확정돼도 파일 규칙을 따른다 — 휴지통 사진은 남고 판 배경은 지운다", async () => {
    const { v, s, folder, R, p } = await photoInFolder("p5.png");
    const BG = await putBlob("bg5.png", new Blob(["bg"]));
    await ws().setCurrentBoard(s);
    await idle();
    const f = frameWith(BG, 2000, 2000);
    await waitFor(async () => (await mirror(f))?.attachmentRef === BG, "판 배경 mirror");
    await ws().setCurrentBoard(v);
    const second = await ws().createFolder("F2");
    await deleteFolder(folder);
    await settle();
    expect(await getBlob(R)).not.toBeNull();
    const first = ws().pendingFolderUndo;
    await ws().removeFolderWithUndo(second);
    expect(ws().pendingFolderUndo).not.toBe(first);
    await settle();
    expect(await getBlob(BG)).toBeNull(); // 판은 휴지통에 가지 않는다
    expect(await getBlob(R)).not.toBeNull();
    await useStorage.getState().purgeTrash([p]);
    expect(await getBlob(R)).toBeNull();
  });
});

describe("W5-1 대조: 폴더를 지우지 않으면", () => {
  it("0: 안 캔버스 S의 사진은 V를 떠나도 파일이 남는다(미러 행이 가리킨다)", async () => {
    const { w, s, R, p } = await photoInFolder("p0.png");
    await ws().setCurrentBoard(w);
    await settle();
    await ws().setCurrentBoard(s);
    await idle();
    expect(card(p).attachmentRef).toBe(R);
    expect(await getBlob(R)).not.toBeNull();
  });
});

describe("W5-2 만든 직후 다른 보드로 옮긴 사진", () => {
  it.each([
    ["W를 거쳐", true, 0],
    ["Q로 바로", false, 0],
    ["W 1틱", true, 1],
    ["W 5ms", true, 5],
    ["W 30ms", true, 30],
  ])("P를 만들고 바로 새 캔버스 Q로 올려 V를 떠난 뒤(%s) Q를 열면 사진 파일이 남는다", async (_l, viaW, gap) => {
    const v = await bootBoard("V");
    const w = await ws().createBoard("W");
    await ws().setCurrentBoard(v);
    const R = await putBlob("m.png", new Blob(["photo-bytes"]));
    await readyCheck(v);
    const p = photoIn(100, 100, R);
    if (gap === 1) await new Promise((r) => setImmediate(r));
    else if (gap) await sleep(gap as number);
    const q = await ws().promoteCardToNewBoard(p, "Q"); // finder-folders N9: 남은 크로스보드 이동
    const row = await mirror(p);
    expect(row?.kind).toBe("photo");
    expect(row?.boardId).toBe(q);
    expect(row?.attachmentRef).toBe(R);
    if (viaW) {
      await ws().setCurrentBoard(w);
      await idle();
    }
    await ws().setCurrentBoard(q);
    await idle();
    expect(card(p).attachmentRef).toBe(R);
    expect(await getBlob(R)).not.toBeNull();
  });

  it("R8 같은 틱에 만들고 옮긴 뒤 떠나도 파일이 남는다", async () => {
    const r = await raceCase(0);
    expect(r.mirror?.kind).toBe("photo");
    expect(r.mirror?.attachmentRef).toBe(P);
    expect(r.inQ).toBe(P);
    expect(r.removed).not.toContain(P);
  });

  it("R9 50ms 뒤 옮겨도 파일이 남는다", async () => {
    const r = await raceCase(50);
    expect(r.removed).not.toContain(P);
  });

  it("같은 틱에 새 보드로 올려도 미러 행이 사진이고 새 보드를 가리킨다", async () => {
    const v = await bootBoard("V");
    await readyCheck(v);
    const p = photoIn(100, 100, P);
    const nb = await ws().promoteCardToNewBoard(p, "N");
    const row = await mirror(p);
    expect(row?.kind).toBe("photo");
    expect(row?.boardId).toBe(nb);
    expect(row?.attachmentRef).toBe(P);
  });
});

async function raceCase(gapMs: number) {
  const v = await bootBoard("V");
  const w = await ws().createBoard("W");
  await ws().setCurrentBoard(v);
  await readyCheck(v);
  const p = ws().addPhotoAt(100, 100, { ref: P, mediaType: "image/png", naturalW: 10, naturalH: 10 });
  if (gapMs > 0) await sleep(gapMs);
  const q = await ws().promoteCardToNewBoard(p, "Q");
  await ws().setCurrentBoard(w);
  await settle();
  const qd = getOrOpenBoardDoc(q);
  await qd.whenLoaded;
  return {
    removed: [...removed],
    mirror: await mirror(p),
    inQ: readNoteIn(qd.doc, p)?.attachmentRef,
  };
}

describe("대조 R1~R2 판 삭제", () => {
  it("R1 지우기·되돌리기·다시 실행·되돌리기가 판·배경·소속을 지키고 한 단계씩이다", async () => {
    const v = await bootBoard("V");
    const f = frameWith(A);
    ws().resizeFrame(f, { width: 1000, height: 1000 });
    const m1 = addMemo(100, 100);
    ws().resolveMembership([m1]);
    expect(card(m1).frameId).toBe(f);
    await readyCheck(v);
    ws().deleteFrame(f);
    expect(um().undoStack.length).toBe(1);
    pressUndo();
    await idle();
    expect(note(f)?.attachmentRef).toBe(A);
    expect(note(m1)?.frameId).toBe(f);
    pressUndo(true);
    await idle();
    expect(note(f)).toBeUndefined();
    expect(note(m1)?.frameId).toBeUndefined();
    expect(card(m1).frameId).toBeUndefined();
    pressUndo();
    await idle();
    expect(note(f)?.attachmentRef).toBe(A);
    expect(card(f).attachmentRef).toBe(A);
    expect(card(m1).frameId).toBe(f);
    expect(um().undoStack.length).toBe(0);
    expect(um().redoStack.length).toBe(1);
    await sleep(400);
    await flushAll();
    await idle();
    expect((await mirror(f))?.attachmentRef).toBe(A);
    expect((await mirror(m1))?.frameId).toBe(f);
    expect(removed).toEqual([]);
  });

  it("R2 판 둘을 한 번에 지우면 한 단계, 되돌리면 배경 둘, 보드를 떠나도 안 지운다", async () => {
    const v = await bootBoard("V");
    const q = await ws().createBoard("Q");
    await ws().setCurrentBoard(v);
    const f1 = frameWith(A, 0, 0);
    const f2 = frameWith(B, 2000, 0);
    await readyCheck(v);
    ws().removeSelected([f1, f2]);
    expect(um().undoStack.length).toBe(1);
    pressUndo();
    await idle();
    expect(note(f1)?.attachmentRef).toBe(A);
    expect(note(f2)?.attachmentRef).toBe(B);
    await ws().setCurrentBoard(q);
    await settle();
    expect(removed).toEqual([]);
  });
});

describe("대조 R3 배경 교체 크기", () => {
  it("R3 A(800x800)를 B(800x200)로 바꾸면 판이 줄고, 되돌리기 한 번이 배경·높이·소속을 되살린다", async () => {
    const v = await bootBoard("V");
    const f = frameWith(A);
    ws().resizeFrame(f, { width: 1000, height: 1000 });
    const h0 = card(f).height;
    const m = addMemo(card(f).x + 100, card(f).y + 600);
    ws().resolveMembership([m]);
    expect(card(m).frameId).toBe(f);
    await readyCheck(v);
    ws().setFrameBackground(f, photo(B, 800, 200));
    const h1 = card(f).height;
    expect(h1!).toBeLessThan(h0!);
    const after = card(m).frameId;
    await sleep(50);
    expect(um().undoStack.length).toBe(1);
    pressUndo();
    await idle();
    expect(note(f)?.attachmentRef).toBe(A);
    expect(card(f).height).toBe(h0);
    expect(readFrameContent(card(f).content).bg).toEqual({ w: 800, h: 800 });
    expect(card(m).frameId).toBe(f);
    pressUndo(true);
    await idle();
    expect(note(f)?.attachmentRef).toBe(B);
    expect(card(f).height).toBe(h1);
    expect(card(m).frameId).toBe(after);
  });
});

describe("대조 R4~R7 보드를 떠날 때", () => {
  it("R4 A를 B로 바꾸고 되돌린 뒤 바로 떠나면 B만 지운다", async () => {
    const v = await bootBoard("V");
    const q = await ws().createBoard("Q");
    await ws().setCurrentBoard(v);
    const f = frameWith(A);
    await readyCheck(v);
    ws().setFrameBackground(f, photo(B));
    pressUndo();
    await ws().setCurrentBoard(q);
    await idle();
    expect(removed).toEqual([B]);
    expect((await mirror(f))?.attachmentRef).toBe(A);
  });

  it("R5 판을 지우고 떠나면 A를 지운다(누수 없음)", async () => {
    const v = await bootBoard("V");
    const q = await ws().createBoard("Q");
    await ws().setCurrentBoard(v);
    const f = frameWith(A);
    await readyCheck(v);
    ws().deleteFrame(f);
    await ws().setCurrentBoard(q);
    await idle();
    expect(removed).toEqual([A]);
  });

  it("R6 사진 만들기를 되돌리고 떠나면 P를 지운다(누수 없음)", async () => {
    const v = await bootBoard("V");
    const q = await ws().createBoard("Q");
    await ws().setCurrentBoard(v);
    await readyCheck(v);
    const p = ws().addPhotoAt(100, 100, { ref: P, mediaType: "image/png", naturalW: 10, naturalH: 10 });
    useWorkspace.setState({ editingId: null, selectedIds: [] });
    await sleep(50);
    pressUndo();
    await idle();
    expect(note(p)).toBeUndefined();
    await ws().setCurrentBoard(q);
    await idle();
    expect(removed).toEqual([P]);
  });

  it("R7 판을 새 캔버스 Q로 올려 V를 떠나면 B는 남고(Q 미러) A는 지운다", async () => {
    const v = await bootBoard("V");
    const f = frameWith(A);
    await readyCheck(v);
    ws().setFrameBackground(f, photo(B));
    await sleep(400);
    await flushAll();
    await ws().promoteCardToNewBoard(f, "Q");
    await idle();
    expect(removed).toEqual([A]);
    expect(useStorage.getState().initialized).toBe(true);
  });
});

describe("대조 R12~R13 T18 첫째·둘째", () => {
  it("R12 깊이 상한이 A→B 단계를 밀어내면 A만 지운다", async () => {
    const v = await bootBoard("V");
    const f = frameWith(A);
    const m = addMemo(3000, 3000);
    await readyCheck(v);
    ws().setFrameBackground(f, photo(B));
    for (let i = 0; i < 100; i++) {
      ws().moveCard(m, 4000 + i, 3000);
      ws().commitMove([m]);
    }
    expect(um().undoStack.length).toBe(100);
    await idle();
    expect(removed).toEqual([A]);
  });

  it("R13 A→B를 되돌린 뒤 새 동작으로 다시 실행을 버리면 B만 지운다", async () => {
    const v = await bootBoard("V");
    const f = frameWith(A);
    const m = addMemo(3000, 3000);
    await readyCheck(v);
    ws().setFrameBackground(f, photo(B));
    pressUndo();
    ws().moveCard(m, 4000, 3000);
    ws().commitMove([m]);
    await idle();
    expect(removed).toEqual([B]);
    expect(note(f)?.attachmentRef).toBe(A);
  });
});
