/**
 * spec 210 — 스티커 카드의 저장·돌리기·크기·휴지통·되돌리기·공유 벽.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { useWorkspace, __resetBoardDocsForTest, __trashIdleForTest } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { readNote } from "@/state/ydoc/model";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";
import { applyCardResize, resizeFromHandle } from "@/components/workspace/cardSizing";
import {
  bootBoard,
  doc,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  sleep,
  teardown,
  waitFor,
  ws,
} from "@/components/workspace/__tests__/undoTestKit";

beforeEach(() => setupNavigatorStorage());
afterEach(async () => {
  await __trashIdleForTest();
  await teardown();
});

const card = (id: string) => ws().cards.find((c) => c.id === id);

async function reload(boardId: string) {
  await __trashIdleForTest();
  await flushAll();
  await sleep(50);
  await __resetBoardDocsForTest();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], connections: [], selectedIds: [], editingId: null, currentBoardId: boardId });
  await useStorage.getState().init();
  await ws().loadFromStorage();
  expect(ws().currentBoardId).toBe(boardId);
}

function peer(): Y.Doc {
  const d = new Y.Doc();
  Y.applyUpdate(d, Y.encodeStateAsUpdate(doc()));
  return d;
}
const pushFrom = (d: Y.Doc) =>
  Y.applyUpdate(doc(), Y.encodeStateAsUpdate(d, Y.encodeStateVector(doc())), "remote-peer");
const pullInto = (d: Y.Doc) =>
  Y.applyUpdate(d, Y.encodeStateAsUpdate(doc(), Y.encodeStateVector(d)), "remote-peer");

describe("스티커 카드", () => {
  it("가운데 좌표로 96px 스티커를 만들고 −8°~8°로 기운다. 문서에 kind·content가 그대로 간다", async () => {
    await bootBoard();
    const id = ws().addStickerAt(500, 300, "👍");
    const c = card(id)!;
    expect(c).toMatchObject({ kind: "sticker", content: "👍", x: 452, y: 252, width: 96, height: 96 });
    expect(Math.abs(c.rotation ?? 0)).toBeLessThanOrEqual(8);
    await flushAll();
    expect(note(id)).toMatchObject({ kind: "sticker", content: "👍", width: 96 });
  });

  it("돌린 각도는 ±10°에 묶이지 않고 새로고침 뒤에도 남는다", async () => {
    const p = await bootBoard();
    const id = ws().addStickerAt(0, 0, "⭐");
    ws().setCardRotation(id, 137.5);
    expect(card(id)!.rotation).toBe(137.5);
    ws().setCardRotation(id, 200);
    expect(card(id)!.rotation).toBe(-160);
    await reload(p);
    expect(card(id)!.rotation).toBe(-160);
    expect(card(id)!.kind).toBe("sticker");
  });

  it("사진의 큰 각도도 새로고침 뒤에 남는다", async () => {
    const p = await bootBoard();
    const id = ws().addPhotoAt(0, 0, { ref: "r", mediaType: "image/png", naturalW: 300, naturalH: 200 });
    ws().setCardRotation(id, 137.5);
    await reload(p);
    expect(card(id)).toMatchObject({ kind: "photo", rotation: 137.5 });
  });

  it("모서리 리사이즈는 비율을 지키고 32~480에 묶인다", async () => {
    await bootBoard();
    const id = ws().addStickerAt(0, 0, "😀");
    const token = beginUndoGroup();
    applyCardResize(id, resizeFromHandle(card(id)!, 96, "se", 9999, 9999));
    endUndoGroup(token);
    expect(card(id)).toMatchObject({ width: 480, height: 480 });
    applyCardResize(id, resizeFromHandle(card(id)!, 480, "nw", 9999, 9999));
    expect(card(id)).toMatchObject({ width: 32, height: 32 });
    ws().resizeCard(id, { width: 10, height: 10 });
    expect(card(id)!.width).toBe(32);
  });

  it("지우면 휴지통에 가고 ⌘Z로 같은 자리·크기·각도로 돌아온다", async () => {
    const p = await bootBoard();
    const id = ws().addStickerAt(200, 200, "🔥");
    ws().setCardRotation(id, 33);
    await readyCheck(p);
    ws().removeSelected([id]);
    await waitFor(async () => (await getDB().trash.toArray()).some((e) => e.id === id), "휴지통");
    expect(card(id)).toBeUndefined();

    expect(pressUndo()).toBe(true);
    await __trashIdleForTest();
    expect(card(id)).toMatchObject({ kind: "sticker", content: "🔥", x: 152, y: 152, width: 96, rotation: 33 });
    await waitFor(async () => (await getDB().trash.count()) === 0, "휴지통 비움");
  });

  it("공유 벽: 다른 참여자의 붙이기·옮기기·돌리기·지우기가 내 화면에 그대로 온다, 내 것도 그쪽에 간다", async () => {
    await bootBoard();
    const mine = ws().addStickerAt(100, 100, "😀");
    await flushAll();
    const other = peer();
    expect(readNote(other, mine)).toMatchObject({ kind: "sticker", content: "😀" });

    // 그쪽에서 붙인다.
    const theirs = "sticker-peer-1";
    other.transact(() => {
      const m = new Y.Map<unknown>();
      for (const [k, v] of Object.entries({
        id: theirs, boardId: readNote(other, mine)!.boardId, kind: "sticker", x: 300, y: 40, width: 96, height: 96,
        rotation: -5, content: "🐶", aiOptOut: false, createdAt: 1, updatedAt: 1, lastVisitedAt: 1,
      })) m.set(k, v);
      other.getMap("notes").set(theirs, m);
    }, "peer");
    pushFrom(other);
    await waitFor(() => !!card(theirs), "그쪽 스티커");
    expect(card(theirs)).toMatchObject({ kind: "sticker", content: "🐶", x: 300, y: 40, width: 96, rotation: -5 });

    // 그쪽에서 옮기고 크기 바꾸고 돌린다.
    other.transact(() => {
      const m = other.getMap("notes").get(theirs) as Y.Map<unknown>;
      for (const [k, v] of Object.entries({ x: 10, y: 20, width: 200, height: 200, rotation: 120 })) m.set(k, v);
    }, "peer");
    pushFrom(other);
    await waitFor(() => card(theirs)?.x === 10, "옮김");
    expect(card(theirs)).toMatchObject({ x: 10, y: 20, width: 200, height: 200, rotation: 120 });

    // 내가 돌리고 옮긴 것이 그쪽에 간다.
    ws().setCardRotation(mine, -90);
    ws().moveCard(mine, 400, 400);
    ws().commitMove([mine]);
    await flushAll();
    pullInto(other);
    expect(readNote(other, mine)).toMatchObject({ x: 400, y: 400, rotation: -90 });

    // 그쪽에서 지운다.
    other.transact(() => other.getMap("notes").delete(theirs), "peer");
    pushFrom(other);
    await waitFor(() => !card(theirs), "지움");
  });
});
