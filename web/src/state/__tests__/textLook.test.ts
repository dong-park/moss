import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { flushAll } from "@/state/cardPersist";
import { resetDB, type Note } from "@/state/db/schema";
import { useStorage } from "@/state/storage";
import { TEXT_LOOK_KEY, loadTextLook, textLook } from "@/state/textLook";
import { useWorkspace } from "@/state/workspace";
import { destroyBoardDocs } from "@/state/ydoc/activeDoc";
import { putNote, readNote } from "@/state/ydoc/model";
import { cardTilt, memoLiftedTransform } from "@/components/workspace/memoVariety";

const ws = () => useWorkspace.getState();
const card = (id: string) => ws().cards.find((c) => c.id === id)!;

beforeEach(async () => {
  localStorage.removeItem(TEXT_LOOK_KEY);
  await useStorage.getState().init();
  await ws().loadFromStorage();
});
afterEach(async () => {
  await flushAll();
  await destroyBoardDocs();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null });
});

describe("텍스트 배경·정렬", () => {
  it("값이 없거나 모르는 값이면 흰 종이·왼쪽이다", () => {
    expect(textLook({})).toEqual({ textAlign: "left", textPaper: "white" });
    expect(textLook({ textAlign: "justify", textPaper: "cork" })).toEqual({ textAlign: "left", textPaper: "white" });
    localStorage.setItem(TEXT_LOOK_KEY, "깨진 값");
    expect(loadTextLook()).toEqual({ textAlign: "left", textPaper: "white" });
  });

  it("새 텍스트는 마지막에 고른 모양을 잇고, 이미 있는 텍스트는 그대로다", () => {
    const first = ws().addCardAt("textbox", 0, 0);
    const other = ws().addCardAt("textbox", 300, 0);
    ws().setTextLook(first, { textPaper: "none" });
    ws().setTextLook(first, { textAlign: "center" });
    const next = ws().addCardAt("textbox", 600, 0);
    expect(textLook(card(next))).toEqual({ textAlign: "center", textPaper: "none" });
    expect(textLook(card(other))).toEqual({ textAlign: "left", textPaper: "white" });
    expect(card(ws().addCardAt("text", 0, 300)).textPaper).toBeUndefined();
  });

  it("앱을 다시 열어도 남는다", async () => {
    const id = ws().addCardAt("textbox", 0, 0);
    ws().setContent(id, "연차");
    ws().setTextLook(id, { textAlign: "right", textPaper: "none" });
    await flushAll();
    await destroyBoardDocs();
    useWorkspace.setState({ cards: [] });
    await ws().loadFromStorage();
    expect(textLook(card(id))).toEqual({ textAlign: "right", textPaper: "none" });
  });

  it("공유 문서로 다른 기기에 전달된다", () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    putNote(a, {
      id: "t", boardId: null, kind: "textbox", x: 0, y: 0, width: 220, rotation: 0, content: "글",
      textAlign: "center", textPaper: "none", aiOptOut: true, createdAt: 1, updatedAt: 1, lastVisitedAt: 1,
    } as Note);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(readNote(b, "t")).toMatchObject({ textAlign: "center", textPaper: "none" });
  });

  it("배경 없는 텍스트는 가만히 있을 때도 들 때도 기울지 않는다", () => {
    const plain = { id: "abc", kind: "textbox", textPaper: "none", rotation: 3 };
    expect(cardTilt(plain)).toBe(0);
    expect(memoLiftedTransform(plain)).toBe("scale(1.03)");
    expect(cardTilt({ ...plain, textPaper: "white" })).toBe(3);
  });
});
