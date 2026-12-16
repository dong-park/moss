/**
 * spec 220 — 카드에 붙인 스티커가 카드를 따라간다(stickerOn).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { useWorkspace, __trashIdleForTest } from "@/state/workspace";
import { getDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { readNote } from "@/state/ydoc/model";
import { useMemoTable } from "@/state/memoTable";
import { applyCardResize, resizeFromHandle } from "@/components/workspace/cardSizing";
import {
  addMemo,
  bootBoard,
  doc,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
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

/** 카드 한 장을 (x, y)에 240×240으로 둔다. */
function memoAt(x: number, y: number): string {
  const id = addMemo(x, y);
  ws().moveCard(id, x, y);
  ws().commitMove([id]);
  ws().resolveMembership([id]);
  return id;
}

/** 손으로 끌어 놓은 것처럼: 옮기고, 문서에 쓰고, 소속을 다시 잰다. */
function drop(id: string, x: number, y: number) {
  ws().moveCard(id, x, y);
  ws().commitMove([id]);
  ws().resolveMembership([id]);
}

describe("스티커가 붙는다", () => {
  it("카드 위에 놓은 스티커는 stickerOn이 그 카드 id다. 겹치면 맨 위 카드다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const b = memoAt(200, 200); // a 위에 겹친다(나중 카드가 위).
    const onA = ws().addStickerAt(150, 150, "😍"); // a만
    const onB = ws().addStickerAt(300, 300, "👍"); // a·b 겹친 곳 → b
    const wall = ws().addStickerAt(2000, 2000, "⭐");
    expect(card(onA)!.stickerOn).toBe(a);
    expect(card(onB)!.stickerOn).toBe(b);
    expect(card(wall)!.stickerOn).toBeUndefined();
    await flushAll();
    expect(note(onA)?.stickerOn).toBe(a);

    // 벽에 있던 스티커를 끌어 카드 위에 놓아도 붙는다.
    drop(wall, 120, 120);
    expect(card(wall)!.stickerOn).toBe(a);
    expect(note(wall)?.stickerOn).toBe(a);
  });

  it("메모판 위(카드 밖)에 놓으면 메모판에 붙고, 스티커와 메모판은 대상이 아니다", async () => {
    await bootBoard();
    const f = ws().addFrameAt(0, 0);
    const s1 = ws().addStickerAt(60, 60, "😀");
    expect(card(s1)!.frameId).toBe(f);
    expect(card(s1)!.stickerOn).toBeUndefined();
    const s2 = ws().addStickerAt(60, 60, "😂"); // s1 위
    expect(card(s2)!.stickerOn).toBeUndefined();
  });
});

describe("카드를 옮기면 따라간다", () => {
  it("카드를 100px 옮기면 붙은 스티커도 100px 옮겨진다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    const before = { ...card(s)! };
    drop(a, 200, 100);
    expect(card(s)!.x).toBe(before.x + 100);
    expect(card(s)!.y).toBe(before.y);
    expect(card(s)!.stickerOn).toBe(a);
    await flushAll();
    expect(note(s)).toMatchObject({ x: before.x + 100, y: before.y, stickerOn: a });
  });

  it("여러 카드를 함께 옮겨도 각자 붙은 스티커가 같은 만큼 한 번만 옮겨진다", async () => {
    await bootBoard();
    const a = memoAt(0, 0);
    const b = memoAt(1000, 0);
    const sa = ws().addStickerAt(50, 50, "😍");
    const sb = ws().addStickerAt(1050, 50, "🔥");
    const pa = { x: card(sa)!.x, y: card(sa)!.y };
    const pb = { x: card(sb)!.x, y: card(sb)!.y };
    // 스티커 하나는 함께 골랐다 — 그래도 한 번만 옮겨진다.
    ws().selectMany([a, b, sb]);
    ws().moveSelectedBy(100, 30);
    ws().commitMove(ws().selectedIds);
    ws().resolveMembership(ws().selectedIds);
    expect(card(sa)).toMatchObject({ x: pa.x + 100, y: pa.y + 30, stickerOn: a });
    expect(card(sb)).toMatchObject({ x: pb.x + 100, y: pb.y + 30, stickerOn: b });
    await flushAll();
    expect(note(sa)).toMatchObject({ x: pa.x + 100, y: pa.y + 30 });
    expect(note(sb)).toMatchObject({ x: pb.x + 100, y: pb.y + 30 });
  });

  it("메모판을 옮기면 판 안 카드와 그 스티커가 한 번만 같이 옮겨진다", async () => {
    await bootBoard();
    const f = ws().addFrameAt(0, 0);
    ws().resizeFrame(f, { width: 800, height: 800 });
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    expect(card(a)!.frameId).toBe(f);
    expect(card(s)).toMatchObject({ stickerOn: a, frameId: f });
    const p = { x: card(s)!.x, y: card(s)!.y };
    ws().moveFrame(f, 50, 0);
    ws().commitMove([f]);
    expect(card(s)!.x).toBe(p.x + 50);
    expect(card(a)!.x).toBe(150);
  });

  it("카드를 메모판 밖으로 옮기면 스티커도 메모판에서 함께 빠진다", async () => {
    await bootBoard();
    const f = ws().addFrameAt(0, 0);
    const a = memoAt(20, 20);
    const s = ws().addStickerAt(60, 60, "😍");
    expect(card(s)!.frameId).toBe(f);
    drop(a, 3000, 3000);
    expect(card(a)!.frameId).toBeUndefined();
    expect(card(s)).toMatchObject({ frameId: undefined, stickerOn: a });
  });
});

