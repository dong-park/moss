/**
 * 제목 80자를 넘긴 글이 본문 첫머리로 간다 — 앞면과 펼친 창.
 *
 * 실제 스토어·보드 문서·Milkdown 을 쓴다. 완료 판정은 늘 「제목 + 본문에 보이는 글 = 원문」이다.
 * 붙여넣기는 paste 이벤트를 쏘고, 화면이 막지 않으면 브라우저처럼 글을 끼워 input 을 쏜다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { useToasts } from "@/state/notifications";
import { flushAll } from "@/state/cardPersist";
import { INDEX_CONTENT } from "@/state/indexContent";
import { TextCardContent } from "@/components/workspace/cards/text/Content";
import { MemoExpandDialog } from "@/components/workspace/cards/MemoExpandDialog";
import { useCardFlowShortcuts } from "@/components/workspace/useCardFlowShortcuts";
import { renderedText } from "@/state/__tests__/renderedText";
import {
  addMemo,
  bootBoard,
  card,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  sleep,
  teardown,
  um,
  ws,
} from "./undoTestKit";

type Field = HTMLInputElement | HTMLTextAreaElement;

const originalRange = {
  getClientRects: Range.prototype.getClientRects,
  getBoundingClientRect: Range.prototype.getBoundingClientRect,
};

beforeEach(() => {
  setupNavigatorStorage();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  useToasts.getState().clear();
});
afterEach(async () => {
  cleanup();
  useToasts.getState().clear();
  Range.prototype.getClientRects = originalRange.getClientRects;
  Range.prototype.getBoundingClientRect = originalRange.getBoundingClientRect;
  await teardown();
});

function Front({ id }: { id: string }) {
  const c = useWorkspace((s) => s.cards.find((x) => x.id === id));
  const editing = useWorkspace((s) => s.editingId === id);
  return c ? <TextCardContent card={c} editing={editing} onChange={() => {}} onCommitEdit={() => ws().setEditing(null)} /> : null;
}

const field = () => screen.getByLabelText("메모 제목") as Field;

async function openFront(content = "", title = "") {
  const board = await bootBoard();
  const id = addMemo(0, 0);
  if (content) ws().setContent(id, content);
  if (title) ws().setTitle(id, title);
  await readyCheck(board);
  render(<I18nProvider locale="ko"><Front id={id} /></I18nProvider>);
  act(() => ws().setEditing(id));
  return id;
}

async function openDialog(content = "", title = "") {
  const board = await bootBoard();
  const id = addMemo(0, 0);
  if (content) ws().setContent(id, content);
  if (title) ws().setTitle(id, title);
  await readyCheck(board);
  render(<I18nProvider locale="ko"><MemoExpandDialog /></I18nProvider>);
  act(() => ws().setExpandedCard(id, "edit"));
  await rtlWaitFor(() => expect(document.querySelector(".ProseMirror")).toBeTruthy(), { timeout: 3000 });
  await act(() => sleep(300));
  return id;
}

/** 브라우저가 하는 일 — 칸의 글과 커서를 바꾸고 input 을 쏜다. */
function put(el: Field, value: string, caret: number, init: InputEventInit = {}) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  el.setSelectionRange(caret, caret);
  act(() => void el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", ...init })));
}
function insert(el: Field, text: string, init?: InputEventInit) {
  const s = el.selectionStart!;
  put(el, el.value.slice(0, s) + text + el.value.slice(el.selectionEnd!), s + text.length, { data: text, ...init });
}
function type(text: string) {
  for (const ch of text) insert(field(), ch);
}
function paste(text: string) {
  const el = field();
  const go = fireEvent.paste(el, { clipboardData: { getData: (t: string) => (t === "text/plain" ? text : ""), files: [], types: ["text/plain"] } });
  // 한 줄 칸은 브라우저가 줄바꿈을 공백으로 바꿔 넣는다.
  if (go) insert(el, el instanceof HTMLInputElement ? text.replace(/\r?\n/g, " ") : text, { inputType: "insertFromPaste" });
}
/** 사파리 한글처럼 조합 이벤트 없이 온 글자는 잠깐 쉬어야 정해진다. */
const settleIme = () => act(() => sleep(700));
const undoKey = (shift = false) =>
  fireEvent.keyDown(field(), { key: "z", code: "KeyZ", metaKey: true, shiftKey: shift });

