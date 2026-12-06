/**
 * 040 여러 장을 고르면 정렬 막대 — 정렬 4가지 좌표(alignCards)와 되돌리기 1단계(alignSelected).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alignCards, useWorkspace, SYSTEM_BOARD_ID, __resetBoardDocsForTest, type Card } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { getActiveBoardDoc } from "@/state/ydoc/activeDoc";
import { readNote } from "@/state/ydoc/model";
import { getBoardUndoManager } from "@/state/ydoc/undo";
import { __resetLiveSyncForTest } from "@/state/db/liveSync";
import { handleUndoKeyDown } from "@/components/workspace/undoKeys";

const mk = (id: string, x: number, y: number, width: number, height: number): Card => ({
  id, kind: "text", x, y, width, height, content: "",
});

describe("alignCards — 정렬 4가지 좌표", () => {
  const cards = [mk("a", 100, 50, 200, 100), mk("b", 40, 300, 120, 80), mk("c", 260, 120, 160, 260)];
  const pos = (edge: Parameters<typeof alignCards>[1]) =>
    Object.fromEntries(alignCards(cards, edge).map((c) => [c.id, { x: c.x, y: c.y }]));

  it("왼쪽: 모든 x가 가장 왼쪽 카드 x로, y는 그대로", () => {
    expect(pos("left")).toEqual({ a: { x: 40, y: 50 }, b: { x: 40, y: 300 }, c: { x: 40, y: 120 } });
  });
  it("오른쪽: 오른쪽 끝이 가장 오른쪽 끝(420)으로", () => {
    expect(pos("right")).toEqual({ a: { x: 220, y: 50 }, b: { x: 300, y: 300 }, c: { x: 260, y: 120 } });
  });
  it("위: 위 끝이 가장 위(50)로, x는 그대로", () => {
    expect(pos("top")).toEqual({ a: { x: 100, y: 50 }, b: { x: 40, y: 50 }, c: { x: 260, y: 50 } });
  });
  it("아래: 아래 끝이 가장 아래 끝(380)으로", () => {
    expect(pos("bottom")).toEqual({ a: { x: 100, y: 280 }, b: { x: 40, y: 300 }, c: { x: 260, y: 120 } });
  });
  it("1장이면 바꾸지 않는다", () => {
    expect(alignCards([cards[0]], "left")).toEqual([cards[0]]);
  });
});

/* ── 되돌리기 1단계 ── */

let originalStorage: PropertyDescriptor | undefined;
beforeEach(() => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    value: {
      persist: vi.fn(async () => true),
      persisted: vi.fn(async () => false),
      estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
      getDirectory: vi.fn(async () => ({ removeEntry: vi.fn(async () => {}) })),
    },
    configurable: true,
    writable: true,
  });
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushAll();
  await __resetBoardDocsForTest();
  __resetLiveSyncForTest();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [], connections: [], selectedIds: [], editingId: null, expandedCardId: null,
    boards: [], currentBoardId: SYSTEM_BOARD_ID, viewport: { x: 0, y: 0, scale: 1 },
  });
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

const ws = () => useWorkspace.getState();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const note = (id: string) => readNote(getActiveBoardDoc()!.doc, id);
const press = () => handleUndoKeyDown({ key: "z", code: "KeyZ", metaKey: true, ctrlKey: false, shiftKey: false });

describe("alignSelected — 정렬 한 번이 되돌리기 1단계", () => {
  for (const edge of ["left", "right", "top", "bottom"] as const) {
    it(`${edge}: undoStack +1, ⌘Z 한 번에 세 장 모두 원래 자리`, async () => {
      await useStorage.getState().init();
      await ws().loadFromStorage();
      await ws().createBoard("P");
      const ids = [[100, 100], [400, 260], [700, 180]].map(([x, y]) => {
        const id = ws().addCardAt("text", x, y);
        useWorkspace.setState({ editingId: null, selectedIds: [] });
        return id;
      });
      await flushAll();
      const before = ids.map((id) => ({ x: note(id)!.x, y: note(id)!.y }));
      getBoardUndoManager()!.clear();
      await sleep(600);
      expect(getBoardUndoManager()!.undoStack.length).toBe(0);

      useWorkspace.setState({ selectedIds: ids });
      ws().alignSelected(edge);
      expect(getBoardUndoManager()!.undoStack.length).toBe(1);
      const moved = ids.map((id) => ({ x: note(id)!.x, y: note(id)!.y }));
      expect(moved).not.toEqual(before);
      // 스토어와 문서가 같은 좌표다.
      for (const id of ids) {
        const c = ws().cards.find((k) => k.id === id)!;
        expect({ x: c.x, y: c.y }).toEqual({ x: note(id)!.x, y: note(id)!.y });
      }

      press();
      expect(ids.map((id) => ({ x: note(id)!.x, y: note(id)!.y }))).toEqual(before);
      expect(ids.map((id) => { const c = ws().cards.find((k) => k.id === id)!; return { x: c.x, y: c.y }; })).toEqual(before);
    });
  }
});