describe("끌어내면 떨어진다", () => {
  it("카드 밖으로 끌어낸 스티커는 stickerOn이 비고 카드를 다시 옮겨도 그대로다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    drop(s, 1000, 1000);
    expect(card(s)!.stickerOn).toBeUndefined();
    await flushAll();
    expect(note(s)?.stickerOn).toBeUndefined();
    // 끄는 동안 예약된 Dexie 저장이 놓은 뒤에 옛 stickerOn 을 다시 쓰지 않는다(표 보기 지우기가 읽는다).
    expect((await getDB().notes.get(s))?.stickerOn).toBeUndefined();
    drop(a, 400, 400);
    expect(card(s)).toMatchObject({ x: 1000, y: 1000 });
    expect(card(s)!.stickerOn).toBeUndefined();
  });

  it("카드 안에서 조금 옮기면 그대로 붙어 있다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    drop(s, 200, 200);
    expect(card(s)!.stickerOn).toBe(a);
  });
});

describe("카드를 지우면 함께 간다", () => {
  it("카드를 지우면 붙은 스티커도 휴지통에 가고 ⌘Z로 같은 자리에 돌아온다", async () => {
    const p = await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    const pos = { x: card(s)!.x, y: card(s)!.y };
    await readyCheck(p);
    ws().remove(a);
    expect(card(s)).toBeUndefined();
    await waitFor(async () => (await getDB().trash.toArray()).some((e) => e.id === s), "스티커 휴지통");

    expect(pressUndo()).toBe(true);
    await __trashIdleForTest();
    expect(card(a)).toBeDefined();
    expect(card(s)).toMatchObject({ ...pos, stickerOn: a });
    await waitFor(async () => (await getDB().trash.count()) === 0, "휴지통 비움");
  });

  it("고른 카드를 지워도 같다(removeSelected)", async () => {
    const p = await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    await readyCheck(p);
    ws().removeSelected([a]);
    expect(card(s)).toBeUndefined();
    expect(pressUndo()).toBe(true);
    await __trashIdleForTest();
    expect(card(s)?.stickerOn).toBe(a);
  });

  it("휴지통에서 카드를 되살리면 스티커도 카드와 같은 거리로 함께 돌아온다", async () => {
    const p = await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    const off = { x: card(s)!.x - card(a)!.x, y: card(s)!.y - card(a)!.y };
    await readyCheck(p);
    ws().remove(a);
    await waitFor(async () => (await getDB().trash.count()) === 2, "휴지통 2");
    await ws().restoreFromTrash(a);
    expect(card(a)).toBeDefined();
    expect(card(s)).toBeDefined();
    expect(card(s)!.stickerOn).toBe(a);
    expect(card(s)!.x - card(a)!.x).toBe(off.x);
    expect(card(s)!.y - card(a)!.y).toBe(off.y);
    await waitFor(async () => (await getDB().trash.count()) === 0, "휴지통 비움");
  });
});

