/**
 * moss/070 — 인덱스 메모지: 제목·색 저장(새로 고침·내보내기·가져오기)과
 * 끌기·지우기·되돌리기가 다른 카드와 같다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace, SYSTEM_BOARD_ID, __resetBoardDocsForTest, type Card } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB, resetDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { getActiveBoardDoc } from "@/state/ydoc/activeDoc";
import { readNote } from "@/state/ydoc/model";
import { beginUndoGroup, endUndoGroup, getBoardUndoManager } from "@/state/ydoc/undo";
import { __resetLiveSyncForTest } from "@/state/db/liveSync";
import { handleUndoKeyDown } from "@/components/workspace/undoKeys";
import { exportMossBundle } from "@/state/export/mossBundleExport";
import { importMossBundle } from "@/state/export/mossBundleImport";
import { buildJsonCanvas } from "@/state/export/jsonCanvasExport";
import { MEMO_COLORS } from "@/components/workspace/memoVariety";
import { INDEX_CONTENT, INDEX_HEIGHT, INDEX_WIDTH } from "@/state/indexContent";
import { presentMemo } from "@/state/memoPresentation";
import { plainTextRaw } from "@/state/memoSearch";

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
  vi.useRealTimers();
  await new Promise((r) => setTimeout(r, 20));
  await flushAll();
  await __resetBoardDocsForTest();
  __resetLiveSyncForTest();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [],
    connections: [],
    selectedIds: [],
    editingId: null,
    expandedCardId: null,
    boards: [],
    currentBoardId: SYSTEM_BOARD_ID,
    lastNonSystemBoardId: null,
    viewportByBoard: {},
    viewport: { x: 0, y: 0, scale: 1 },
  });
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ws = () => useWorkspace.getState();
const doc = () => getActiveBoardDoc()!.doc;
const um = () => getBoardUndoManager()!;
const card = (id: string): Card | undefined => ws().cards.find((c) => c.id === id);
const press = (shift = false) =>
  handleUndoKeyDown({ key: "z", code: "KeyZ", metaKey: true, ctrlKey: false, shiftKey: shift });

async function bootBoard(): Promise<string> {
  await useStorage.getState().init();
  await ws().loadFromStorage();
  return ws().createBoard("P");
}

async function readyCheck() {
  um().clear();
  await sleep(600);
  expect(um().undoStack.length).toBe(0);
}

/** 인덱스 하나를 만들고 제목·색을 준 뒤 편집을 닫는다. */
function addIndex(x: number, y: number, title: string, color?: "blue" | "pink" | "lime"): string {
  const id = ws().addIndexAt(x, y);
  ws().setTitle(id, title);
  ws().commitTitle(id);
  if (color) ws().setMemoColor([id], color);
  useWorkspace.setState({ editingId: null, selectedIds: [] });
  return id;
}