const squash = (s: string) => s.replace(/\s+/g, "");
const bodyText = (id: string) => renderedText(card(id).content);
async function expectKept(id: string, original: string) {
  expect(squash((card(id).title ?? "") + (await bodyText(id)))).toBe(squash(original));
  expect((card(id).title ?? "").length).toBeLessThanOrEqual(80);
}

const TYPED_108 = "가나다라마바사아자차 1234567890 ".repeat(5).slice(0, 108);
const LINES_210 = Array.from({ length: 10 }, (_, i) => `${i}번째 줄 내용을 여기에 적어 둡니다요`.padEnd(20, "끝")).join("\n");

describe("앞면 제목 칸", () => {
  it("108자를 치면 80자는 제목, 나머지는 친 순서대로 본문에 남고 한 번만 알린다", async () => {
    const id = await openFront();
    const push = vi.spyOn(useToasts.getState(), "push");
    type(TYPED_108);
    expect(TYPED_108).toHaveLength(108);
    expect(card(id).title).toBe(TYPED_108.slice(0, 80));
    await expectKept(id, TYPED_108);
    expect(push).toHaveBeenCalledTimes(1);
    expect(useToasts.getState().toasts.at(-1)?.title).toContain("본문");
  });

  it("10줄 210자를 붙여넣으면 넘친 줄바꿈이 본문에 남는다", async () => {
    const id = await openFront();
    paste(LINES_210);
    await expectKept(id, LINES_210);
    const body = await bodyText(id);
    const oneLine = LINES_210.replace(/\n/g, " ");
    expect(card(id).title).toBe(oneLine.slice(0, 80));
    expect(body).toBe(LINES_210.slice(80).replace(/^\s/, ""));
    expect(body.split("\n").length).toBeGreaterThan(5);
    expect(useToasts.getState().toasts).toHaveLength(1);
  });

  it("본문이 있으면 그 앞에 넣고 원래 본문은 바이트 그대로 둔다", async () => {
    const before = "# 원래 제목\n\n* 하나\n* 둘";
    const id = await openFront(before);
    paste("가".repeat(100));
    expect(card(id).content).toBe(`${"가".repeat(20)}\n\n${before}`);
  });

  it("제목 가운데에 끼워 넣어도 글 순서가 이어지고 커서가 제자리에 남는다", async () => {
    const title = `앞부분${"나".repeat(60)}뒷부분`;
    const id = await openFront("원래 본문", title);
    field().setSelectionRange(3, 3);
    const ins = "끼운글".repeat(20);
    paste(ins);
    const want = `앞부분${ins}${"나".repeat(60)}뒷부분`;
    await expectKept(id, want + "원래 본문");
    expect(field().selectionStart).toBe(3 + ins.length);
    // 이어 친 글도 커서 자리에 들어간다.
    type("X");
    await expectKept(id, `앞부분${ins}X${"나".repeat(60)}뒷부분원래 본문`);
  });

  it("끼운 글 자체가 넘치면 이어 친 글은 끼운 글 바로 뒤에 이어진다", async () => {
    const id = await openFront("", "앞뒤");
    field().setSelectionRange(1, 1);
    const ins = "중".repeat(100);
    paste(ins);
    type("간");
    await settleIme();
    await expectKept(id, `앞${ins}간뒤`);
  });

  it("한글 조합 중에는 자르지 않고, 조합이 끝난 뒤 옮긴다", async () => {
    const title = "가".repeat(79);
    const id = await openFront("", title);
    const el = field();
    el.setSelectionRange(79, 79);
    const compose = (data: string, tail: string) =>
      put(el, title + tail + data, 79 + tail.length + data.length, { inputType: "insertCompositionText", isComposing: true, data });
    fireEvent.compositionStart(el);
    compose("ㅎ", "");
    compose("하", "");
    compose("한", "");
    fireEvent.compositionEnd(el);
    fireEvent.compositionStart(el);
    compose("ㄱ", "한");
    compose("그", "한");
    compose("글", "한");
    await act(() => sleep(30));
    expect(el.value).toBe(`${title}한글`);
    expect(card(id).content).toBe("");
    fireEvent.compositionEnd(el);
    await act(() => sleep(30));
    expect(card(id).title).toBe(`${title}한`);
    expect(card(id).content).toBe("글");
    expect(field().value).toBe(`${title}한`);
  });

  it("조합 이벤트가 없는 사파리 입력도 글자를 바꿔 끼우는 동안 자르지 않는다", async () => {
    const title = "가".repeat(80);
    const id = await openFront("", title);
    const el = field();
    put(el, `${title}ㄱ`, 81, { data: "ㄱ" });
    put(el, `${title}그`, 81, { inputType: "insertReplacementText", data: "그" });
    put(el, `${title}글`, 81, { inputType: "insertReplacementText", data: "글" });
    expect(card(id).content).toBe("");
    fireEvent.blur(el);
    expect(card(id).title).toBe(title);
    expect(card(id).content).toBe("글");
  });

  it("조합 중에 Esc 로 끝내도 넘친 글이 남는다", async () => {
    const title = "가".repeat(80);
    const id = await openFront("", title);
    const el = field();
    fireEvent.compositionStart(el);
    put(el, `${title}글`, 81, { inputType: "insertCompositionText", isComposing: true, data: "글" });
    fireEvent.keyDown(el, { key: "Escape" });
    expect(ws().editingId).toBeNull();
    await expectKept(id, `${title}글`);
  });

  it.each([
    ["이모지", "🙂"],
    ["가족 이모지", "👨‍👩‍👧"],
    ["국기", "🇰🇷"],
    ["피부색 이모지", "👍🏽"],
  ])("%s가 80자 경계에 걸리면 쪼개지 않는다", async (_name, emoji) => {
    const id = await openFront();
    const text = "가".repeat(79) + emoji + "뒤";
    paste(text);
    expect(card(id).title).toBe("가".repeat(79));
    expect(card(id).content).toBe(`${emoji}뒤`);
    type("끝");
    await settleIme();
    await expectKept(id, `${text}끝`);
  });

  it("⌘Z 한 번에 제목과 본문이 함께 돌아가고 ⇧⌘Z 로 다시 간다", async () => {
    const id = await openFront("* 원래", "처음");
    field().setSelectionRange(2, 2);
    paste("나".repeat(100));
    const after = { title: card(id).title, content: card(id).content };
    expect(undoKey()).toBe(false);
    expect(card(id)).toMatchObject({ title: "처음", content: "* 원래" });
    expect(field().value).toBe("처음");
    expect(undoKey(true)).toBe(false);
    expect(card(id)).toMatchObject(after);
  });

  it("편집을 끝낸 뒤 캔버스 ⌘Z 한 번이 붙여넣기 직전으로 돌린다", async () => {
    const id = await openFront("원래");
    type("먼저 친 글");
    paste("다".repeat(100));
    act(() => ws().setEditing(null));
    expect(um().undoStack).toHaveLength(2);
    act(() => void pressUndo());
    expect(note(id)).toMatchObject({ title: "먼저 친 글", content: "원래" });
    act(() => void pressUndo());
    expect(note(id)?.title).toBeUndefined();
  });

  it("새로고침 뒤에도 제목과 본문이 그대로다", async () => {
    const id = await openFront("원래");
    paste(LINES_210);
    act(() => ws().setEditing(null));
    const saved = { title: card(id).title, content: card(id).content };
    await flushAll();
    const board = ws().currentBoardId;
    useStorage.setState({ initialized: false, settings: null, quota: null });
    useWorkspace.setState({ cards: [], selectedIds: [], editingId: null });
    await useStorage.getState().init();
    await act(() => ws().loadFromStorage());
    await act(() => ws().setCurrentBoard(board));
    expect(card(id)).toMatchObject(saved);
  });

  it("80자까지는 지금처럼 본문을 건드리지 않는다", async () => {
    const id = await openFront("원래");
    type("가".repeat(80));
    expect(card(id)).toMatchObject({ title: "가".repeat(80), content: "원래" });
    expect(useToasts.getState().toasts).toHaveLength(0);
  });

  it("인덱스 메모는 본문이 종류 표시라 건드리지 않는다", async () => {
    await bootBoard();
    const id = ws().addIndexAt(0, 0);
    expect(ws().spillTitle(id, "가".repeat(90), { caret: 90 })).toBeNull();
    expect(card(id).content).toBe(INDEX_CONTENT);
  });

  it("고른 메모에 글자를 쳐서 들어가도 81번째 글자가 본문에 남는다", async () => {
    const board = await bootBoard();
    const id = addMemo(0, 0);
    ws().setTitle(id, "가".repeat(80));
    await readyCheck(board);
    useWorkspace.setState({ selectedIds: [id] });
    renderHook(() => useCardFlowShortcuts());
    fireEvent.keyDown(window, { key: "a" });
    expect(card(id)).toMatchObject({ title: "가".repeat(80), content: "a" });
  });
});

