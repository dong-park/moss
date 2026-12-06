import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  SYSTEM_BOARD_ID,
  TEXT_PX_MAX,
  TEXT_PX_MIN,
  TEXT_SIZE_PX,
  TEXTBOX_NEW_HEIGHT,
  TEXTBOX_NEW_WIDTH,
  clampTextPx,
  textboxFontPx,
  useWorkspace,
} from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB, resetDB, type Note } from "@/state/db/schema";
import { exportMossBundle } from "@/state/export/mossBundleExport";
import { importMossBundle } from "@/state/export/mossBundleImport";
import { noteToYMap, putNote, yMapToNote, toSharedNote } from "@/state/ydoc/model";
import { writeToBoardDoc } from "@/state/ydoc/writeThrough";
import { flushAll } from "@/state/cardPersist";

let originalStorage: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    value: {
      persist: vi.fn(async () => true),
      persisted: vi.fn(async () => false),
      estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
      getDirectory: vi.fn(),
    },
    configurable: true,
    writable: true,
  });
});

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushAll().catch(() => undefined);
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({
    cards: [], selectedIds: [], editingId: null, textPlacementArmed: false, boards: [],
    currentBoardId: SYSTEM_BOARD_ID, viewportByBoard: {}, viewport: { x: 0, y: 0, scale: 1 },
  });
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

function textboxNote(over: Partial<Note> = {}): Note {
  return {
    id: "tb-px", boardId: null, kind: "textbox", x: 0, y: 0, width: 220, rotation: 0,
    content: "작은 설명", textSize: "s", textSizePx: 12, autoWidth: false, minHeight: 130,
    aiOptOut: true, createdAt: 1, updatedAt: 1, lastVisitedAt: 1, ...over,
  };
}

async function reload() {
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null });
  await useStorage.getState().init();
  await useWorkspace.getState().loadFromStorage();
}

describe("텍스트 px 크기", () => {
  it("범위 밖 입력은 8~120으로 맞춰진다", () => {
    expect(TEXT_PX_MIN).toBe(8);
    expect(TEXT_PX_MAX).toBe(120);
    expect(clampTextPx(4)).toBe(8);
    expect(clampTextPx(-3)).toBe(8);
    expect(clampTextPx(300)).toBe(120);
    expect(clampTextPx(12)).toBe(12);
    expect(clampTextPx(12.6)).toBe(13);
    expect(clampTextPx(Number.NaN)).toBeUndefined();
  });

  it("setTextStyle도 범위 밖 px를 맞춰 저장한다", () => {
    const id = useWorkspace.getState().addCardAt("textbox", 0, 0);
    useWorkspace.getState().setTextStyle(id, { textSizePx: 4 });
    expect(useWorkspace.getState().cards.find((c) => c.id === id)?.textSizePx).toBe(8);
    useWorkspace.getState().setTextStyle(id, { textSizePx: 300 });
    expect(useWorkspace.getState().cards.find((c) => c.id === id)?.textSizePx).toBe(120);
  });

  it("S·M·L·XL을 누르면 px 칸도 그 값이 된다", () => {
    const id = useWorkspace.getState().addCardAt("textbox", 0, 0);
    useWorkspace.getState().setTextStyle(id, { textSizePx: 12 });
    useWorkspace.getState().setTextStyle(id, { textSize: "l" });
    const card = useWorkspace.getState().cards.find((c) => c.id === id)!;
    expect(card.textSize).toBe("l");
    expect(textboxFontPx(card)).toBe(28);
  });

  it("옛 textSize만 있는 카드는 같은 크기로 보인다", () => {
    for (const size of ["s", "m", "l", "xl"] as const) {
      expect(textboxFontPx({ textSize: size })).toBe(TEXT_SIZE_PX[size]);
    }
    expect(textboxFontPx({})).toBe(18);
    expect(textboxFontPx({ textSize: "xl", textSizePx: 12 })).toBe(12);
  });

  it("px 값이 새로 고침 뒤에도 남는다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const id = useWorkspace.getState().addCardAt("textbox", 0, 0);
    await new Promise((r) => setTimeout(r, 10));
    useWorkspace.getState().setContent(id, "본문");
    useWorkspace.getState().setTextStyle(id, { textSizePx: 12 });
    await new Promise((r) => setTimeout(r, 10));
    await flushAll();

    await reload();
    const restored = useWorkspace.getState().cards.find((c) => c.id === id);
    expect(restored?.textSizePx).toBe(12);
    expect(textboxFontPx(restored!)).toBe(12);
    expect(restored?.minHeight).toBe(TEXTBOX_NEW_HEIGHT);
  });

  it("옛 textSize만 있는 행은 새로 고침 뒤 그 크기 그대로다", async () => {
    await useStorage.getState().init();
    await useWorkspace.getState().loadFromStorage();
    const old = textboxNote({ id: "old", boardId: SYSTEM_BOARD_ID, textSize: "l", autoWidth: true });
    delete old.textSizePx;
    delete old.minHeight;
    await writeToBoardDoc(SYSTEM_BOARD_ID, (doc) => putNote(doc, old));
    await reload();
    const card = useWorkspace.getState().cards.find((c) => c.id === "old")!;
    expect(card.textSizePx).toBeUndefined();
    expect(card.minHeight).toBeUndefined();
    expect(textboxFontPx(card)).toBe(28);
  });

  it("공유 벽(Y 문서)으로 px와 칸 높이가 건너간다", () => {
    const doc = new Y.Doc();
    const map = noteToYMap(toSharedNote(textboxNote()) as Note);
    doc.getMap("notes").set("tb-px", map);
    const back = yMapToNote(map);
    expect(back.textSizePx).toBe(12);
    expect(back.minHeight).toBe(130);
  });

  it(".moss 내보내기 왕복 뒤에도 px가 남는다", async () => {
    await getDB().open();
    await getDB().notes.put(textboxNote());
    const exported = await exportMossBundle({ scope: "all" });
    expect(exported).not.toBeNull();
    await resetDB();
    await importMossBundle(exported!.blob, "overwrite");
    const restored = await getDB().notes.get("tb-px");
    expect(restored?.textSizePx).toBe(12);
    expect(restored?.minHeight).toBe(130);
  });
});

describe("새 텍스트 칸", () => {
  it("도크 텍스트로 만들면 220×130 고정 폭 칸이다", () => {
    expect(TEXTBOX_NEW_WIDTH).toBe(220);
    expect(TEXTBOX_NEW_HEIGHT).toBe(130);
    const id = useWorkspace.getState().addCardAt("textbox", 0, 0);
    const card = useWorkspace.getState().cards.find((c) => c.id === id)!;
    expect(card.width).toBe(220);
    expect(card.minHeight).toBe(130);
    expect(card.autoWidth).toBe(false);
    useWorkspace.getState().setTextMeasuredWidth(id, 400);
    expect(useWorkspace.getState().cards.find((c) => c.id === id)!.width).toBe(220);
  });
});
