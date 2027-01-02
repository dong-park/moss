import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDB } from "@/state/db/schema";
import { useStorage } from "@/state/storage";
import { SYSTEM_BOARD_ID, __resetBoardDocsForTest, __resetBoardNavigatorForTest, useWorkspace } from "@/state/workspace";
import { discardBoardDocByKey, getActiveBoardDoc, getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readConnections, readNote, readNotes, readStrokes } from "@/state/ydoc/model";
import { canUndoBoard, undoBoard } from "@/state/ydoc/undo";

/**
 * 보드를 바꾸는 중의 쓰기. 새 보드를 읽는 동안 화면은 아직 떠난 보드다 — 그때 한 쓰기는 떠난 보드
 * 문서에 남는다. 읽기를 문(gate)으로 붙잡아 그 사이를 재현한다.
 */

const ws = () => useWorkspace.getState();
const loadLastVisitedAt = useStorage.getState().loadLastVisitedAt;
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** 이 보드의 미러 읽기를 붙잡는다. reached는 거기까지 왔을 때, open()은 풀 때. */
function holdLoad(boardId: string) {
  let open!: () => void;
  let arrive!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const reached = new Promise<void>((r) => (arrive = r));
  const prev = useStorage.getState().loadLastVisitedAt;
  useStorage.setState({
    loadLastVisitedAt: async (bid) => {
      const rows = await prev(bid);
      if (bid === boardId) {
        arrive();
        await gate;
      }
      return rows;
    },
  });
  return { reached, open };
}

async function docOf(boardId: string) {
  const handle = getOrOpenBoardDoc(boardId);
  await handle.whenLoaded;
  return handle.doc;
}
const noteIds = async (boardId: string) => readNotes(await docOf(boardId)).map((n) => n.id);

let a = "";
let b = "";
let c = "";

beforeEach(async () => {
  vi.stubGlobal("localStorage", window.localStorage);
  await useStorage.getState().init();
  await ws().loadFromStorage();
  a = await ws().createBoard("A", { navigate: false });
  b = await ws().createBoard("B", { navigate: false });
  c = await ws().createBoard("C", { navigate: false });
  await ws().setCurrentBoard(b);
  ws().addCardAt("text", 900, 900);
  await ws().setCurrentBoard(a);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  useStorage.setState({ loadLastVisitedAt });
  const { flushAll } = await import("@/state/cardPersist");
  await tick();
  await flushAll();
  await __resetBoardDocsForTest();
  __resetBoardNavigatorForTest();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [],
    connections: [],
    wallStrokes: [],
    selectedIds: [],
    editingId: null,
    boards: [],
    currentBoardId: SYSTEM_BOARD_ID,
    lastNonSystemBoardId: null,
    viewportByBoard: {},
    viewport: { x: 0, y: 0, scale: 1 },
    boardTransitioning: false,
  });
});

describe("보드가 바뀌는 중의 쓰기는 떠난 보드에 남는다", () => {
  it("새로 만든 메모가 떠난 보드 문서에 정확히 한 장 있고, 돌아오면 보인다", async () => {
    const load = holdLoad(b);
    const switching = ws().setCurrentBoard(b);
    await load.reached;
    const id = ws().addCardAt("text", 10, 20);
    ws().setContent(id, "급한 생각");
    load.open();
    await switching;

    expect(ws().currentBoardId).toBe(b);
    expect(ws().cards.some((x) => x.id === id)).toBe(false);
    expect(ws().editingId).toBeNull();
    expect((await noteIds(a)).filter((x) => x === id)).toHaveLength(1);
    expect(await noteIds(b)).not.toContain(id);

    await ws().setCurrentBoard(a);
    expect(ws().cards.filter((x) => x.id === id).map((x) => x.content)).toEqual(["급한 생각"]);
  });

  it("글 고치기, 옮기기, 지우기, 연결선, 벽 획도 떠난 보드 문서에 쓴다", async () => {
    const edit = ws().addCardAt("text", 0, 0);
    const move = ws().addCardAt("text", 400, 0);
    const gone = ws().addCardAt("text", 800, 0);
    await tick();

    const load = holdLoad(b);
    const switching = ws().setCurrentBoard(b);
    await load.reached;
    ws().setContent(edit, "고친 글");
    ws().moveCard(move, 410, 77);
    ws().commitMove([move]);
    ws().remove(gone);
    const line = ws().connectCards(edit, "right", move, "left")!;
    const stroke = ws().addWallStroke({ points: [{ x: 1, y: 1 }, { x: 50, y: 50 }], color: "black", width: "thin" });
    expect(stroke).not.toBeNull();
    load.open();
    await switching;
    await tick(30);

    const doc = await docOf(a);
    expect(readNote(doc, edit)?.content).toBe("고친 글");
    expect(readNote(doc, move)).toMatchObject({ x: 410, y: 77 });
    expect(readNote(doc, gone)).toBeUndefined();
    expect(readConnections(doc).map((x) => x.id)).toEqual([line]);
    expect(readStrokes(doc).map((x) => x.id)).toEqual([stroke!.id]);
    const other = await docOf(b);
    expect(readConnections(other)).toEqual([]);
    expect(readStrokes(other)).toEqual([]);
  });

  it("쓰기 대상 문서와 화면의 보드가 어긋나는 순간이 없다", async () => {
    const seen: boolean[] = [];
    const off = useWorkspace.subscribe((s) => seen.push(getActiveBoardDoc()?.boardId === s.currentBoardId));
    const load = holdLoad(b);
    const switching = ws().setCurrentBoard(b);
    await load.reached;
    expect(getActiveBoardDoc()?.boardId).toBe(a);
    load.open();
    await switching;
    off();
    expect(seen.every(Boolean)).toBe(true);
    expect(getActiveBoardDoc()?.boardId).toBe(b);
  });
});

