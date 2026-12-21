/**
 * 2026-12-13 마카 획을 객체로 — 메모판 위 획은 메모판을 따라간다(marker-meets-sticky D4=B).
 * 소속 판정(N2), 메모판과 함께 옮기기(N3), 카드와 함께 옮기기·되돌리기(N4)를 스토어와 문서로 본다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace, SYSTEM_BOARD_ID, __resetBoardDocsForTest } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { getActiveBoardDoc } from "@/state/ydoc/activeDoc";
import { readNote, readStroke, strokesMap } from "@/state/ydoc/model";
import { beginUndoGroup, endUndoGroup, getBoardUndoManager } from "@/state/ydoc/undo";
import { __resetLiveSyncForTest } from "@/state/db/liveSync";
import { handleUndoKeyDown } from "@/components/workspace/undoKeys";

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
  await __resetBoardDocsForTest();
  __resetLiveSyncForTest();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [], connections: [], wallStrokes: [], selectedIds: [], selectedWallStrokeIds: [], editingId: null,
    expandedCardId: null, heldTool: null, boards: [], currentBoardId: SYSTEM_BOARD_ID, viewport: { x: 0, y: 0, scale: 1 },
  });
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

const ws = () => useWorkspace.getState();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const doc = () => getActiveBoardDoc()!.doc;
const press = () => handleUndoKeyDown({ key: "z", code: "KeyZ", metaKey: true, ctrlKey: false, shiftKey: false });
const line = (x1: number, y1: number, x2: number, y2: number) => [
  { x: x1, y: y1 },
  { x: x2, y: y2 },
];
const draw = (x1: number, y1: number, x2: number, y2: number) =>
  ws().addWallStroke({ points: line(x1, y1, x2, y2), color: "black", width: "thin" })!;

async function bootWithFrame(): Promise<string> {
  await useStorage.getState().init();
  await ws().loadFromStorage();
  await ws().createBoard("P");
  // 판: x 100~420, y 100~320
  const frameId = ws().addFrameAt(100, 100);
  useWorkspace.setState({ editingId: null, selectedIds: [] });
  await flushAll();
  return frameId;
}

async function readyUndo() {
  await flushAll();
  getBoardUndoManager()!.clear();
  await sleep(600);
  expect(getBoardUndoManager()!.undoStack.length).toBe(0);
}

describe("N2 · 소속 판정", () => {
  it("판 안에 그은 획은 판 소속, 밖에 그은 획은 소속이 없다. 문서에도 같다", async () => {
    const frameId = await bootWithFrame();
    const inside = draw(150, 150, 200, 200);
    const outside = draw(600, 600, 650, 650);
    expect(inside.frameId).toBe(frameId);
    expect(outside.frameId).toBeUndefined();
    expect(readStroke(doc(), inside.id)?.frameId).toBe(frameId);
    expect(readStroke(doc(), outside.id)?.frameId).toBeUndefined();
  });

  it("획을 판 밖으로 옮기면 소속이 풀리고, 판 안으로 옮기면 생긴다", async () => {
    const frameId = await bootWithFrame();
    const s = draw(150, 150, 200, 200);
    ws().moveWallStrokes([s.id], 500, 0);
    expect(ws().wallStrokes.find((x) => x.id === s.id)?.frameId).toBeUndefined();
    expect(readStroke(doc(), s.id)?.frameId).toBeUndefined();
    ws().moveWallStrokes([s.id], -500, 0);
    expect(readStroke(doc(), s.id)?.frameId).toBe(frameId);
  });

  it("지우개 조각은 놓인 자리로 소속을 잰다", async () => {
    const frameId = await bootWithFrame();
    const s = draw(150, 150, 300, 150);
    const pieces = ws().replaceWallStrokes([s.id], [
      { points: line(150, 150, 200, 150), color: "black", width: "thin", createdAt: s.createdAt },
      { points: line(250, 150, 300, 150), color: "black", width: "thin", createdAt: s.createdAt },
    ]);
    expect(pieces.map((p) => p.frameId)).toEqual([frameId, frameId]);
  });

  it("판을 지우면 획은 제자리에 남고 소속만 풀린다", async () => {
    const frameId = await bootWithFrame();
    const s = draw(150, 150, 200, 200);
    ws().deleteFrame(frameId);
    const after = ws().wallStrokes.find((x) => x.id === s.id)!;
    expect(after.points).toEqual(s.points);
    expect(after.frameId).toBeUndefined();
    expect(readStroke(doc(), s.id)?.frameId).toBeUndefined();
  });
});

describe("N3 · 판을 끌면 소속 획도 따라온다", () => {
  it("끄는 동안은 화면만 옮기고, 놓으면 문서에 쓴다. 판 밖 획은 제자리다", async () => {
    const frameId = await bootWithFrame();
    const inside = draw(150, 150, 200, 200);
    const outside = draw(600, 600, 650, 650);
    ws().moveFrame(frameId, 30, 0);
    ws().moveFrame(frameId, 20, 10);
    expect(ws().wallStrokes.find((x) => x.id === inside.id)!.points[0]).toEqual({ x: 200, y: 160 });
    // 끄는 동안 문서는 그대로다(D4).
    expect(readStroke(doc(), inside.id)!.points[0]).toEqual({ x: 150, y: 150 });
    ws().commitMove([frameId]);
    expect(readStroke(doc(), inside.id)!.points[0]).toEqual({ x: 200, y: 160 });
    expect(readStroke(doc(), inside.id)!.frameId).toBe(frameId);
    expect(readStroke(doc(), outside.id)!.points).toEqual(outside.points);
  });

  it("소속을 적기 전의 옛 획도 판 안에 있으면 처음 끌 때부터 따라오고, 놓으면 소속이 적힌다", async () => {
    const frameId = await bootWithFrame();
    const s = draw(150, 150, 200, 200);
    strokesMap(doc()).get(s.id)!.delete("frameId");
    expect(readStroke(doc(), s.id)?.frameId).toBeUndefined();
    await ws().loadFromStorage();
    expect(ws().wallStrokes.find((x) => x.id === s.id)?.frameId).toBe(frameId);
    ws().moveFrame(frameId, 40, 0);
    expect(ws().wallStrokes.find((x) => x.id === s.id)!.points[0]).toEqual({ x: 190, y: 150 });
    ws().commitMove([frameId]);
    expect(readStroke(doc(), s.id)?.frameId).toBe(frameId);
    expect(readStroke(doc(), s.id)!.points[0]).toEqual({ x: 190, y: 150 });
  });

  it("판을 옮겨 획 위로 덮으면 그 획이 판 소속이 된다", async () => {
    const frameId = await bootWithFrame();
    const s = draw(600, 200, 620, 220);
    ws().moveFrame(frameId, 400, 0);
    ws().commitMove([frameId]);
    expect(readStroke(doc(), s.id)?.frameId).toBe(frameId);
  });

  it("판을 끌어 놓은 뒤 ⌘Z 한 번에 판과 획이 함께 돌아온다", async () => {
    const frameId = await bootWithFrame();
    const s = draw(150, 150, 200, 200);
    await readyUndo();
    const group = beginUndoGroup();
    ws().moveFrame(frameId, 50, 0);
    ws().commitMove([frameId]);
    ws().resolveMembership(ws().cards.filter((c) => c.kind !== "frame").map((c) => c.id));
    endUndoGroup(group);
    expect(getBoardUndoManager()!.undoStack.length).toBe(1);
    expect(readNote(doc(), frameId)!.x).toBe(150);
    expect(press()).toBe(true);
    expect(readNote(doc(), frameId)!.x).toBe(100);
    expect(readStroke(doc(), s.id)!.points[0]).toEqual({ x: 150, y: 150 });
    expect(ws().wallStrokes.find((x) => x.id === s.id)!.points[0]).toEqual({ x: 150, y: 150 });
  });

  it("그리기는 보드 ⌘Z 기록에 쌓이지 않는다(마카 기록이 맡는다)", async () => {
    await bootWithFrame();
    await readyUndo();
    draw(600, 600, 650, 650);
    expect(getBoardUndoManager()!.undoStack.length).toBe(0);
  });
});

describe("획 늘이기", () => {
  it("기준점에서 가로만 두 배로 늘이면 굵기는 그대로고, ⌘Z 한 번에 돌아온다", async () => {
    await bootWithFrame();
    const s = draw(600, 600, 650, 610);
    await readyUndo();
    ws().scaleWallStrokes([s.id], 2, 1, 600, 600);
    expect(readStroke(doc(), s.id)!.points).toEqual(line(600, 600, 700, 610));
    expect(ws().wallStrokes.find((x) => x.id === s.id)!.width).toBe("thin");
    expect(getBoardUndoManager()!.undoStack.length).toBe(1);
    expect(press()).toBe(true);
    expect(readStroke(doc(), s.id)!.points).toEqual(line(600, 600, 650, 610));
  });
});

describe("N4 · 카드와 획을 함께 옮긴다", () => {
  it("카드와 획을 함께 고르고 카드를 끌면 획도 옮겨지고 ⌘Z 한 번에 둘 다 돌아온다", async () => {
    await bootWithFrame();
    const card = ws().addCardAt("text", 700, 100);
    useWorkspace.setState({ editingId: null });
    const s = draw(600, 600, 650, 650);
    await readyUndo();
    useWorkspace.setState({ selectedIds: [card] });
    ws().selectWallStrokes([s.id]);
    const group = beginUndoGroup();
    ws().moveSelectedBy(10, 20);
    ws().commitMove();
    endUndoGroup(group);
    expect(readStroke(doc(), s.id)!.points[0]).toEqual({ x: 610, y: 620 });
    expect(readNote(doc(), card)!.x).toBe(ws().cards.find((c) => c.id === card)!.x);
    expect(getBoardUndoManager()!.undoStack.length).toBe(1);
    expect(press()).toBe(true);
    expect(readStroke(doc(), s.id)!.points[0]).toEqual({ x: 600, y: 600 });
  });

  it("카드 하나만 새로 고르면 함께 고른 획 묶음이 풀린다", async () => {
    await bootWithFrame();
    const card = ws().addCardAt("text", 700, 100);
    useWorkspace.setState({ editingId: null });
    const s = draw(600, 600, 650, 650);
    ws().selectWallStrokes([s.id]);
    ws().selectOne(card);
    expect(ws().selectedWallStrokeIds).toEqual([]);
  });
});
