/**
 * 카드 앞뒤 순서(z) — 맨 앞·맨 뒤, 새 카드 자리, 저장·되돌리기·휴지통·복제, 소속 판정.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useWorkspace, findOwningFrame, findStickerTarget, paintOrder, __resetBoardDocsForTest, __trashIdleForTest, type Card } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { useShare } from "@/state/share/store";
import { getDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import {
  bootBoard,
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
  useShare.setState({ byBoard: {} });
  await __trashIdleForTest();
  await teardown();
});

const card = (id: string) => ws().cards.find((c) => c.id === id)!;
const order = () => paintOrder(ws().cards).map((c) => c.id);
const memo = (x = 0) => ws().addCardAt("text", x, 0);

async function reload(boardId: string) {
  await __trashIdleForTest();
  await flushAll();
  await sleep(50);
  await __resetBoardDocsForTest();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], connections: [], selectedIds: [], editingId: null, currentBoardId: boardId });
  await useStorage.getState().init();
  await ws().loadFromStorage();
}

describe("reorderCards", () => {
  it("맨 앞·맨 뒤는 무리의 최대+1·최소-1이고 원본 배열 순서는 그대로다. 선택을 푼다", async () => {
    await bootBoard();
    const a = memo(), b = memo(), c = memo();
    const raw = ws().cards.map((x) => x.id);
    useWorkspace.setState({ selectedIds: [a] });
    ws().reorderCards([a], "front");
    expect(card(a).z).toBe(1);
    expect(order().slice(-3)).toEqual([b, c, a]);
    expect(ws().selectedIds).toEqual([]);
    ws().reorderCards([c], "back");
    expect(card(c).z).toBe(-1);
    expect(order().indexOf(c)).toBeLessThan(order().indexOf(b));
    expect(ws().cards.map((x) => x.id)).toEqual(raw);
  });

  it("여러 장은 서로의 순서를 지킨다", async () => {
    await bootBoard();
    const a = memo(), b = memo(), c = memo();
    ws().reorderCards([a], "front");
    ws().reorderCards([a, b], "front"); // b(0) 아래, a(1) 위
    expect(order().slice(-3)).toEqual([c, b, a]);
    ws().reorderCards([a, b], "back");
    expect(order().filter((id) => [a, b, c].includes(id))).toEqual([b, a, c]);
  });

  it("새 카드·판·스티커·복제본은 z 가 큰 카드가 있어도 맨 위다", async () => {
    await bootBoard();
    const a = memo(), b = memo();
    ws().reorderCards([a], "front");
    const n = memo();
    expect(order().at(-1)).toBe(n);
    const photo = ws().addPhotoAt(0, 0);
    expect(order().at(-1)).toBe(photo);
    const sticker = ws().addStickerAt(5000, 5000, "⭐");
    expect(order().at(-1)).toBe(sticker);
    const f1 = ws().addFrameAt(2000, 2000);
    ws().reorderCards([f1], "front");
    const f2 = ws().addFrameAt(2000, 2000);
    expect((card(f2).z ?? 0)).toBeGreaterThanOrEqual(card(f1).z!);
    expect(order().indexOf(f2)).toBeGreaterThan(order().indexOf(f1));
    const [ca, cb] = ws().duplicateCards([card(a), card(b)], 10, 10);
    expect(order().slice(-2)).toEqual([cb, ca]); // a 가 b 위였다
  });

  it("되돌리기 1단계이고, 새로고침 뒤에도 남는다", async () => {
    const p = await bootBoard();
    const a = memo(), b = memo();
    ws().setEditing(null);
    await readyCheck(p);
    ws().reorderCards([a], "front");
    await flushAll();
    expect(note(a)).toMatchObject({ z: 1 });
    expect(pressUndo()).toBe(true);
    expect(card(a).z).toBeUndefined();
    await waitFor(async () => (await getDB().notes.get(a))?.z === undefined, "미러 z 지움");
    ws().reorderCards([b], "back");
    await reload(p);
    expect(card(b).z).toBe(-1);
  });

  it("휴지통에서 살려도 z 가 남는다", async () => {
    await bootBoard();
    const a = memo();
    memo();
    ws().reorderCards([a], "back");
    ws().removeSelected([a]);
    await waitFor(async () => (await getDB().trash.count()) === 1, "휴지통");
    await ws().restoreFromTrash(a);
    expect(card(a).z).toBe(-1);
  });

  it("보기 전용 캔버스에서는 바꾸지 않는다", async () => {
    const p = await bootBoard();
    const a = memo();
    useShare.setState({ byBoard: { [p]: { status: "revoked" } as never } });
    ws().reorderCards([a], "front");
    expect(card(a).z).toBeUndefined();
  });

  it("겹친 판의 소속은 보이는 앞 판이다. 순서를 바꾸면 다시 잰다", async () => {
    await bootBoard();
    const f1 = ws().addFrameAt(0, 0);
    const f2 = ws().addFrameAt(0, 0);
    const m = ws().addCardAt("text", 20, 20);
    expect(card(m).frameId).toBe(f2);
    ws().reorderCards([f1], "front");
    expect(card(m).frameId).toBe(f1);
  });
});

describe("paintOrder", () => {
  const c = (id: string, over: Partial<Card> = {}): Card => ({ id, kind: "text", x: 0, y: 0, width: 100, content: "", ...over });

  it("붙은 스티커는 붙은 카드 바로 위다", () => {
    const cards = [c("a", { z: -1 }), c("b"), c("s", { kind: "sticker", stickerOn: "a", z: 5 })];
    expect(paintOrder(cards).map((x) => x.id)).toEqual(["a", "s", "b"]);
  });

  it("스티커 대상과 판 판정은 z 가 큰 쪽이다", () => {
    expect(findStickerTarget([c("a", { z: 1 }), c("b")], { x: 10, y: 10 })?.id).toBe("a");
    const f = (id: string, z?: number) => c(id, { kind: "frame", height: 100, z });
    expect(findOwningFrame([f("f1", 1), f("f2")], { x: 10, y: 10 })?.id).toBe("f1");
  });
});