describe("전환하면서 또 전환하거나 되돌아온다", () => {
  it("A에서 B로 가던 중 C로 가면 C가 열리고, 사이에 만든 메모는 A에 남는다", async () => {
    const load = holdLoad(b);
    const first = ws().setCurrentBoard(b);
    await load.reached;
    const id = ws().addCardAt("text", 0, 0);
    const second = ws().setCurrentBoard(c);
    await second;
    load.open();
    await first;
    expect(ws().currentBoardId).toBe(c);
    expect(getActiveBoardDoc()?.boardId).toBe(c);
    expect(await noteIds(a)).toContain(id);
    expect(await noteIds(b)).not.toContain(id);
    expect(await noteIds(c)).not.toContain(id);
  });

  it("A에서 B로 가던 중 A로 되돌아오면 A에 머물고 메모와 되돌리기 기록이 그대로다", async () => {
    const before = ws().addCardAt("text", 0, 0);
    const load = holdLoad(b);
    const first = ws().setCurrentBoard(b);
    await load.reached;
    const id = ws().addCardAt("text", 300, 0);
    await ws().navigateToBoard(a);
    load.open();
    await first;
    expect(ws().currentBoardId).toBe(a);
    expect(ws().boardTransitioning).toBe(false);
    expect(ws().cards.map((x) => x.id)).toEqual([before, id]);
    undoBoard();
    expect(ws().cards.map((x) => x.id)).toEqual([before]);
  });

  it("새 보드를 못 열면 떠나려던 보드에 머물고 쓰기가 남는다", async () => {
    useStorage.setState({
      loadLastVisitedAt: async (bid) => {
        if (bid === b) throw new Error("disk");
        return loadLastVisitedAt(bid);
      },
    });
    await expect(ws().setCurrentBoard(b)).rejects.toThrow("disk");
    expect(ws().boardTransitioning).toBe(false);
    const id = ws().addCardAt("text", 0, 0);
    expect(await noteIds(a)).toContain(id);
  });

  it("읽는 사이 새 보드 문서가 닫혀도 다시 열어 전환한다", async () => {
    const load = holdLoad(b);
    const switching = ws().setCurrentBoard(b);
    await load.reached;
    discardBoardDocByKey(b);
    load.open();
    await switching;
    expect(ws().cards).toHaveLength(1);
    const id = ws().addCardAt("text", 0, 0);
    expect(await noteIds(b)).toContain(id);
  });
});

describe("되돌리기 기록은 보드마다 따로다", () => {
  it("전환 중에 만든 메모는 새 보드의 기록에 들지 않는다", async () => {
    const load = holdLoad(b);
    const switching = ws().setCurrentBoard(b);
    await load.reached;
    const left = ws().addCardAt("text", 0, 0);
    load.open();
    await switching;
    expect(canUndoBoard()).toBe(false);
    const made = ws().addCardAt("text", 0, 0);
    ws().setEditing(null);
    undoBoard();
    expect(ws().cards.some((x) => x.id === made)).toBe(false);
    expect(ws().cards).toHaveLength(1);
    expect(canUndoBoard()).toBe(false);
    expect(await noteIds(a)).toContain(left);
  });
});

describe("지금 보드를 다시 읽는 중의 쓰기", () => {
  it("읽는 사이 만든 메모가 화면에서 사라지지 않는다", async () => {
    const load = holdLoad(a);
    const loading = ws().loadFromStorage();
    await load.reached;
    const id = ws().addCardAt("text", 0, 0);
    load.open();
    await loading;
    expect(ws().cards.some((x) => x.id === id)).toBe(true);
    expect(await noteIds(a)).toContain(id);
  });
});

describe("저장하는 사이 보드를 바꾼 사진", () => {
  it("붙여넣기를 시작한 보드에 놓인다", async () => {
    await ws().setCurrentBoard(b);
    const shown = ws().cards.length;
    const id = ws().addPhotoAt(5, 6, { ref: "opfs://p.png", mediaType: "image/png", naturalW: 10, naturalH: 10, boardId: a });
    await tick(30);
    expect(ws().cards).toHaveLength(shown);
    expect(readNote(await docOf(a), id)).toMatchObject({ kind: "photo", boardId: a, x: 5, y: 6, attachmentRef: "opfs://p.png" });
    expect(await noteIds(b)).not.toContain(id);
  });
});