describe("펼친 창의 제목 칸", () => {
  const shown = () => document.querySelector(".ProseMirror")!.textContent!;

  it("붙여넣은 글이 열린 편집기에도 바로 보이고, 이어 친 본문 저장에 덮이지 않는다", async () => {
    const id = await openDialog("원래 본문");
    paste(LINES_210);
    await expectKept(id, `${LINES_210}원래 본문`);
    expect(squash(shown())).toBe(squash(await bodyText(id)));
    // 본문을 고쳐 편집기가 저장해도 넘친 글이 남는다.
    const last = [...document.querySelectorAll(".ProseMirror p")].at(-1)!;
    await act(async () => {
      (last.firstChild as Text).data = "원래 본문 더";
      await sleep(400);
    });
    await expectKept(id, `${LINES_210}원래 본문 더`);
  });

  it("치고 나서 아직 저장 안 된 본문도 지킨다", async () => {
    const id = await openDialog("원래");
    const p = document.querySelector(".ProseMirror p")!;
    await act(async () => {
      (p.firstChild as Text).data = "원래 막 친 글";
      await sleep(20);
    });
    paste("가".repeat(90));
    await expectKept(id, `${"가".repeat(90)}원래 막 친 글`);
    expect(shown()).toContain("막 친 글");
  });

  it("108자를 쳐도 순서대로 남는다", async () => {
    const id = await openDialog();
    type(TYPED_108.slice(0, 90));
    await act(() => sleep(300));
    type(TYPED_108.slice(90));
    await expectKept(id, TYPED_108);
    await act(() => sleep(300));
    expect(squash(card(id).title! + shown())).toBe(squash(TYPED_108));
  });

  it("⌘Z 한 번에 제목·본문·열린 편집기가 함께 돌아간다", async () => {
    const id = await openDialog("* 원래", "처음");
    field().setSelectionRange(2, 2);
    paste("나".repeat(100));
    await act(() => sleep(300));
    undoKey();
    expect(card(id)).toMatchObject({ title: "처음", content: "* 원래" });
    expect(shown()).toBe("원래");
    await act(() => sleep(300));
    expect(card(id).content).toBe("* 원래");
  });

  it("링크 메모처럼 본문이 종류를 정하는 메모도 글을 버리지 않는다", async () => {
    const link = '[예시](https://example.com "moss-link")';
    const id = await openDialog(link);
    paste("가".repeat(90));
    expect(card(id).content).toBe(`${"가".repeat(10)}\n\n${link}`);
  });
});
