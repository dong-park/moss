import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushAll } from "../cardPersist";
import { resetDB } from "../db/schema";
import { useStorage } from "../storage";
import { resetUsageForTest } from "../usage";
import { useWorkspace } from "../workspace";
import { destroyBoardDocs, getActiveBoardDoc } from "../ydoc/activeDoc";
import { updateNoteField } from "../ydoc/model";
import { clearSharedSnapshots } from "../ydoc/sharedSnapshot";

const DAY = 24 * 60 * 60 * 1000;
const gtag = vi.fn();
const ws = () => useWorkspace.getState();
const sent = (name: string) => gtag.mock.calls.filter((c) => c[1] === name).map((c) => c[2]);

beforeEach(() => {
  gtag.mockClear();
  resetUsageForTest();
  window.gtag = gtag;
  useWorkspace.setState({ cards: [], editingId: null, expandedCardId: null });
});
afterEach(() => {
  delete window.gtag;
});

describe("memo_create", () => {
  it("빈 메모는 세지 않고, 글이 생기면 한 번만 센다", () => {
    const id = ws().addCardAt("text", 0, 0);
    expect(sent("memo_create")).toEqual([]);
    ws().setContent(id, "비밀 생각");
    ws().setContent(id, "비밀 생각 더");
    expect(sent("memo_create")).toEqual([{ kind: "memo" }]);
    expect(JSON.stringify(gtag.mock.calls)).not.toMatch(new RegExp(`비밀|${id}`));
  });

  it("제목만 써도 센다", () => {
    ws().setTitle(ws().addIndexAt(0, 0), "제목");
    expect(sent("memo_create")).toEqual([{ kind: "memo" }]);
  });

  it("빈 할 일은 기다렸다가 항목을 쓰면 센다", () => {
    const id = ws().addCardAt("text", 0, 0);
    ws().setContent(id, "- [ ] ");
    expect(sent("memo_create")).toEqual([]);
    ws().setContent(id, "- [ ] 우유");
    expect(sent("memo_create")).toEqual([{ kind: "todo" }]);
  });

  it("사진은 파일이 붙을 때 센다", () => {
    const id = ws().addPhotoAt(0, 0);
    expect(sent("memo_create")).toEqual([]);
    ws().setAttachment(id, "ref-1", { mediaType: "image/png" });
    expect(sent("memo_create")).toEqual([{ kind: "photo" }]);
  });

  it("스티커와 복제는 세지 않는다", () => {
    ws().addStickerAt(0, 0, "🙂");
    const id = ws().addCardAt("text", 0, 0);
    ws().setContent(id, "글");
    ws().duplicateCards(ws().cards.filter((c) => c.id === id), 10, 10);
    expect(sent("memo_create")).toHaveLength(1);
  });
});

describe("memo_reopen", () => {
  beforeEach(async () => {
    await useStorage.getState().init();
    await ws().loadFromStorage();
  });
  afterEach(async () => {
    await flushAll();
    await destroyBoardDocs();
    await resetDB();
    useStorage.setState({ initialized: false, settings: null, quota: null });
  });

  /** 며칠 전에 만든 메모를 남기고 앱을 다시 연 상태로 만든다. */
  async function memoAged(days: number): Promise<string> {
    const id = ws().addCardAt("text", 0, 0);
    ws().setContent(id, "글");
    ws().setEditing(null);
    updateNoteField(getActiveBoardDoc()!.doc, id, "createdAt", Date.now() - days * DAY - 1000);
    await flushAll();
    clearSharedSnapshots();
    await ws().loadFromStorage();
    expect(ws().cards.map((c) => c.id)).toContain(id);
    return id;
  }

  it("하루가 지난 메모를 열면 며칠 됐는지 센다. 같은 날 다시 열면 세지 않는다", async () => {
    const id = await memoAged(3);
    ws().setEditing(id);
    ws().setExpandedCard(id);
    ws().setExpandedCard(null);
    ws().setEditing(id);
    expect(sent("memo_reopen")).toEqual([{ days: 3 }]);
  });

  it("오늘 만든 메모는 세지 않는다", async () => {
    ws().setEditing(await memoAged(0));
    expect(sent("memo_reopen")).toEqual([]);
  });
});

it("gtag가 없으면 조용히 지나간다", () => {
  delete window.gtag;
  expect(() => ws().setContent(ws().addCardAt("text", 0, 0), "글")).not.toThrow();
});