describe("인덱스 메모지 저장", () => {
  it("addIndexAt은 130×34 메모를 만들어 제목 입력 상태로 둔다", async () => {
    await bootBoard();
    const id = ws().addIndexAt(10, 20);
    expect(card(id)).toMatchObject({ kind: "text", content: INDEX_CONTENT, width: INDEX_WIDTH, height: INDEX_HEIGHT, x: 10, y: 20 });
    expect(ws().editingId).toBe(id);
    expect(ws().selectedIds).toEqual([id]);
  });

  it("제목·색이 문서와 저장소에 남고 새로 고침 뒤에도 그대로다", async () => {
    const boardId = await bootBoard();
    const id = addIndex(0, 0, "버그", "pink");
    await flushAll();
    expect(readNote(doc(), id)).toMatchObject({ content: INDEX_CONTENT, title: "버그", color: "pink" });
    expect(await getDB().notes.get(id)).toMatchObject({ content: INDEX_CONTENT, title: "버그", color: "pink", width: INDEX_WIDTH });

    // 새로 고침 — 스토어를 비우고 저장소에서 다시 연다.
    await sleep(50);
    await __resetBoardDocsForTest();
    useStorage.setState({ initialized: false, settings: null, quota: null });
    useWorkspace.setState({ cards: [], selectedIds: [], editingId: null, currentBoardId: boardId });
    await useStorage.getState().init();
    await ws().loadFromStorage();
    expect(ws().currentBoardId).toBe(boardId);
    expect(card(id)).toMatchObject({ content: INDEX_CONTENT, title: "버그", color: "pink", width: INDEX_WIDTH });
  });

  it("moss 묶음으로 내보내고 가져와도 모양·제목·색이 남는다", async () => {
    await bootBoard();
    const ids = [addIndex(0, 0, "버그", "pink"), addIndex(0, 40, "개선", "blue"), addIndex(0, 80, "나중")];
    await flushAll();

    const exported = await exportMossBundle({ scope: "all" });
    await __resetBoardDocsForTest();
    await resetDB();
    await importMossBundle(exported!.blob, "overwrite");

    const rows = await Promise.all(ids.map((id) => getDB().notes.get(id)));
    expect(rows.map((n) => [n?.content, n?.title, n?.color, n?.width])).toEqual([
      [INDEX_CONTENT, "버그", "pink", INDEX_WIDTH],
      [INDEX_CONTENT, "개선", "blue", INDEX_WIDTH],
      [INDEX_CONTENT, "나중", undefined, INDEX_WIDTH],
    ]);
  });

  it("JSON Canvas 내보내기는 고른 색을 싣고, 검색·표는 표시 글자를 보이지 않는다", async () => {
    await bootBoard();
    const id = addIndex(0, 0, "개선", "blue");
    await flushAll();
    const note = (await getDB().notes.get(id))!;
    const canvas = buildJsonCanvas([note], []);
    expect(canvas.nodes[0].color).toBe(MEMO_COLORS.blue);
    expect(plainTextRaw(INDEX_CONTENT)).toBe("");
    const p = presentMemo(note, plainTextRaw(note.content));
    expect(p.displayTitle).toBe("개선");
    expect(p.searchText).not.toContain("moss-index");
  });
});

describe("인덱스 메모지 끌기·지우기·되돌리기", () => {
  it("끌어 옮긴 뒤 ⌘Z면 제자리, ⌘⇧Z면 다시 옮긴 자리다", async () => {
    await bootBoard();
    const id = addIndex(100, 100, "버그", "pink");
    await flushAll();
    await readyCheck();

    const t = beginUndoGroup();
    ws().moveCard(id, 300, 250);
    ws().commitMove([id]);
    ws().resolveMembership([id]);
    endUndoGroup(t);
    expect(readNote(doc(), id)).toMatchObject({ x: 300, y: 250 });

    press();
    expect(readNote(doc(), id)).toMatchObject({ x: 100, y: 100, title: "버그", color: "pink" });
    press(true);
    expect(readNote(doc(), id)).toMatchObject({ x: 300, y: 250 });
  });

  it("지운 뒤 ⌘Z면 제목·색·모양 그대로 돌아온다", async () => {
    await bootBoard();
    const id = addIndex(100, 100, "나중", "lime");
    await flushAll();
    await readyCheck();

    ws().removeSelected([id], { deleteConfirmed: true });
    expect(readNote(doc(), id)).toBeUndefined();
    press();
    expect(readNote(doc(), id)).toMatchObject({ content: INDEX_CONTENT, title: "나중", color: "lime", width: INDEX_WIDTH });
  });

  it("만든 뒤 ⌘Z 한 번이면 사라진다", async () => {
    await bootBoard();
    await readyCheck();
    const id = ws().addIndexAt(0, 0);
    expect(readNote(doc(), id)).toBeDefined();
    useWorkspace.setState({ editingId: null });
    press();
    expect(readNote(doc(), id)).toBeUndefined();
  });
});