describe("리뷰에서 나온 길", () => {
  it("표 보기에서 카드를 지워도 붙은 스티커가 함께 휴지통에 간다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    await flushAll();
    await useMemoTable.getState().ensureLoaded();
    useMemoTable.getState().setSelectedIds(new Set([a]));
    await useMemoTable.getState().trashSelected();
    const trashed = (await getDB().trash.toArray()).map((e) => e.id).sort();
    expect(trashed).toEqual([a, s].sort());
    expect(card(s)).toBeUndefined();
    useMemoTable.getState().dispose();
  });

  it("따로 먼저 지운 스티커는 카드를 되살려도 휴지통에 남는다", async () => {
    const p = await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    await readyCheck(p);
    ws().remove(s);
    await waitFor(async () => (await getDB().trash.count()) === 1, "스티커 휴지통");
    await new Promise((r) => setTimeout(r, 2100));
    ws().remove(a);
    await waitFor(async () => (await getDB().trash.count()) === 2, "카드 휴지통");
    await ws().restoreFromTrash(a);
    expect(card(a)).toBeDefined();
    expect(card(s)).toBeUndefined();
    expect((await getDB().trash.toArray()).map((e) => e.id)).toEqual([s]);
  });

  it("스티커만 되살렸는데 카드가 그 자리를 떠났으면 벽 스티커로 돌아온다", async () => {
    const p = await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    await readyCheck(p);
    ws().remove(s);
    await waitFor(async () => (await getDB().trash.count()) === 1, "스티커 휴지통");
    drop(a, 2000, 2000);
    await ws().restoreFromTrash(s);
    expect(card(s)).toBeDefined();
    expect(card(s)!.stickerOn).toBeUndefined();
    await flushAll();
    expect(note(s)?.stickerOn).toBeUndefined();
  });

  it("메모판을 끌어 카드를 벽 스티커 밑으로 옮겨도 스티커가 저절로 붙지 않는다", async () => {
    await bootBoard();
    const f = ws().addFrameAt(0, 0);
    const a = memoAt(20, 20);
    expect(card(a)!.frameId).toBe(f);
    const wall = ws().addStickerAt(1060, 60, "⭐");
    expect(card(wall)!.stickerOn).toBeUndefined();
    ws().moveFrame(f, 1000, 0);
    ws().commitMove([f]);
    ws().resolveMembership(ws().cards.filter((c) => c.kind !== "frame").map((c) => c.id), []);
    expect(card(wall)!.stickerOn).toBeUndefined();
  });

  it("왼쪽 위 손잡이로 카드 크기를 바꾸면 스티커는 카드 왼쪽 위 기준 거리를 지킨다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(250, 250, "😍");
    const off = { x: card(s)!.x - card(a)!.x, y: card(s)!.y - card(a)!.y };
    applyCardResize(a, resizeFromHandle(card(a)!, card(a)!.height ?? card(a)!.width, "nw", -40, -40));
    expect(card(a)!.x).not.toBe(100);
    expect(card(s)!.x - card(a)!.x).toBe(off.x);
    expect(card(s)!.y - card(a)!.y).toBe(off.y);
  });
});

describe("공유 벽", () => {
  it("내가 카드를 옮기면 그쪽 문서의 스티커 자리도 옮겨지고, 그쪽 stickerOn이 내 화면에 온다", async () => {
    await bootBoard();
    const a = memoAt(100, 100);
    const s = ws().addStickerAt(150, 150, "😍");
    await flushAll();
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc()));
    expect(readNote(other, s)?.stickerOn).toBe(a);
    const p = { x: card(s)!.x, y: card(s)!.y };
    drop(a, 300, 100);
    await flushAll();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc(), Y.encodeStateVector(other)), "remote-peer");
    expect(readNote(other, s)).toMatchObject({ x: p.x + 200, y: p.y, stickerOn: a });

    // 그쪽이 스티커를 떼어 낸다.
    other.transact(() => {
      const m = other.getMap("notes").get(s) as Y.Map<unknown>;
      m.delete("stickerOn");
      m.set("x", 2000);
    }, "peer");
    Y.applyUpdate(doc(), Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc())), "remote-peer");
    await waitFor(() => card(s)?.x === 2000, "원격 떼기");
    expect(card(s)!.stickerOn).toBeUndefined();
    drop(a, 500, 100);
    expect(card(s)!.x).toBe(2000);
  });
});

void useWorkspace;
